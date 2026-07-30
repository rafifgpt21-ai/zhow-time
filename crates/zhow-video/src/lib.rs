//! Bounded video probing, decoding, scheduling, composition, and output matching.

mod compositor;
mod gpu;
mod media;
mod output;
mod scheduler;

pub use compositor::{BlendMode, Compositor, CornerPin, Layer, NormalizedPoint};
pub use gpu::{GpuFrameTexture, GpuVideoBackend};
pub use media::{
    DecodeMessage, VideoBackend, VideoDecodeStream, VideoFrame, VideoProbe, probe_video,
    spawn_video_decode,
};
pub use output::{DisplayDescriptor, OutputMatch, OutputMatchRule, match_output};
pub use scheduler::{FrameDecision, FrameScheduler, FrameSchedulerStats};

use thiserror::Error;

#[derive(Debug, Error)]
pub enum VideoError {
    #[error("video I/O failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("FFmpeg video backend is unavailable: {0}")]
    BackendUnavailable(String),
    #[error("unsupported or corrupt video media: {0}")]
    Media(String),
    #[error("video decode queue capacity must be positive")]
    InvalidQueueCapacity,
    #[error("video frame dimensions or data length are invalid")]
    InvalidFrame,
    #[error("video composition configuration is invalid: {0}")]
    Composition(String),
    #[error("GPU video backend failed: {0}")]
    Gpu(String),
}
