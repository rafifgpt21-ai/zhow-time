//! Serializable project entities and cross-reference validation.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;
use zhow_timebase::{FrameRate, TimelineTick};

pub const CURRENT_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ZhowProject {
    pub schema_version: u32,
    pub project_id: Uuid,
    pub meta: ProjectMeta,
    pub settings: ProjectSettings,
    pub tempo_map: Vec<TempoSegment>,
    pub assets: Vec<Asset>,
    pub event_groups: Vec<EventGroup>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMeta {
    pub title: String,
    pub description: Option<String>,
    pub created_at: String,
    pub modified_at: String,
    pub app_version: String,
    pub frame_rate: FrameRate,
    pub sample_rate: u32,
    pub canvas: Canvas,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Canvas {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSettings {
    pub master_volume: f32,
    pub master_opacity: f32,
    pub master_dimmer: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TempoSegment {
    pub start_tick: TimelineTick,
    pub microseconds_per_quarter: u32,
    pub time_signature_numerator: u8,
    pub time_signature_denominator: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: Uuid,
    pub kind: AssetKind,
    pub display_name: String,
    pub relative_path: Option<String>,
    pub absolute_path_hint: Option<String>,
    pub byte_length: String,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AssetKind {
    Video,
    Audio,
    Image,
    Other,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventGroup {
    pub id: Uuid,
    pub name: String,
    pub color: String,
    pub events: Vec<PlaybackEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackEvent {
    pub id: Uuid,
    pub name: String,
    pub duration_tick: TimelineTick,
    pub next_action: NextAction,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NextAction {
    AutoAdvance,
    WaitForGo,
    LoopEvent,
    Stop,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub id: Uuid,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: TrackKind,
    pub enabled: bool,
    pub muted: bool,
    pub locked: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackKind {
    Video,
    Audio,
    Dmx,
    Command,
}

impl ZhowProject {
    pub fn validate(&self) -> Result<(), ValidationError> {
        if self.schema_version != CURRENT_SCHEMA_VERSION {
            return Err(ValidationError::UnsupportedSchema(self.schema_version));
        }
        if self.meta.title.trim().is_empty() {
            return Err(ValidationError::EmptyProjectTitle);
        }
        if self.tempo_map.is_empty() {
            return Err(ValidationError::MissingTempoMap);
        }
        if self.meta.canvas.width == 0 || self.meta.canvas.height == 0 {
            return Err(ValidationError::InvalidCanvas);
        }
        if !matches!(self.meta.sample_rate, 44_100 | 48_000 | 96_000) {
            return Err(ValidationError::InvalidSampleRate(self.meta.sample_rate));
        }
        FrameRate::new(
            self.meta.frame_rate.numerator,
            self.meta.frame_rate.denominator,
            self.meta.frame_rate.drop_frame,
        )
        .map_err(|_| ValidationError::InvalidFrameRate)?;
        for value in [
            self.settings.master_volume,
            self.settings.master_opacity,
            self.settings.master_dimmer,
        ] {
            if !value.is_finite() || !(0.0..=1.0).contains(&value) {
                return Err(ValidationError::InvalidMasterValue);
            }
        }

        let mut ids = HashSet::new();
        ids.insert(self.project_id);

        for asset in &self.assets {
            ensure_unique(&mut ids, asset.id)?;
        }
        for group in &self.event_groups {
            ensure_unique(&mut ids, group.id)?;
            for event in &group.events {
                ensure_unique(&mut ids, event.id)?;
                if event.duration_tick <= TimelineTick::ZERO {
                    return Err(ValidationError::InvalidEventDuration(event.id));
                }
                for track in &event.tracks {
                    ensure_unique(&mut ids, track.id)?;
                }
            }
        }

        Ok(())
    }
}

fn ensure_unique(ids: &mut HashSet<Uuid>, id: Uuid) -> Result<(), ValidationError> {
    if ids.insert(id) {
        Ok(())
    } else {
        Err(ValidationError::DuplicateId(id))
    }
}

#[derive(Debug, Error, PartialEq)]
pub enum ValidationError {
    #[error("unsupported project schema version {0}")]
    UnsupportedSchema(u32),
    #[error("project title must not be empty")]
    EmptyProjectTitle,
    #[error("project must contain a tempo map")]
    MissingTempoMap,
    #[error("canvas dimensions must be positive")]
    InvalidCanvas,
    #[error("unsupported sample rate {0}")]
    InvalidSampleRate(u32),
    #[error("unsupported or inconsistent display frame rate")]
    InvalidFrameRate,
    #[error("master values must be finite and between zero and one")]
    InvalidMasterValue,
    #[error("duplicate project object id {0}")]
    DuplicateId(Uuid),
    #[error("event {0} must have a positive duration")]
    InvalidEventDuration(Uuid),
}
