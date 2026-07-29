//! Serializable project entities and cross-reference validation.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;
use zhow_timebase::{FrameRate, TimelineTick};

pub const CURRENT_SCHEMA_VERSION: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Canvas {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProjectSettings {
    pub master_volume: f32,
    pub master_opacity: f32,
    pub master_dimmer: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TempoSegment {
    pub start_tick: TimelineTick,
    pub microseconds_per_quarter: u32,
    pub time_signature_numerator: u8,
    pub time_signature_denominator: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Asset {
    pub id: Uuid,
    pub kind: AssetKind,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub absolute_path_hint: Option<String>,
    pub byte_length: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EventGroup {
    pub id: Uuid,
    pub name: String,
    pub color: String,
    pub events: Vec<PlaybackEvent>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PlaybackEvent {
    pub id: Uuid,
    pub name: String,
    pub duration_tick: TimelineTick,
    pub next_action: NextAction,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NextAction {
    AutoAdvance,
    WaitForGo,
    LoopEvent,
    Stop,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Track {
    pub id: Uuid,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: TrackKind,
    pub enabled: bool,
    pub muted: bool,
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio: Option<AudioTrackSettings>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AudioTrackSettings {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<Uuid>,
    pub gain_db: f32,
    pub pan: f32,
    pub output_channels: Vec<u16>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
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
        if self.meta.title.chars().count() > 200
            || self
                .meta
                .description
                .as_ref()
                .is_some_and(|description| description.chars().count() > 4_000)
            || self.meta.app_version.chars().count() > 40
        {
            return Err(ValidationError::InvalidMetadata);
        }
        if self.tempo_map.is_empty() {
            return Err(ValidationError::MissingTempoMap);
        }
        if self.meta.canvas.width == 0
            || self.meta.canvas.height == 0
            || self.meta.canvas.width > 16_384
            || self.meta.canvas.height > 16_384
        {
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

        let mut previous_tempo_tick = None;
        for segment in &self.tempo_map {
            if previous_tempo_tick.is_some_and(|previous| segment.start_tick <= previous)
                || !(10_000..=60_000_000).contains(&segment.microseconds_per_quarter)
                || !(1..=32).contains(&segment.time_signature_numerator)
                || !matches!(segment.time_signature_denominator, 1 | 2 | 4 | 8 | 16 | 32)
            {
                return Err(ValidationError::InvalidTempoMap);
            }
            previous_tempo_tick = Some(segment.start_tick);
        }

        for asset in &self.assets {
            ensure_unique(&mut ids, asset.id)?;
            if asset.display_name.trim().is_empty()
                || asset.display_name.chars().count() > 260
                || asset
                    .relative_path
                    .as_ref()
                    .is_some_and(|path| path.chars().count() > 4_096)
                || asset
                    .absolute_path_hint
                    .as_ref()
                    .is_some_and(|path| path.chars().count() > 4_096)
                || asset.byte_length.len() > 20
                || !asset.byte_length.bytes().all(|byte| byte.is_ascii_digit())
                || asset.byte_length.parse::<u64>().is_err()
                || asset.sha256.as_ref().is_some_and(|checksum| {
                    checksum.len() != 64 || !checksum.bytes().all(|byte| byte.is_ascii_hexdigit())
                })
            {
                return Err(ValidationError::InvalidAsset(asset.id));
            }
        }
        for group in &self.event_groups {
            ensure_unique(&mut ids, group.id)?;
            if invalid_name(&group.name)
                || group.color.len() != 7
                || !group.color.starts_with('#')
                || !group.color[1..]
                    .bytes()
                    .all(|byte| byte.is_ascii_hexdigit())
            {
                return Err(ValidationError::InvalidEventGroup(group.id));
            }
            for event in &group.events {
                ensure_unique(&mut ids, event.id)?;
                if invalid_name(&event.name) {
                    return Err(ValidationError::InvalidEvent(event.id));
                }
                if event.duration_tick <= TimelineTick::ZERO {
                    return Err(ValidationError::InvalidEventDuration(event.id));
                }
                for track in &event.tracks {
                    ensure_unique(&mut ids, track.id)?;
                    if invalid_name(&track.name) {
                        return Err(ValidationError::InvalidTrack(track.id));
                    }
                    if let Some(audio) = &track.audio {
                        if track.kind != TrackKind::Audio
                            || !audio.gain_db.is_finite()
                            || !(-96.0..=24.0).contains(&audio.gain_db)
                            || !audio.pan.is_finite()
                            || !(-1.0..=1.0).contains(&audio.pan)
                            || audio.output_channels.is_empty()
                            || audio.output_channels.len() > 64
                            || audio
                                .output_channels
                                .iter()
                                .any(|channel| !(1..=64).contains(channel))
                        {
                            return Err(ValidationError::InvalidAudioTrack(track.id));
                        }
                        let mut outputs = HashSet::new();
                        if !audio
                            .output_channels
                            .iter()
                            .all(|channel| outputs.insert(*channel))
                        {
                            return Err(ValidationError::InvalidAudioTrack(track.id));
                        }
                        if let Some(asset_id) = audio.asset_id {
                            let valid_asset = self.assets.iter().any(|asset| {
                                asset.id == asset_id && matches!(asset.kind, AssetKind::Audio)
                            });
                            if !valid_asset {
                                return Err(ValidationError::InvalidAudioTrackAsset {
                                    track_id: track.id,
                                    asset_id,
                                });
                            }
                        }
                    }
                }
            }
        }

        Ok(())
    }
}

fn invalid_name(value: &str) -> bool {
    value.trim().is_empty() || value.chars().count() > 200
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
    #[error("project metadata exceeds supported limits")]
    InvalidMetadata,
    #[error("project must contain a tempo map")]
    MissingTempoMap,
    #[error("tempo map is invalid or not strictly ordered")]
    InvalidTempoMap,
    #[error("canvas dimensions must be positive")]
    InvalidCanvas,
    #[error("unsupported sample rate {0}")]
    InvalidSampleRate(u32),
    #[error("unsupported or inconsistent display frame rate")]
    InvalidFrameRate,
    #[error("master values must be finite and between zero and one")]
    InvalidMasterValue,
    #[error("asset {0} has invalid metadata")]
    InvalidAsset(Uuid),
    #[error("event group {0} has invalid metadata")]
    InvalidEventGroup(Uuid),
    #[error("event {0} has invalid metadata")]
    InvalidEvent(Uuid),
    #[error("track {0} has invalid metadata")]
    InvalidTrack(Uuid),
    #[error("audio track {0} has invalid gain, pan, or routing")]
    InvalidAudioTrack(Uuid),
    #[error("audio track {track_id} references missing or non-audio asset {asset_id}")]
    InvalidAudioTrackAsset { track_id: Uuid, asset_id: Uuid },
    #[error("duplicate project object id {0}")]
    DuplicateId(Uuid),
    #[error("event {0} must have a positive duration")]
    InvalidEventDuration(Uuid),
}
