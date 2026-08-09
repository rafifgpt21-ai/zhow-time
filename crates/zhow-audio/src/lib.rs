//! Audio probing, decoding, routing, metering, and real-time output primitives.

mod media;
mod realtime;
mod resample;
mod routing;
mod soak;

pub use media::{
    AudioBlock, AudioProbe, ReadAheadMessage, ReadAheadStream, WaveformAnalysis, WaveformPoint,
    analyze_waveform, probe_audio, spawn_read_ahead, spawn_read_ahead_at,
};
pub use realtime::{
    AudioDeviceDescriptor, AudioDeviceInfo, AudioDeviceInventory, AudioProfile, AudioStreamOption,
    AudioTelemetry, CpalAudioOutput, default_audio_profile, enumerate_output_devices,
    enumerate_output_devices_detailed, open_asio_control_panel,
};
pub use resample::resample_planar_linear;
pub use routing::{MAX_LOGICAL_CHANNELS, RoutingMatrix};
pub use soak::DeterministicAudioHarness;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum AudioError {
    #[error("audio I/O failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("unsupported or corrupt audio media: {0}")]
    Media(String),
    #[error("audio device failure: {0}")]
    Device(String),
    #[error("audio routing configuration is invalid: {0}")]
    Routing(String),
    #[error("audio render queue is full")]
    QueueFull,
    #[error("audio read-ahead worker disconnected")]
    ReadAheadDisconnected,
}
