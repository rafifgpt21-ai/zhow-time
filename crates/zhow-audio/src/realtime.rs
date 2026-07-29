use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, Ordering};
use std::time::Instant;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{
    Device, FromSample, OutputCallbackInfo, Sample, SampleFormat, SizedSample, Stream, StreamConfig,
};
use rtrb::{Consumer, Producer, RingBuffer};
use serde::{Deserialize, Serialize};
use zhow_timebase::PROJECT_TICKS_PER_SECOND;

use crate::AudioError;

const STATUS_OFFLINE: u8 = 0;
const STATUS_ONLINE: u8 = 1;
const STATUS_RECOVERING: u8 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
    pub default_sample_rate: u32,
    pub default_channels: u16,
    pub default_buffer_frames: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTelemetry {
    pub backend: String,
    pub device_id: String,
    pub device_name: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub buffer_frames: u32,
    pub sample_position: u64,
    pub project_tick: i64,
    pub underflows: u64,
    pub stream_errors: u64,
    pub callback_load: f32,
    pub queue_depth_frames: u64,
    pub online: bool,
    pub recovering: bool,
    pub playing: bool,
    pub peaks: Vec<f32>,
}

struct Shared {
    playing: AtomicBool,
    status: AtomicU8,
    sample_position: AtomicU64,
    underflows: AtomicU64,
    stream_errors: AtomicU64,
    callback_load_ppm: AtomicU32,
    queue_depth_frames: AtomicU64,
    peaks: Vec<AtomicU32>,
}

pub struct CpalAudioOutput {
    stream: Stream,
    producer: Producer<f32>,
    shared: Arc<Shared>,
    backend: String,
    device_id: String,
    device_name: String,
    sample_rate: u32,
    channels: u16,
    buffer_frames: u32,
}

impl CpalAudioOutput {
    pub fn open_default(queue_frames: usize) -> Result<Self, AudioError> {
        let host = cpal::default_host();
        let device = host
            .default_output_device()
            .ok_or_else(|| AudioError::Device("no default output device is available".into()))?;
        Self::open_device(device, queue_frames)
    }

    pub fn open_by_id(device_id: &str, queue_frames: usize) -> Result<Self, AudioError> {
        let host = cpal::default_host();
        let id = device_id
            .parse()
            .map_err(|error| AudioError::Device(format!("invalid device ID: {error}")))?;
        let device = host
            .device_by_id(&id)
            .ok_or_else(|| AudioError::Device("selected output device is unavailable".into()))?;
        Self::open_device(device, queue_frames)
    }

    fn open_device(device: Device, queue_frames: usize) -> Result<Self, AudioError> {
        let supported = device
            .default_output_config()
            .map_err(|error| AudioError::Device(error.to_string()))?;
        let sample_format = supported.sample_format();
        let config: StreamConfig = supported.into();
        let channels = config.channels;
        if channels == 0 || channels > 64 {
            return Err(AudioError::Device(format!(
                "output device exposes {channels} channels; ZhowTime supports 1 to 64"
            )));
        }
        let sample_rate = config.sample_rate;
        let buffer_frames = match config.buffer_size {
            cpal::BufferSize::Fixed(frames) => frames,
            cpal::BufferSize::Default => 0,
        };
        let capacity = queue_frames
            .max(1)
            .checked_mul(usize::from(channels))
            .ok_or_else(|| AudioError::Device("audio queue capacity overflow".into()))?;
        let (producer, consumer) = RingBuffer::<f32>::new(capacity);
        let shared = Arc::new(Shared {
            playing: AtomicBool::new(false),
            status: AtomicU8::new(STATUS_ONLINE),
            sample_position: AtomicU64::new(0),
            underflows: AtomicU64::new(0),
            stream_errors: AtomicU64::new(0),
            callback_load_ppm: AtomicU32::new(0),
            queue_depth_frames: AtomicU64::new(0),
            peaks: (0..channels).map(|_| AtomicU32::new(0)).collect(),
        });
        let stream = build_stream(&device, &config, sample_format, consumer, shared.clone())?;
        stream
            .play()
            .map_err(|error| AudioError::Device(error.to_string()))?;
        let device_id = device
            .id()
            .map_err(|error| AudioError::Device(error.to_string()))?
            .to_string();
        let device_name = device.to_string();

        Ok(Self {
            stream,
            producer,
            shared,
            backend: cpal::default_host().id().name().into(),
            device_id,
            device_name,
            sample_rate,
            channels,
            buffer_frames,
        })
    }

    pub fn set_playing(&self, playing: bool) {
        self.shared.playing.store(playing, Ordering::Release);
    }

    pub fn reset_position(&self) {
        self.shared.sample_position.store(0, Ordering::Release);
    }

    pub fn push_interleaved(&mut self, samples: &[f32]) -> Result<(), AudioError> {
        if samples.len() % usize::from(self.channels) != 0 {
            return Err(AudioError::Routing(
                "interleaved sample count is not divisible by output channels".into(),
            ));
        }
        if self.producer.slots() < samples.len() {
            return Err(AudioError::QueueFull);
        }
        for sample in samples {
            self.producer
                .push(*sample)
                .map_err(|_| AudioError::QueueFull)?;
        }
        Ok(())
    }

    pub fn telemetry(&self) -> AudioTelemetry {
        let sample_position = self.shared.sample_position.load(Ordering::Acquire);
        let status = self.shared.status.load(Ordering::Acquire);
        let project_tick = i64::try_from(
            u128::from(sample_position) * PROJECT_TICKS_PER_SECOND as u128
                / u128::from(self.sample_rate),
        )
        .unwrap_or(i64::MAX);
        AudioTelemetry {
            backend: self.backend.clone(),
            device_id: self.device_id.clone(),
            device_name: self.device_name.clone(),
            sample_rate: self.sample_rate,
            channels: self.channels,
            buffer_frames: self.buffer_frames,
            sample_position,
            project_tick,
            underflows: self.shared.underflows.load(Ordering::Acquire),
            stream_errors: self.shared.stream_errors.load(Ordering::Acquire),
            callback_load: self.shared.callback_load_ppm.load(Ordering::Acquire) as f32
                / 1_000_000.0,
            queue_depth_frames: self.shared.queue_depth_frames.load(Ordering::Acquire),
            online: status == STATUS_ONLINE,
            recovering: status == STATUS_RECOVERING,
            playing: self.shared.playing.load(Ordering::Acquire),
            peaks: self
                .shared
                .peaks
                .iter()
                .map(|peak| f32::from_bits(peak.load(Ordering::Acquire)))
                .collect(),
        }
    }

    pub fn mark_recovering(&self) {
        self.shared
            .status
            .store(STATUS_RECOVERING, Ordering::Release);
    }

    pub fn stream(&self) -> &Stream {
        &self.stream
    }
}

pub fn enumerate_output_devices() -> Result<Vec<AudioDeviceInfo>, AudioError> {
    let host = cpal::default_host();
    let default_id = host
        .default_output_device()
        .and_then(|device| device.id().ok())
        .map(|id| id.to_string());
    let devices = host
        .output_devices()
        .map_err(|error| AudioError::Device(error.to_string()))?;
    let mut output = Vec::new();
    for device in devices {
        let id = device
            .id()
            .map_err(|error| AudioError::Device(error.to_string()))?
            .to_string();
        let config = device
            .default_output_config()
            .map_err(|error| AudioError::Device(error.to_string()))?;
        output.push(AudioDeviceInfo {
            is_default: default_id.as_deref() == Some(&id),
            id,
            name: device.to_string(),
            default_sample_rate: config.sample_rate(),
            default_channels: config.channels(),
            default_buffer_frames: match config.buffer_size() {
                cpal::SupportedBufferSize::Range { min, .. } => *min,
                cpal::SupportedBufferSize::Unknown => 0,
            },
        });
    }
    Ok(output)
}

fn build_stream(
    device: &Device,
    config: &StreamConfig,
    sample_format: SampleFormat,
    consumer: Consumer<f32>,
    shared: Arc<Shared>,
) -> Result<Stream, AudioError> {
    macro_rules! typed {
        ($sample:ty) => {
            build_typed_stream::<$sample>(device, config, consumer, shared)
        };
    }
    match sample_format {
        SampleFormat::I8 => typed!(i8),
        SampleFormat::I16 => typed!(i16),
        SampleFormat::I24 => typed!(cpal::I24),
        SampleFormat::I32 => typed!(i32),
        SampleFormat::I64 => typed!(i64),
        SampleFormat::U8 => typed!(u8),
        SampleFormat::U16 => typed!(u16),
        SampleFormat::U32 => typed!(u32),
        SampleFormat::U64 => typed!(u64),
        SampleFormat::F32 => typed!(f32),
        SampleFormat::F64 => typed!(f64),
        _ => Err(AudioError::Device(format!(
            "unsupported output sample format {sample_format}",
        ))),
    }
}

fn build_typed_stream<T>(
    device: &Device,
    config: &StreamConfig,
    mut consumer: Consumer<f32>,
    shared: Arc<Shared>,
) -> Result<Stream, AudioError>
where
    T: Sample + SizedSample + FromSample<f32>,
{
    let channels = usize::from(config.channels);
    let sample_rate = config.sample_rate;
    let callback_shared = shared.clone();
    let error_shared = shared;
    device
        .build_output_stream(
            *config,
            move |output: &mut [T], _: &OutputCallbackInfo| {
                let started = Instant::now();
                let playing = callback_shared.playing.load(Ordering::Acquire);
                let mut missing = false;
                let mut peaks = [0.0_f32; 64];
                for (index, target) in output.iter_mut().enumerate() {
                    let sample = if playing {
                        consumer.pop().unwrap_or_else(|_| {
                            missing = true;
                            0.0
                        })
                    } else {
                        0.0
                    };
                    peaks[index % channels] = peaks[index % channels].max(sample.abs());
                    *target = T::from_sample(sample.clamp(-1.0, 1.0));
                }
                let frames = output.len() / channels;
                if playing {
                    callback_shared
                        .sample_position
                        .fetch_add(frames as u64, Ordering::AcqRel);
                    if missing {
                        callback_shared.underflows.fetch_add(1, Ordering::AcqRel);
                    }
                }
                callback_shared
                    .queue_depth_frames
                    .store((consumer.slots() / channels) as u64, Ordering::Release);
                for (peak, value) in callback_shared.peaks.iter().zip(peaks) {
                    peak.store(value.to_bits(), Ordering::Release);
                }
                let deadline_nanos =
                    (frames as u128 * 1_000_000_000_u128) / u128::from(sample_rate);
                let load = (started.elapsed().as_nanos() * 1_000_000)
                    .checked_div(deadline_nanos)
                    .unwrap_or(0)
                    .min(u128::from(u32::MAX)) as u32;
                callback_shared
                    .callback_load_ppm
                    .store(load, Ordering::Release);
            },
            move |_error| {
                error_shared.stream_errors.fetch_add(1, Ordering::AcqRel);
                error_shared.status.store(STATUS_OFFLINE, Ordering::Release);
            },
            None,
        )
        .map_err(|error| AudioError::Device(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sample_position_maps_to_exact_project_tick() {
        let shared = Arc::new(Shared {
            playing: AtomicBool::new(true),
            status: AtomicU8::new(STATUS_ONLINE),
            sample_position: AtomicU64::new(48_000),
            underflows: AtomicU64::new(0),
            stream_errors: AtomicU64::new(0),
            callback_load_ppm: AtomicU32::new(0),
            queue_depth_frames: AtomicU64::new(0),
            peaks: vec![AtomicU32::new(0), AtomicU32::new(0)],
        });
        let position = shared.sample_position.load(Ordering::Acquire);
        let tick = u128::from(position) * PROJECT_TICKS_PER_SECOND as u128 / 48_000_u128;
        assert_eq!(tick, PROJECT_TICKS_PER_SECOND as u128);
    }
}
