#[cfg(all(target_os = "windows", target_env = "msvc", feature = "asio"))]
use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU32, AtomicU64, Ordering};
use std::time::Instant;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{
    BufferSize, Device, FromSample, Host, OutputCallbackInfo, Sample, SampleFormat, SizedSample,
    Stream, StreamConfig, SupportedBufferSize, available_hosts, host_from_id,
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStreamOption {
    pub channels: u16,
    pub sample_format: String,
    pub minimum_sample_rate: u32,
    pub maximum_sample_rate: u32,
    pub minimum_buffer_frames: u32,
    pub maximum_buffer_frames: u32,
    pub is_default: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceDescriptor {
    pub id: String,
    pub backend: String,
    pub native_id: String,
    pub name: String,
    pub is_default: bool,
    pub default_sample_rate: u32,
    pub default_channels: u16,
    pub default_sample_format: String,
    pub stream_options: Vec<AudioStreamOption>,
    pub is_available: bool,
    pub availability_error: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInventory {
    pub devices: Vec<AudioDeviceDescriptor>,
    pub asio_compiled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioProfile {
    pub backend: String,
    pub device_id: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub sample_format: String,
    pub buffer_frames: Option<u32>,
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
    flush_requested: AtomicBool,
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
        let inventory = enumerate_output_devices_detailed()?;
        let profile = default_audio_profile(&inventory, 48_000)
            .ok_or_else(|| AudioError::Device("no default output device is available".into()))?;
        Self::open_profile(&profile, queue_frames)
    }

    pub fn open_by_id(device_id: &str, queue_frames: usize) -> Result<Self, AudioError> {
        let default = enumerate_output_devices_detailed()?
            .devices
            .into_iter()
            .find(|device| device.native_id == device_id || device.id == device_id)
            .ok_or_else(|| AudioError::Device("selected output device is unavailable".into()))?;
        Self::open_profile(
            &profile_from_descriptor(&default, default.default_sample_rate),
            queue_frames,
        )
    }

    pub fn open_profile(profile: &AudioProfile, queue_frames: usize) -> Result<Self, AudioError> {
        validate_profile(profile)?;
        let (host, device) = resolve_profile_device(profile)?;
        let supported = device
            .supported_output_configs()
            .map_err(|error| AudioError::Device(error.to_string()))?
            .find(|config| {
                config.channels() == profile.channels
                    && sample_format_name(config.sample_format()) == profile.sample_format
                    && profile.sample_rate >= config.min_sample_rate()
                    && profile.sample_rate <= config.max_sample_rate()
                    && buffer_supported(config.buffer_size(), profile.buffer_frames)
            })
            .ok_or_else(|| {
                AudioError::Device(
                    "selected sample rate, channel count, format, or buffer is unsupported".into(),
                )
            })?;
        let sample_format = supported.sample_format();
        let config = StreamConfig {
            channels: profile.channels,
            sample_rate: profile.sample_rate,
            buffer_size: profile
                .buffer_frames
                .map_or(BufferSize::Default, BufferSize::Fixed),
        };
        Self::open_device(host, device, config, sample_format, queue_frames)
    }

    fn open_device(
        host: Host,
        device: Device,
        config: StreamConfig,
        sample_format: SampleFormat,
        queue_frames: usize,
    ) -> Result<Self, AudioError> {
        let channels = config.channels;
        if channels == 0 || channels > 64 {
            return Err(AudioError::Device(format!(
                "output device exposes {channels} channels; ZhowTime supports 1 to 64"
            )));
        }
        let sample_rate = config.sample_rate;
        let capacity = queue_frames
            .max(1)
            .checked_mul(usize::from(channels))
            .ok_or_else(|| AudioError::Device("audio queue capacity overflow".into()))?;
        let (producer, consumer) = RingBuffer::<f32>::new(capacity);
        let shared = Arc::new(Shared {
            playing: AtomicBool::new(false),
            flush_requested: AtomicBool::new(false),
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
        // ASIO resolves `BufferSize::Default` to the driver's preferred buffer only when the
        // stream is created. Query the stream after creation so telemetry and latency display the
        // actual buffer rather than reporting zero for a valid ASIO default.
        let buffer_frames = stream.buffer_size().unwrap_or(match config.buffer_size {
            cpal::BufferSize::Fixed(frames) => frames,
            cpal::BufferSize::Default => 0,
        });
        let device_id = device
            .id()
            .map_err(|error| AudioError::Device(error.to_string()))?
            .to_string();
        let device_name = device.to_string();

        Ok(Self {
            stream,
            producer,
            shared,
            backend: host.id().name().to_ascii_lowercase(),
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
        self.shared.flush_requested.store(true, Ordering::Release);
        self.shared.sample_position.store(0, Ordering::Release);
    }

    pub fn flush_pending(&self) -> bool {
        self.shared.flush_requested.load(Ordering::Acquire)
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
    Ok(enumerate_output_devices_detailed()?
        .devices
        .into_iter()
        .filter(|device| device.is_available)
        .map(|device| AudioDeviceInfo {
            id: device.id,
            name: device.name,
            is_default: device.is_default,
            default_sample_rate: device.default_sample_rate,
            default_channels: device.default_channels,
            default_buffer_frames: device
                .stream_options
                .iter()
                .find(|option| option.is_default)
                .map_or(0, |option| option.minimum_buffer_frames),
        })
        .collect())
}

pub fn enumerate_output_devices_detailed() -> Result<AudioDeviceInventory, AudioError> {
    let mut output = Vec::new();
    for host_id in available_hosts() {
        let backend = host_id.name().to_ascii_lowercase();
        if backend == "asio" && !cfg!(feature = "asio") {
            continue;
        }
        let host = host_from_id(host_id).map_err(|error| AudioError::Device(error.to_string()))?;
        // ASIO has no system-wide default device; CPAL exposes the first driver as a
        // convenience default. Do not label it as a system default in the UI.
        let default_id = (backend != "asio")
            .then(|| host.default_output_device())
            .flatten()
            .and_then(|device| device.id().ok())
            .map(|id| id.id().to_owned());
        let devices = match host.output_devices() {
            Ok(devices) => devices,
            Err(error) => {
                if backend == "asio" {
                    continue;
                }
                return Err(AudioError::Device(error.to_string()));
            }
        };
        for device in devices {
            let Ok(device_id) = device.id() else {
                continue;
            };
            let native_id = device_id.id().to_owned();
            let Ok(default) = device.default_output_config() else {
                continue;
            };
            let Ok(supported_configs) = device.supported_output_configs() else {
                continue;
            };
            let supported_configs = supported_configs.collect::<Vec<_>>();
            let Some(default_rate) = effective_default_sample_rate(
                default.sample_rate(),
                &supported_configs,
                default.channels(),
                default.sample_format(),
            ) else {
                // A driver with no discoverable sample rate cannot be opened by CPAL. This is
                // seen with ASIO drivers that expose no usable output format until configured.
                continue;
            };
            let default_format = sample_format_name(default.sample_format()).to_owned();
            let default_channels = default.channels();
            let stream_options = supported_configs
                .into_iter()
                .map(|config| {
                    let (minimum_buffer_frames, maximum_buffer_frames) =
                        supported_buffer_range(config.buffer_size());
                    AudioStreamOption {
                        channels: config.channels(),
                        sample_format: sample_format_name(config.sample_format()).to_owned(),
                        minimum_sample_rate: config.min_sample_rate(),
                        maximum_sample_rate: config.max_sample_rate(),
                        minimum_buffer_frames,
                        maximum_buffer_frames,
                        is_default: config.channels() == default_channels
                            && config.sample_format() == default.sample_format()
                            && default_rate >= config.min_sample_rate()
                            && default_rate <= config.max_sample_rate(),
                    }
                })
                .collect();
            output.push(AudioDeviceDescriptor {
                id: format!("{backend}:{native_id}"),
                backend: backend.clone(),
                native_id: native_id.clone(),
                name: device.to_string(),
                is_default: default_id.as_deref() == Some(&native_id),
                default_sample_rate: default_rate,
                default_channels,
                default_sample_format: default_format,
                stream_options,
                is_available: true,
                availability_error: String::new(),
            });
        }
    }
    if cfg!(feature = "asio") {
        for name in registered_asio_driver_names() {
            if output.iter().any(|device| {
                device.backend == "asio" && device.native_id.eq_ignore_ascii_case(&name)
            }) {
                continue;
            }
            output.push(AudioDeviceDescriptor {
                id: format!("asio:{name}"),
                backend: "asio".into(),
                native_id: name.clone(),
                name,
                is_default: false,
                default_sample_rate: 0,
                default_channels: 0,
                default_sample_format: String::new(),
                stream_options: Vec::new(),
                is_available: false,
                availability_error:
                    "ASIO driver is registered but could not be opened for audio output".into(),
            });
        }
    }
    output.sort_by(|left, right| {
        left.backend
            .cmp(&right.backend)
            .then_with(|| right.is_available.cmp(&left.is_available))
            .then_with(|| right.is_default.cmp(&left.is_default))
            .then_with(|| left.name.cmp(&right.name))
    });
    Ok(AudioDeviceInventory {
        devices: output,
        asio_compiled: cfg!(feature = "asio"),
    })
}

#[cfg(all(target_os = "windows", feature = "asio"))]
fn registered_asio_driver_names() -> Vec<String> {
    use winreg::RegKey;
    use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY, KEY_WOW64_64KEY};

    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let mut names = BTreeMap::new();
    for view in [KEY_WOW64_64KEY, KEY_WOW64_32KEY] {
        let Ok(asio_key) = hklm.open_subkey_with_flags("SOFTWARE\\ASIO", KEY_READ | view) else {
            continue;
        };
        for key_name in asio_key.enum_keys().filter_map(Result::ok) {
            let driver_name = asio_key
                .open_subkey_with_flags(&key_name, KEY_READ)
                .ok()
                .and_then(|driver_key| driver_key.get_value::<String, _>("description").ok())
                .filter(|description| !description.trim().is_empty())
                .unwrap_or(key_name);
            names
                .entry(driver_name.to_ascii_lowercase())
                .or_insert(driver_name);
        }
    }
    names.into_values().collect()
}

#[cfg(not(all(target_os = "windows", target_env = "msvc", feature = "asio")))]
fn registered_asio_driver_names() -> Vec<String> {
    Vec::new()
}

#[cfg(all(target_os = "windows", feature = "asio"))]
pub fn open_asio_control_panel() -> Result<(), AudioError> {
    unsafe extern "C" {
        #[link_name = "\u{1}?ASIOControlPanel@@YAJXZ"]
        fn asio_control_panel() -> i32;
    }

    // The ASIO SDK explicitly documents the return code as informational for control panels.
    // Still surface the standard negative ASIO error range when a driver rejects the request.
    let result = unsafe { asio_control_panel() };
    if result < 0 {
        return Err(AudioError::Device(format!(
            "ASIO driver did not provide a control panel (error {result})"
        )));
    }
    Ok(())
}

#[cfg(not(all(target_os = "windows", feature = "asio")))]
pub fn open_asio_control_panel() -> Result<(), AudioError> {
    Err(AudioError::Device(
        "ASIO control panel support is not compiled in this build".into(),
    ))
}

pub fn default_audio_profile(
    inventory: &AudioDeviceInventory,
    preferred_sample_rate: u32,
) -> Option<AudioProfile> {
    let device = cfg!(feature = "asio")
        .then(|| {
            inventory
                .devices
                .iter()
                .find(|device| device.backend == "asio" && device.is_available)
        })
        .flatten()
        .or_else(|| {
            inventory
                .devices
                .iter()
                .find(|device| device.backend == "wasapi" && device.is_default)
        })
        .or_else(|| {
            inventory
                .devices
                .iter()
                .find(|device| device.backend == "wasapi")
        })
        .or_else(|| inventory.devices.first())?;
    let sample_rate = device
        .stream_options
        .iter()
        .find(|option| {
            option.channels == device.default_channels
                && option.sample_format == device.default_sample_format
                && preferred_sample_rate >= option.minimum_sample_rate
                && preferred_sample_rate <= option.maximum_sample_rate
        })
        .map_or(device.default_sample_rate, |_| preferred_sample_rate);
    Some(profile_from_descriptor(device, sample_rate))
}

fn profile_from_descriptor(device: &AudioDeviceDescriptor, sample_rate: u32) -> AudioProfile {
    AudioProfile {
        backend: device.backend.clone(),
        device_id: device.id.clone(),
        sample_rate,
        channels: device.default_channels,
        sample_format: device.default_sample_format.clone(),
        buffer_frames: None,
    }
}

fn validate_profile(profile: &AudioProfile) -> Result<(), AudioError> {
    if profile.backend.is_empty()
        || !profile
            .device_id
            .starts_with(&format!("{}:", profile.backend))
        || profile.sample_rate == 0
        || profile.channels == 0
        || profile.channels > 64
    {
        return Err(AudioError::Device("invalid audio profile".into()));
    }
    if profile.buffer_frames == Some(0) {
        return Err(AudioError::Device(
            "audio buffer must be greater than zero".into(),
        ));
    }
    Ok(())
}

fn resolve_profile_device(profile: &AudioProfile) -> Result<(Host, Device), AudioError> {
    let host_id = available_hosts()
        .into_iter()
        .find(|id| id.name().eq_ignore_ascii_case(&profile.backend))
        .ok_or_else(|| {
            AudioError::Device(format!("audio backend {} is unavailable", profile.backend))
        })?;
    let host = host_from_id(host_id).map_err(|error| AudioError::Device(error.to_string()))?;
    let native_id = profile
        .device_id
        .strip_prefix(&format!("{}:", profile.backend))
        .ok_or_else(|| AudioError::Device("audio device ID does not match its backend".into()))?;
    let legacy_native_id = native_id
        .strip_prefix(&format!("{}:", profile.backend))
        .unwrap_or(native_id);
    let device = host
        .output_devices()
        .map_err(|error| AudioError::Device(error.to_string()))?
        .find(|device| {
            device.id().is_ok_and(|id| {
                // New profiles store CPAL's backend-specific ID. Also accept the old
                // double-prefixed form so users do not lose a saved device when upgrading.
                id.id() == native_id
                    || id.id() == legacy_native_id
                    || id.to_string() == profile.device_id
            })
        })
        .ok_or_else(|| AudioError::Device("selected output device is unavailable".into()))?;
    Ok((host, device))
}

fn effective_default_sample_rate(
    default_rate: u32,
    supported_configs: &[cpal::SupportedStreamConfigRange],
    default_channels: u16,
    default_format: SampleFormat,
) -> Option<u32> {
    if default_rate > 0 {
        return Some(default_rate);
    }
    supported_configs
        .iter()
        .find(|config| {
            config.channels() == default_channels
                && config.sample_format() == default_format
                && config.min_sample_rate() > 0
        })
        .map(|config| config.min_sample_rate())
        .or_else(|| {
            supported_configs
                .iter()
                .find(|config| config.min_sample_rate() > 0)
                .map(|config| config.min_sample_rate())
        })
}

fn buffer_supported(supported: &SupportedBufferSize, requested: Option<u32>) -> bool {
    match (supported, requested) {
        (_, None) | (SupportedBufferSize::Unknown, Some(_)) => true,
        (SupportedBufferSize::Range { min, max }, Some(value)) => value >= *min && value <= *max,
    }
}

fn supported_buffer_range(supported: &SupportedBufferSize) -> (u32, u32) {
    match supported {
        SupportedBufferSize::Range { min, max } => (*min, *max),
        SupportedBufferSize::Unknown => (0, 0),
    }
}

fn sample_format_name(format: SampleFormat) -> &'static str {
    match format {
        SampleFormat::I8 => "i8",
        SampleFormat::I16 => "i16",
        SampleFormat::I24 => "i24",
        SampleFormat::I32 => "i32",
        SampleFormat::I64 => "i64",
        SampleFormat::U8 => "u8",
        SampleFormat::U16 => "u16",
        SampleFormat::U32 => "u32",
        SampleFormat::U64 => "u64",
        SampleFormat::F32 => "f32",
        SampleFormat::F64 => "f64",
        _ => "unknown",
    }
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
                if callback_shared
                    .flush_requested
                    .swap(false, Ordering::AcqRel)
                {
                    let queued = consumer.slots();
                    if let Ok(chunk) = consumer.read_chunk(queued) {
                        chunk.commit_all();
                    }
                }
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

    fn descriptor(
        backend: &str,
        native_id: &str,
        is_default: bool,
        minimum_sample_rate: u32,
        maximum_sample_rate: u32,
    ) -> AudioDeviceDescriptor {
        AudioDeviceDescriptor {
            id: format!("{backend}:{native_id}"),
            backend: backend.into(),
            native_id: native_id.into(),
            name: format!("{backend} output"),
            is_default,
            default_sample_rate: 48_000,
            default_channels: 2,
            default_sample_format: "f32".into(),
            stream_options: vec![AudioStreamOption {
                channels: 2,
                sample_format: "f32".into(),
                minimum_sample_rate,
                maximum_sample_rate,
                minimum_buffer_frames: 64,
                maximum_buffer_frames: 2048,
                is_default: true,
            }],
            is_available: true,
            availability_error: String::new(),
        }
    }

    #[cfg(not(feature = "asio"))]
    #[test]
    fn default_profile_prefers_wasapi_and_project_sample_rate() {
        let inventory = AudioDeviceInventory {
            devices: vec![
                descriptor("asio", "asio-1", true, 44_100, 96_000),
                descriptor("wasapi", "wasapi-1", true, 44_100, 96_000),
            ],
            asio_compiled: true,
        };

        let profile = default_audio_profile(&inventory, 96_000).expect("profile");

        assert_eq!(profile.backend, "wasapi");
        assert_eq!(profile.device_id, "wasapi:wasapi-1");
        assert_eq!(profile.sample_rate, 96_000);
        assert_eq!(profile.channels, 2);
        assert_eq!(profile.buffer_frames, None);
    }

    #[test]
    fn default_profile_uses_device_rate_when_project_rate_is_unsupported() {
        let inventory = AudioDeviceInventory {
            devices: vec![descriptor("wasapi", "wasapi-1", true, 44_100, 48_000)],
            asio_compiled: false,
        };

        let profile = default_audio_profile(&inventory, 192_000).expect("profile");

        assert_eq!(profile.sample_rate, 48_000);
    }

    #[cfg(feature = "asio")]
    #[test]
    fn asio_build_prefers_an_asio_profile_when_available() {
        let inventory = AudioDeviceInventory {
            devices: vec![
                descriptor("wasapi", "wasapi-1", true, 44_100, 96_000),
                descriptor("asio", "asio-1", false, 44_100, 96_000),
            ],
            asio_compiled: true,
        };

        let profile = default_audio_profile(&inventory, 48_000).expect("profile");

        assert_eq!(profile.backend, "asio");
        assert_eq!(profile.device_id, "asio:asio-1");
    }

    #[test]
    fn profile_identity_must_match_its_backend() {
        let profile = AudioProfile {
            backend: "asio".into(),
            device_id: "wasapi:device-1".into(),
            sample_rate: 48_000,
            channels: 2,
            sample_format: "f32".into(),
            buffer_frames: Some(256),
        };

        assert!(validate_profile(&profile).is_err());
    }

    #[test]
    fn asio_zero_default_rate_uses_a_discoverable_supported_rate() {
        let supported = vec![cpal::SupportedStreamConfigRange::new(
            2,
            48_000,
            48_000,
            SupportedBufferSize::Range {
                min: 64,
                max: 1_024,
            },
            SampleFormat::F32,
        )];

        assert_eq!(
            effective_default_sample_rate(0, &supported, 2, SampleFormat::F32),
            Some(48_000)
        );
    }

    #[test]
    fn asio_zero_default_rate_falls_back_to_any_supported_output_rate() {
        let supported = vec![cpal::SupportedStreamConfigRange::new(
            8,
            96_000,
            96_000,
            SupportedBufferSize::Range {
                min: 32,
                max: 2_048,
            },
            SampleFormat::I32,
        )];

        assert_eq!(
            effective_default_sample_rate(0, &supported, 2, SampleFormat::F32),
            Some(96_000)
        );
    }

    #[test]
    fn sample_position_maps_to_exact_project_tick() {
        let shared = Arc::new(Shared {
            playing: AtomicBool::new(true),
            flush_requested: AtomicBool::new(false),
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
