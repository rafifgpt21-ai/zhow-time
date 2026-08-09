use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};
use std::thread::{self, JoinHandle};

use serde::{Deserialize, Serialize};
use symphonia::core::audio::sample::Sample;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, SeekMode, SeekTo, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::units::Time;

use crate::AudioError;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioProbe {
    pub sample_rate: u32,
    pub channels: usize,
    pub frames: Option<u64>,
    pub duration_seconds: Option<f64>,
    pub bits_per_sample: Option<u32>,
    pub codec: String,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveformPoint {
    pub minimum: f32,
    pub maximum: f32,
    pub rms: f32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveformAnalysis {
    pub duration_seconds: f64,
    pub sample_rate: u32,
    pub points: usize,
    pub channels: Vec<Vec<WaveformPoint>>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AudioBlock {
    pub sample_rate: u32,
    pub channels: Vec<Vec<f32>>,
    pub frame_count: usize,
}

impl AudioBlock {
    pub fn interleaved(&self) -> Vec<f32> {
        let mut output = vec![0.0; self.frame_count * self.channels.len()];
        for (channel_index, channel) in self.channels.iter().enumerate() {
            for (frame, sample) in channel.iter().take(self.frame_count).enumerate() {
                output[frame * self.channels.len() + channel_index] = *sample;
            }
        }
        output
    }
}

#[derive(Debug)]
pub enum ReadAheadMessage {
    Seeked { actual_seconds: f64 },
    Block(AudioBlock),
    EndOfStream,
    Fault(String),
}

pub struct ReadAheadStream {
    receiver: Receiver<ReadAheadMessage>,
    worker: Option<JoinHandle<()>>,
}

impl ReadAheadStream {
    pub fn recv(&self) -> Result<ReadAheadMessage, AudioError> {
        self.receiver
            .recv()
            .map_err(|_| AudioError::ReadAheadDisconnected)
    }

    pub fn try_recv(&self) -> Result<Option<ReadAheadMessage>, AudioError> {
        match self.receiver.try_recv() {
            Ok(message) => Ok(Some(message)),
            Err(std::sync::mpsc::TryRecvError::Empty) => Ok(None),
            Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                Err(AudioError::ReadAheadDisconnected)
            }
        }
    }
}

impl Drop for ReadAheadStream {
    fn drop(&mut self) {
        // Dropping the receiver causes a blocked bounded send to exit, so the
        // decoder thread can finish without an unbounded shutdown wait.
        if self.worker.as_ref().is_some_and(JoinHandle::is_finished) {
            let worker = self.worker.take().expect("worker exists");
            let _ = worker.join();
        }
    }
}

pub fn probe_audio(path: impl AsRef<Path>) -> Result<AudioProbe, AudioError> {
    let path = path.as_ref();
    let format = open_format(path)?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(|| AudioError::Media("file contains no audio track".into()))?;
    probe_from_track(track)
}

pub fn analyze_waveform(
    path: impl AsRef<Path>,
    requested_points: usize,
) -> Result<WaveformAnalysis, AudioError> {
    let path = path.as_ref();
    let mut format = open_format(path)?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(|| AudioError::Media("file contains no audio track".into()))?;
    let probe = probe_from_track(track)?;
    let total_frames = probe.frames.or_else(|| {
        probe
            .duration_seconds
            .map(|seconds| (seconds * f64::from(probe.sample_rate)).round() as u64)
    });
    let total_frames = total_frames
        .filter(|frames| *frames > 0)
        .ok_or_else(|| AudioError::Media("audio duration is unavailable".into()))?;
    let track_id = track.id;
    let codec_params = track
        .codec_params
        .as_ref()
        .and_then(|params| params.audio())
        .ok_or_else(|| AudioError::Media("audio codec parameters are missing".into()))?;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(codec_params, &AudioDecoderOptions::default())
        .map_err(media_error)?;
    let point_count = requested_points.clamp(64, 65_536);
    let channel_count = probe.channels.clamp(1, 2);
    let mut accumulators = vec![vec![WaveformAccumulator::default(); point_count]; channel_count];
    let mut decoded_frames = 0_u64;

    while let Some(packet) = format.next_packet().map_err(media_error)? {
        if packet.track_id != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(error) => return Err(media_error(error)),
        };
        let decoded_channel_count = decoded.spec().channels().count();
        let mut interleaved = vec![f32::MID; decoded.samples_interleaved()];
        decoded.copy_to_slice_interleaved(&mut interleaved);
        for (frame_offset, frame) in interleaved.chunks_exact(decoded_channel_count).enumerate() {
            let frame_index = decoded_frames + frame_offset as u64;
            let point_index = ((frame_index.saturating_mul(point_count as u64)) / total_frames)
                .min(point_count as u64 - 1) as usize;
            for channel_index in 0..channel_count.min(frame.len()) {
                accumulators[channel_index][point_index].push(frame[channel_index]);
            }
        }
        decoded_frames = decoded_frames.saturating_add(decoded.frames() as u64);
    }

    let channels = accumulators
        .into_iter()
        .map(|channel| {
            channel
                .into_iter()
                .map(WaveformAccumulator::finish)
                .collect()
        })
        .collect();
    Ok(WaveformAnalysis {
        duration_seconds: decoded_frames as f64 / f64::from(probe.sample_rate),
        sample_rate: probe.sample_rate,
        points: point_count,
        channels,
    })
}

#[derive(Debug, Clone, Copy, Default)]
struct WaveformAccumulator {
    minimum: f32,
    maximum: f32,
    square_sum: f64,
    samples: u64,
}

impl WaveformAccumulator {
    fn push(&mut self, sample: f32) {
        self.minimum = self.minimum.min(sample);
        self.maximum = self.maximum.max(sample);
        self.square_sum += f64::from(sample) * f64::from(sample);
        self.samples += 1;
    }

    fn finish(self) -> WaveformPoint {
        WaveformPoint {
            minimum: self.minimum,
            maximum: self.maximum,
            rms: if self.samples > 0 {
                (self.square_sum / self.samples as f64).sqrt() as f32
            } else {
                0.0
            },
        }
    }
}

pub fn spawn_read_ahead(
    path: impl Into<PathBuf>,
    block_capacity: usize,
) -> Result<ReadAheadStream, AudioError> {
    spawn_read_ahead_at(path, block_capacity, 0.0)
}

pub fn spawn_read_ahead_at(
    path: impl Into<PathBuf>,
    block_capacity: usize,
    start_seconds: f64,
) -> Result<ReadAheadStream, AudioError> {
    if block_capacity == 0 {
        return Err(AudioError::Media(
            "read-ahead capacity must be positive".into(),
        ));
    }
    let path = path.into();
    let (sender, receiver) = sync_channel(block_capacity);
    let worker = thread::Builder::new()
        .name("zhow-audio-decode".into())
        .spawn(move || decode_worker(&path, start_seconds.max(0.0), sender))?;
    Ok(ReadAheadStream {
        receiver,
        worker: Some(worker),
    })
}

fn decode_worker(path: &Path, start_seconds: f64, sender: SyncSender<ReadAheadMessage>) {
    if let Err(error) = decode_to_channel(path, start_seconds, &sender) {
        let _ = sender.send(ReadAheadMessage::Fault(error.to_string()));
    }
}

fn decode_to_channel(
    path: &Path,
    start_seconds: f64,
    sender: &SyncSender<ReadAheadMessage>,
) -> Result<(), AudioError> {
    let mut format = open_format(path)?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(|| AudioError::Media("file contains no audio track".into()))?;
    let codec_params = track
        .codec_params
        .as_ref()
        .and_then(|params| params.audio())
        .ok_or_else(|| AudioError::Media("audio codec parameters are missing".into()))?;
    let sample_rate = codec_params
        .sample_rate
        .ok_or_else(|| AudioError::Media("audio sample rate is unknown".into()))?;
    let track_id = track.id;
    let time_base = track.time_base;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(codec_params, &AudioDecoderOptions::default())
        .map_err(media_error)?;

    let actual_seconds = if start_seconds > 0.0 {
        let requested = Time::try_from_secs_f64(start_seconds)
            .ok_or_else(|| AudioError::Media("audio seek position is invalid".into()))?;
        match format.seek(
            SeekMode::Accurate,
            SeekTo::Time {
                time: requested,
                track_id: Some(track_id),
            },
        ) {
            Ok(seeked) => {
                decoder.reset();
                time_base
                    .and_then(|base| base.calc_time(seeked.actual_ts))
                    .map_or(0.0, |time| time.as_secs_f64().max(0.0))
            }
            Err(_) => 0.0,
        }
    } else {
        0.0
    };
    if sender
        .send(ReadAheadMessage::Seeked { actual_seconds })
        .is_err()
    {
        return Ok(());
    }

    while let Some(packet) = format.next_packet().map_err(media_error)? {
        if packet.track_id != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(error) => return Err(media_error(error)),
        };
        let channel_count = decoded.spec().channels().count();
        let frame_count = decoded.frames();
        let mut interleaved = vec![f32::MID; decoded.samples_interleaved()];
        decoded.copy_to_slice_interleaved(&mut interleaved);
        let mut channels = vec![vec![0.0; frame_count]; channel_count];
        for (frame, source) in interleaved.chunks_exact(channel_count).enumerate() {
            for (channel, sample) in source.iter().enumerate() {
                channels[channel][frame] = *sample;
            }
        }
        if sender
            .send(ReadAheadMessage::Block(AudioBlock {
                sample_rate,
                channels,
                frame_count,
            }))
            .is_err()
        {
            return Ok(());
        }
    }
    let _ = sender.send(ReadAheadMessage::EndOfStream);
    Ok(())
}

fn open_format(path: &Path) -> Result<Box<dyn symphonia::core::formats::FormatReader>, AudioError> {
    let file = Box::new(File::open(path)?);
    let stream = MediaSourceStream::new(file, Default::default());
    let mut hint = Hint::new();
    if let Some(extension) = path.extension().and_then(|value| value.to_str()) {
        hint.with_extension(extension);
    }
    symphonia::default::get_probe()
        .probe(
            &hint,
            stream,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(media_error)
}

fn probe_from_track(track: &symphonia::core::formats::Track) -> Result<AudioProbe, AudioError> {
    let params = track
        .codec_params
        .as_ref()
        .and_then(|params| params.audio())
        .ok_or_else(|| AudioError::Media("audio codec parameters are missing".into()))?;
    let sample_rate = params
        .sample_rate
        .ok_or_else(|| AudioError::Media("audio sample rate is unknown".into()))?;
    let channels = params
        .channels
        .as_ref()
        .ok_or_else(|| AudioError::Media("audio channel layout is unknown".into()))?
        .count();
    let frames = track.num_frames;
    let duration_seconds = track
        .time_base
        .zip(track.duration)
        .map(|(time_base, duration)| {
            duration.get() as f64 * f64::from(time_base.numer.get())
                / f64::from(time_base.denom.get())
        })
        .or_else(|| frames.map(|frames| frames as f64 / f64::from(sample_rate)));

    Ok(AudioProbe {
        sample_rate,
        channels,
        frames,
        duration_seconds,
        bits_per_sample: params.bits_per_sample,
        codec: format!("{:?}", params.codec),
    })
}

fn media_error(error: SymphoniaError) -> AudioError {
    AudioError::Media(error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn planar_block_interleaves_without_channel_drift() {
        let block = AudioBlock {
            sample_rate: 48_000,
            channels: vec![vec![0.1, 0.2], vec![-0.1, -0.2]],
            frame_count: 2,
        };
        assert_eq!(block.interleaved(), vec![0.1, -0.1, 0.2, -0.2]);
    }

    #[test]
    fn waveform_accumulator_preserves_peaks_and_rms() {
        let mut accumulator = WaveformAccumulator::default();
        for sample in [-0.5, 0.25, 1.0, -0.25] {
            accumulator.push(sample);
        }
        let point = accumulator.finish();
        assert_eq!(point.minimum, -0.5);
        assert_eq!(point.maximum, 1.0);
        assert!((point.rms - 0.5863).abs() < 0.001);
    }
}
