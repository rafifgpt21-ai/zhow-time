//! Serializable project entities and cross-reference validation.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};
use thiserror::Error;
use uuid::Uuid;
use zhow_timebase::{FrameRate, TimelineTick};

pub const CURRENT_SCHEMA_VERSION: u32 = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ZhowProject {
    pub schema_version: u32,
    pub project_id: Uuid,
    pub meta: ProjectMeta,
    pub settings: ProjectSettings,
    pub assets: Vec<Asset>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub asset_bins: Vec<AssetBin>,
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
pub struct Asset {
    pub id: Uuid,
    pub kind: AssetKind,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bin_id: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_tick: Option<TimelineTick>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relative_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub absolute_path_hint: Option<String>,
    pub byte_length: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssetBin {
    pub id: Uuid,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<Uuid>,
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
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub markers: Vec<Marker>,
    #[serde(rename = "loop", default, skip_serializing_if = "Option::is_none")]
    pub loop_range: Option<LoopRange>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Marker {
    pub id: Uuid,
    pub name: String,
    pub tick: TimelineTick,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoopRange {
    pub start_tick: TimelineTick,
    pub end_tick: TimelineTick,
    pub enabled_by_default: bool,
    pub exit_quantization: LoopExitQuantization,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LoopExitQuantization {
    Immediate,
    Beat,
    Bar,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enabled: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub muted: Option<bool>,
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audio: Option<AudioTrackSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tempo: Option<TempoTrackSettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grid_policy: Option<GridPolicy>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub clips: Vec<MediaClip>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub video: Option<VideoTrackSettings>,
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MediaClip {
    pub id: Uuid,
    pub asset_id: Uuid,
    pub start_tick: TimelineTick,
    pub duration_tick: TimelineTick,
    pub source_in_tick: TimelineTick,
    pub playback_rate: f32,
    pub fade_in_tick: TimelineTick,
    pub fade_out_tick: TimelineTick,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VideoTrackSettings {
    /// Stable physical output binding for this direct pass-through stream.
    pub output_target_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TempoTrackSettings {
    pub clips: Vec<TempoClip>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TempoClip {
    pub id: Uuid,
    pub start_tick: TimelineTick,
    pub duration_tick: TimelineTick,
    pub microseconds_per_quarter: u32,
    pub time_signature_numerator: u8,
    pub time_signature_denominator: u8,
    pub first_bar_number: i32,
    pub pickup_offset_tick: TimelineTick,
    pub continue_grid_from_previous: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GridPolicy {
    pub division: QuantizeDivision,
    pub edit_snap: bool,
    pub runtime_quantize: bool,
    pub musical_lock_default: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QuantizeDivision {
    Bar,
    Beat,
    Half,
    Quarter,
    Eighth,
    Sixteenth,
    ThirtySecond,
    EighthTriplet,
    SixteenthTriplet,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TrackKind {
    Tempo,
    Video,
    Audio,
    Dmx,
    Command,
}

impl ZhowProject {
    pub fn validate_output_targets(&self) -> Result<(), ValidationError> {
        for event in self
            .event_groups
            .iter()
            .flat_map(|group| group.events.iter())
        {
            event.validate_output_targets()?;
        }
        Ok(())
    }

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

        for bin in &self.asset_bins {
            ensure_unique(&mut ids, bin.id)?;
            if invalid_name(&bin.name)
                || bin.parent_id.is_some_and(|parent_id| {
                    parent_id == bin.id || !self.asset_bins.iter().any(|item| item.id == parent_id)
                })
            {
                return Err(ValidationError::InvalidAssetBin(bin.id));
            }
            let mut visited = HashSet::from([bin.id]);
            let mut parent_id = bin.parent_id;
            while let Some(parent) = parent_id {
                if !visited.insert(parent) {
                    return Err(ValidationError::InvalidAssetBin(bin.id));
                }
                parent_id = self
                    .asset_bins
                    .iter()
                    .find(|item| item.id == parent)
                    .and_then(|item| item.parent_id);
            }
        }
        for asset in &self.assets {
            ensure_unique(&mut ids, asset.id)?;
            if asset.display_name.trim().is_empty()
                || asset.display_name.chars().count() > 260
                || asset
                    .bin_id
                    .is_some_and(|bin_id| !self.asset_bins.iter().any(|bin| bin.id == bin_id))
                || asset
                    .duration_tick
                    .is_some_and(|duration| duration <= TimelineTick::ZERO)
                || asset.keywords.len() > 100
                || asset
                    .keywords
                    .iter()
                    .any(|keyword| keyword.trim().is_empty() || keyword.chars().count() > 80)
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
                event.validate_output_targets()?;
                if invalid_name(&event.name) {
                    return Err(ValidationError::InvalidEvent(event.id));
                }
                if event.duration_tick <= TimelineTick::ZERO {
                    return Err(ValidationError::InvalidEventDuration(event.id));
                }
                for marker in &event.markers {
                    ensure_unique(&mut ids, marker.id)?;
                    if invalid_name(&marker.name)
                        || marker.tick < TimelineTick::ZERO
                        || marker.tick > event.duration_tick
                        || marker.color.len() != 7
                        || !marker.color.starts_with('#')
                        || !marker.color[1..]
                            .bytes()
                            .all(|byte| byte.is_ascii_hexdigit())
                    {
                        return Err(ValidationError::InvalidMarker(marker.id));
                    }
                }
                if let Some(loop_range) = &event.loop_range
                    && (loop_range.start_tick < TimelineTick::ZERO
                        || loop_range.end_tick <= loop_range.start_tick
                        || loop_range.end_tick > event.duration_tick)
                {
                    return Err(ValidationError::InvalidLoopRange(event.id));
                }
                let tempo_track_count = event
                    .tracks
                    .iter()
                    .filter(|track| track.kind == TrackKind::Tempo)
                    .count();
                if tempo_track_count > 1
                    || event
                        .tracks
                        .iter()
                        .position(|track| track.kind == TrackKind::Tempo)
                        .is_some_and(|index| index != 0)
                {
                    return Err(ValidationError::InvalidTempoTrackOrder(event.id));
                }
                for track in &event.tracks {
                    ensure_unique(&mut ids, track.id)?;
                    if invalid_name(&track.name) {
                        return Err(ValidationError::InvalidTrack(track.id));
                    }
                    if track.kind == TrackKind::Tempo {
                        if track.audio.is_some()
                            || track.video.is_some()
                            || !track.clips.is_empty()
                            || track.grid_policy.is_some()
                            || track.enabled.is_some()
                            || track.muted.is_some()
                        {
                            return Err(ValidationError::InvalidTempoTrack(track.id));
                        }
                        let tempo = track
                            .tempo
                            .as_ref()
                            .ok_or(ValidationError::InvalidTempoTrack(track.id))?;
                        let mut previous_end = None;
                        for clip in &tempo.clips {
                            ensure_unique(&mut ids, clip.id)?;
                            let end = clip
                                .start_tick
                                .checked_add(clip.duration_tick)
                                .ok_or(ValidationError::InvalidTempoClip(clip.id))?;
                            if clip.start_tick < TimelineTick::ZERO
                                || clip.duration_tick <= TimelineTick::ZERO
                                || end > event.duration_tick
                                || previous_end.is_some_and(|previous| clip.start_tick < previous)
                                || !(10_000..=60_000_000).contains(&clip.microseconds_per_quarter)
                                || !(1..=32).contains(&clip.time_signature_numerator)
                                || !matches!(
                                    clip.time_signature_denominator,
                                    1 | 2 | 4 | 8 | 16 | 32
                                )
                                || !(-999_999..=999_999).contains(&clip.first_bar_number)
                                || clip.pickup_offset_tick.get().unsigned_abs()
                                    > clip.duration_tick.get() as u64
                                || (clip.continue_grid_from_previous
                                    && previous_end != Some(clip.start_tick))
                            {
                                return Err(ValidationError::InvalidTempoClip(clip.id));
                            }
                            previous_end = Some(end);
                        }
                    } else {
                        if track.tempo.is_some() {
                            return Err(ValidationError::InvalidTempoTrack(track.id));
                        }
                        if track.enabled.is_none() || track.muted.is_none() {
                            return Err(ValidationError::InvalidTrack(track.id));
                        }
                    }
                    if track.kind == TrackKind::Video && track.video.is_none() {
                        return Err(ValidationError::InvalidVideoTrack(track.id));
                    }
                    if track.kind != TrackKind::Video && track.video.is_some() {
                        return Err(ValidationError::InvalidVideoTrack(track.id));
                    }
                    if !track.clips.is_empty()
                        && !matches!(track.kind, TrackKind::Audio | TrackKind::Video)
                    {
                        return Err(ValidationError::InvalidMediaClip(track.clips[0].id));
                    }
                    let mut previous_clip_end = None;
                    for clip in &track.clips {
                        ensure_unique(&mut ids, clip.id)?;
                        let end = clip
                            .start_tick
                            .checked_add(clip.duration_tick)
                            .ok_or(ValidationError::InvalidMediaClip(clip.id))?;
                        let valid_asset = self.assets.iter().any(|asset| {
                            asset.id == clip.asset_id
                                && matches!(
                                    (track.kind, asset.kind),
                                    (TrackKind::Audio, AssetKind::Audio)
                                        | (TrackKind::Video, AssetKind::Video)
                                )
                        });
                        if clip.start_tick < TimelineTick::ZERO
                            || clip.duration_tick <= TimelineTick::ZERO
                            || clip.source_in_tick < TimelineTick::ZERO
                            || end > event.duration_tick
                            || previous_clip_end.is_some_and(|previous| clip.start_tick < previous)
                            || !clip.playback_rate.is_finite()
                            || !(0.05..=8.0).contains(&clip.playback_rate)
                            || clip.fade_in_tick < TimelineTick::ZERO
                            || clip.fade_out_tick < TimelineTick::ZERO
                            || clip.fade_in_tick > clip.duration_tick
                            || clip.fade_out_tick > clip.duration_tick
                            || !valid_asset
                        {
                            return Err(ValidationError::InvalidMediaClip(clip.id));
                        }
                        previous_clip_end = Some(end);
                    }
                    if let Some(video) = &track.video {
                        if video.output_target_id.trim().is_empty()
                            || video.output_target_id.chars().count() > 260
                        {
                            return Err(ValidationError::InvalidVideoTrack(track.id));
                        }
                    }
                    if track.grid_policy.as_ref().is_some_and(|policy| {
                        policy.edit_snap || policy.runtime_quantize || policy.musical_lock_default
                    }) && tempo_track_count == 0
                    {
                        return Err(ValidationError::GridPolicyWithoutTempo(track.id));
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

impl PlaybackEvent {
    pub fn validate_output_targets(&self) -> Result<(), ValidationError> {
        let mut seen_targets = HashSet::new();
        for track in &self.tracks {
            if track.kind != TrackKind::Video {
                continue;
            }
            let video = track
                .video
                .as_ref()
                .ok_or(ValidationError::InvalidVideoTrack(track.id))?;
            if !seen_targets.insert(video.output_target_id.as_str()) {
                return Err(ValidationError::DuplicateVideoOutputTarget(
                    video.output_target_id.clone(),
                ));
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
    #[error("asset bin {0} has invalid metadata or hierarchy")]
    InvalidAssetBin(Uuid),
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
    #[error("video track {0} has an invalid output binding")]
    InvalidVideoTrack(Uuid),
    #[error("video output target {0} is assigned to more than one video track in the event")]
    DuplicateVideoOutputTarget(String),
    #[error("media clip {0} has invalid timing, rate, fade, or asset reference")]
    InvalidMediaClip(Uuid),
    #[error("event {0} must contain at most one tempo track, serialized first")]
    InvalidTempoTrackOrder(Uuid),
    #[error("tempo track {0} has invalid structural settings")]
    InvalidTempoTrack(Uuid),
    #[error("tempo clip {0} has invalid timing or musical settings")]
    InvalidTempoClip(Uuid),
    #[error("track {0} has a grid policy but its event has no tempo track")]
    GridPolicyWithoutTempo(Uuid),
    #[error("duplicate project object id {0}")]
    DuplicateId(Uuid),
    #[error("event {0} must have a positive duration")]
    InvalidEventDuration(Uuid),
    #[error("marker {0} has invalid name, color, or event timing")]
    InvalidMarker(Uuid),
    #[error("event {0} has an invalid loop range")]
    InvalidLoopRange(Uuid),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn video_track(id: u128, output_target_id: &str) -> Track {
        Track {
            id: Uuid::from_u128(id),
            name: format!("Video {id}"),
            kind: TrackKind::Video,
            enabled: Some(true),
            muted: Some(false),
            locked: false,
            audio: None,
            tempo: None,
            grid_policy: None,
            clips: Vec::new(),
            video: Some(VideoTrackSettings {
                output_target_id: output_target_id.into(),
            }),
        }
    }

    #[test]
    fn rejects_duplicate_video_output_targets() {
        let event = PlaybackEvent {
            id: Uuid::from_u128(10),
            name: "Show cue".into(),
            duration_tick: TimelineTick::new(1),
            next_action: NextAction::Stop,
            tracks: vec![video_track(11, "hdmi-1"), video_track(12, "hdmi-1")],
            markers: Vec::new(),
            loop_range: None,
        };

        assert_eq!(
            event.validate_output_targets(),
            Err(ValidationError::DuplicateVideoOutputTarget("hdmi-1".into()))
        );
    }

    #[test]
    fn accepts_one_video_track_per_output_target() {
        let event = PlaybackEvent {
            id: Uuid::from_u128(20),
            name: "Two screens".into(),
            duration_tick: TimelineTick::new(1),
            next_action: NextAction::Stop,
            tracks: vec![video_track(21, "hdmi-1"), video_track(22, "hdmi-2")],
            markers: Vec::new(),
            loop_range: None,
        };

        assert_eq!(event.validate_output_targets(), Ok(()));
    }
}
