use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc::{Receiver, SyncSender, sync_channel};
use std::thread::{self, JoinHandle};

use ffmpeg_sidecar::command::FfmpegCommand;
use ffmpeg_sidecar::event::{FfmpegEvent, StreamTypeSpecificData};
use ffmpeg_sidecar::paths::ffmpeg_path;
use serde::{Deserialize, Serialize};
use zhow_timebase::{PROJECT_TICKS_PER_SECOND, TimelineTick};

use crate::VideoError;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoBackend {
    pub available: bool,
    pub executable: PathBuf,
    pub version: String,
    pub detail: String,
}

impl VideoBackend {
    pub fn detect() -> Self {
        let executable = ffmpeg_path();
        match Command::new(&executable).arg("-version").output() {
            Ok(output) if output.status.success() => {
                let first_line = String::from_utf8_lossy(&output.stdout)
                    .lines()
                    .next()
                    .unwrap_or("FFmpeg")
                    .trim()
                    .to_owned();
                Self {
                    available: true,
                    executable,
                    version: first_line,
                    detail: "FFmpeg sidecar is ready".into(),
                }
            }
            Ok(output) => Self {
                available: false,
                executable,
                version: String::new(),
                detail: String::from_utf8_lossy(&output.stderr).trim().to_owned(),
            },
            Err(error) => Self {
                available: false,
                executable,
                version: String::new(),
                detail: error.to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoProbe {
    pub width: u32,
    pub height: u32,
    pub frames_per_second: f32,
    pub duration_seconds: Option<f64>,
    pub pixel_format: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct VideoFrame {
    pub pts_tick: TimelineTick,
    pub width: u32,
    pub height: u32,
    pub rgb24: Vec<u8>,
    pub frame_number: u64,
}

impl VideoFrame {
    pub fn validate(&self) -> Result<(), VideoError> {
        let expected = usize::try_from(self.width)
            .ok()
            .and_then(|width| {
                usize::try_from(self.height)
                    .ok()
                    .and_then(|height| width.checked_mul(height))
            })
            .and_then(|pixels| pixels.checked_mul(3))
            .ok_or(VideoError::InvalidFrame)?;
        if self.width == 0 || self.height == 0 || self.rgb24.len() != expected {
            return Err(VideoError::InvalidFrame);
        }
        Ok(())
    }
}

#[derive(Debug)]
pub enum DecodeMessage {
    Frame(VideoFrame),
    EndOfStream,
    Fault(String),
}

pub struct VideoDecodeStream {
    receiver: Receiver<DecodeMessage>,
    worker: Option<JoinHandle<()>>,
}

impl VideoDecodeStream {
    pub fn try_recv(&self) -> Result<Option<DecodeMessage>, VideoError> {
        match self.receiver.try_recv() {
            Ok(message) => Ok(Some(message)),
            Err(std::sync::mpsc::TryRecvError::Empty) => Ok(None),
            Err(std::sync::mpsc::TryRecvError::Disconnected) => {
                Err(VideoError::Media("video decoder disconnected".into()))
            }
        }
    }
}

impl Drop for VideoDecodeStream {
    fn drop(&mut self) {
        if self.worker.as_ref().is_some_and(JoinHandle::is_finished) {
            let worker = self.worker.take().expect("worker exists");
            let _ = worker.join();
        }
    }
}

pub fn probe_video(path: impl AsRef<Path>) -> Result<VideoProbe, VideoError> {
    let backend = VideoBackend::detect();
    if !backend.available {
        return Err(VideoError::BackendUnavailable(backend.detail));
    }
    let mut child = FfmpegCommand::new_with_path(&backend.executable)
        .input(path.as_ref().to_string_lossy())
        .frames(1)
        .rawvideo()
        .spawn()?;
    let mut duration = None;
    let mut video = None;
    for event in child
        .iter()
        .map_err(|error| VideoError::Media(error.to_string()))?
    {
        match event {
            FfmpegEvent::ParsedInput(input) => duration = input.duration,
            FfmpegEvent::ParsedInputStream(stream) => {
                if let StreamTypeSpecificData::Video(data) = stream.type_specific_data {
                    video.get_or_insert(data);
                }
            }
            FfmpegEvent::Error(error) => return Err(VideoError::Media(error)),
            _ => {}
        }
    }
    let video = video.ok_or_else(|| VideoError::Media("file contains no video stream".into()))?;
    Ok(VideoProbe {
        width: video.width,
        height: video.height,
        frames_per_second: video.fps,
        duration_seconds: duration,
        pixel_format: video.pix_fmt,
    })
}

pub fn spawn_video_decode(
    path: impl Into<PathBuf>,
    source_in_tick: TimelineTick,
    queue_capacity: usize,
) -> Result<VideoDecodeStream, VideoError> {
    if queue_capacity == 0 {
        return Err(VideoError::InvalidQueueCapacity);
    }
    let backend = VideoBackend::detect();
    if !backend.available {
        return Err(VideoError::BackendUnavailable(backend.detail));
    }
    let path = path.into();
    let (sender, receiver) = sync_channel(queue_capacity);
    let worker = thread::Builder::new()
        .name("zhow-video-decode".into())
        .spawn(move || decode_worker(path, backend.executable, source_in_tick, sender))?;
    Ok(VideoDecodeStream {
        receiver,
        worker: Some(worker),
    })
}

fn decode_worker(
    path: PathBuf,
    executable: PathBuf,
    source_in_tick: TimelineTick,
    sender: SyncSender<DecodeMessage>,
) {
    if let Err(error) = decode_to_channel(&path, &executable, source_in_tick, &sender) {
        let _ = sender.send(DecodeMessage::Fault(error.to_string()));
    }
}

fn decode_to_channel(
    path: &Path,
    executable: &Path,
    source_in_tick: TimelineTick,
    sender: &SyncSender<DecodeMessage>,
) -> Result<(), VideoError> {
    let source_seconds = source_in_tick.get() as f64 / PROJECT_TICKS_PER_SECOND as f64;
    let mut command = FfmpegCommand::new_with_path(executable);
    if source_seconds > 0.0 {
        command.seek(format!("{source_seconds:.9}"));
    }
    let mut child = command.input(path.to_string_lossy()).rawvideo().spawn()?;
    let frames = child
        .iter()
        .map_err(|error| VideoError::Media(error.to_string()))?
        .filter_frames();
    for frame in frames {
        let pts = seconds_to_tick(f64::from(frame.timestamp));
        let output = VideoFrame {
            pts_tick: pts,
            width: frame.width,
            height: frame.height,
            rgb24: frame.data,
            frame_number: u64::from(frame.frame_num),
        };
        output.validate()?;
        if sender.send(DecodeMessage::Frame(output)).is_err() {
            return Ok(());
        }
    }
    let _ = sender.send(DecodeMessage::EndOfStream);
    Ok(())
}

fn seconds_to_tick(seconds: f64) -> TimelineTick {
    let ticks = (seconds.max(0.0) * PROJECT_TICKS_PER_SECOND as f64).round();
    TimelineTick::new(ticks.min(i64::MAX as f64) as i64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_validation_rejects_incomplete_rgb_data() {
        let frame = VideoFrame {
            pts_tick: TimelineTick::ZERO,
            width: 2,
            height: 2,
            rgb24: vec![0; 11],
            frame_number: 0,
        };
        assert!(matches!(frame.validate(), Err(VideoError::InvalidFrame)));
    }

    #[test]
    fn backend_detection_is_explicit_even_when_ffmpeg_is_missing() {
        let backend = VideoBackend::detect();
        assert!(!backend.executable.as_os_str().is_empty());
        assert!(backend.available || !backend.detail.is_empty());
    }
}
