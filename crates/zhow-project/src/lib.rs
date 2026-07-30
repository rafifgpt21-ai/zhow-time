//! Validated project persistence, recovery, asset discovery, and portable packages.

mod assets;
mod package;
mod persistence;

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{Value, json};
use thiserror::Error;
use uuid::Uuid;
use zhow_domain::{ValidationError, ZhowProject};
use zhow_timebase::TimelineTick;

pub use assets::{AssetResolution, AssetStatus, scan_assets, scan_relink_candidates};
pub use package::{PackageImport, export_package, import_package};
pub use persistence::{
    RecoveryCandidate, autosave_path, discard_recovery, list_recoveries, load, save_atomic,
    save_autosave,
};

pub fn parse_and_validate(source: &str) -> Result<ZhowProject, ProjectError> {
    let mut value: Value = serde_json::from_str(source)?;
    if value.get("schemaVersion").and_then(Value::as_u64) == Some(1) {
        value = migrate_v1(value)?;
    }
    let project: ZhowProject = serde_json::from_value(value)?;
    project.validate()?;
    Ok(project)
}

pub fn serialize(project: &ZhowProject) -> Result<String, ProjectError> {
    project.validate()?;
    let mut source = serde_json::to_string_pretty(project)?;
    source.push('\n');
    Ok(source)
}

#[derive(Debug, Error)]
pub enum ProjectError {
    #[error("project I/O failed: {0}")]
    Io(#[from] std::io::Error),
    #[error("project JSON is invalid: {0}")]
    Json(#[from] serde_json::Error),
    #[error("project domain validation failed: {0}")]
    Validation(#[from] ValidationError),
    #[error("project migration failed: {0}")]
    Migration(String),
    #[error("atomic project write failed: {0}")]
    AtomicWrite(String),
    #[error("ZIP package failed: {0}")]
    Zip(#[from] zip::result::ZipError),
    #[error("package is invalid: {0}")]
    InvalidPackage(String),
    #[error("required asset {asset_id} is missing: {path}")]
    MissingAsset { asset_id: Uuid, path: PathBuf },
    #[error("package contains too many entries")]
    TooManyPackageEntries,
    #[error("package expanded size exceeds the configured limit")]
    PackageTooLarge,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyTempoSegment {
    start_tick: TimelineTick,
    microseconds_per_quarter: u32,
    time_signature_numerator: u8,
    time_signature_denominator: u8,
}

fn migrate_v1(mut value: Value) -> Result<Value, ProjectError> {
    let root = value
        .as_object_mut()
        .ok_or_else(|| ProjectError::Migration("project root must be an object".into()))?;
    let project_id = root
        .get("projectId")
        .and_then(Value::as_str)
        .ok_or_else(|| ProjectError::Migration("projectId is required".into()))?
        .to_string();
    Uuid::parse_str(&project_id)
        .map_err(|_| ProjectError::Migration("projectId must be a UUID".into()))?;
    let tempo_map: Vec<LegacyTempoSegment> = serde_json::from_value(
        root.remove("tempoMap")
            .ok_or_else(|| ProjectError::Migration("v1 tempoMap is required".into()))?,
    )?;
    if tempo_map.is_empty()
        || tempo_map
            .first()
            .is_some_and(|segment| segment.start_tick > TimelineTick::ZERO)
        || tempo_map
            .windows(2)
            .any(|pair| pair[0].start_tick >= pair[1].start_tick)
    {
        return Err(ProjectError::Migration(
            "v1 tempoMap must be non-empty, strictly ordered, and begin by tick zero".into(),
        ));
    }

    let groups = root
        .get_mut("eventGroups")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| ProjectError::Migration("eventGroups must be an array".into()))?;
    for group in groups {
        let events = group
            .get_mut("events")
            .and_then(Value::as_array_mut)
            .ok_or_else(|| ProjectError::Migration("events must be an array".into()))?;
        for event in events {
            migrate_event_tempo(event, &tempo_map)?;
        }
    }
    root.insert("schemaVersion".into(), Value::from(2));
    Ok(value)
}

fn migrate_event_tempo(
    event: &mut Value,
    tempo_map: &[LegacyTempoSegment],
) -> Result<(), ProjectError> {
    let event_id = event
        .get("id")
        .and_then(Value::as_str)
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or_else(|| ProjectError::Migration("event id must be a UUID".into()))?;
    let event_duration = event
        .get("durationTick")
        .and_then(Value::as_str)
        .and_then(|tick| tick.parse::<i64>().ok())
        .filter(|duration| *duration > 0)
        .ok_or_else(|| ProjectError::Migration("event duration must be positive".into()))?;
    let tracks = event
        .get_mut("tracks")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| ProjectError::Migration("event tracks must be an array".into()))?;

    let mut clips = Vec::new();
    for (index, segment) in tempo_map.iter().enumerate() {
        let start = segment.start_tick.get().max(0);
        let next_start = tempo_map
            .get(index + 1)
            .map_or(event_duration, |next| next.start_tick.get())
            .min(event_duration);
        if start >= event_duration || next_start <= start {
            continue;
        }
        let clip_id = Uuid::new_v5(
            &event_id,
            format!("zhowtime:v1-tempo-clip:{index}").as_bytes(),
        );
        clips.push(json!({
            "id": clip_id,
            "startTick": start.to_string(),
            "durationTick": (next_start - start).to_string(),
            "microsecondsPerQuarter": segment.microseconds_per_quarter,
            "timeSignatureNumerator": segment.time_signature_numerator,
            "timeSignatureDenominator": segment.time_signature_denominator,
            "firstBarNumber": 1,
            "pickupOffsetTick": "0",
            "continueGridFromPrevious": !clips.is_empty()
        }));
    }
    if !clips.is_empty() {
        let track_id = Uuid::new_v5(&event_id, b"zhowtime:v1-tempo-track");
        tracks.insert(
            0,
            json!({
                "id": track_id,
                "name": "Migrated Tempo",
                "type": "tempo",
                "locked": true,
                "tempo": { "clips": clips }
            }),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) const MINIMAL_PROJECT: &str =
        include_str!("../../../schemas/golden/v1/valid/minimal.zhow");

    #[test]
    fn validates_and_round_trips_minimal_project() {
        let project = parse_and_validate(MINIMAL_PROJECT).expect("valid project");
        let serialized = serialize(&project).expect("serializable project");

        assert!(serialized.contains(r#""schemaVersion": 2"#));
        assert!(!serialized.contains(r#""tempoMap""#));
        assert_eq!(project.meta.title, "Phase One");
    }

    #[test]
    fn accepts_multiple_event_local_tempo_regions() {
        let project = parse_and_validate(include_str!(
            "../../../schemas/golden/v2/valid/multiple-tempo-regions.zhow"
        ))
        .expect("valid v2 project");
        let event = &project.event_groups[0].events[0];
        let tempo = event.tracks[0].tempo.as_ref().expect("tempo settings");

        assert_eq!(tempo.clips.len(), 2);
        assert_eq!(tempo.clips[0].duration_tick.get(), 211_680_000);
        assert_eq!(tempo.clips[1].start_tick.get(), 352_800_000);
    }

    #[test]
    fn migration_creates_a_deterministic_tempo_track_for_each_v1_event() {
        let mut legacy: Value = serde_json::from_str(MINIMAL_PROJECT).expect("legacy JSON");
        legacy["eventGroups"] = json!([{
            "id": "0198fe5b-ecb3-7d21-8db8-7ba9039d3570",
            "name": "Show",
            "color": "#42c9bb",
            "events": [{
                "id": "0198fe5b-ecb3-7d21-8db8-7ba9039d3571",
                "name": "Opening",
                "durationTick": "705600000",
                "nextAction": "stop",
                "tracks": []
            }]
        }]);
        let source = serde_json::to_string(&legacy).expect("legacy source");
        let first = parse_and_validate(&source).expect("first migration");
        let second = parse_and_validate(&source).expect("second migration");
        let first_track = &first.event_groups[0].events[0].tracks[0];
        let second_track = &second.event_groups[0].events[0].tracks[0];

        assert_eq!(first_track.id, second_track.id);
        assert_eq!(first_track.tempo.as_ref().expect("tempo").clips.len(), 1);
    }

    #[test]
    fn rejects_domain_invalid_golden_projects() {
        for source in [
            include_str!("../../../schemas/golden/v1/invalid/unsupported-frame-rate.zhow"),
            include_str!("../../../schemas/golden/v1/invalid/duplicate-id.zhow"),
        ] {
            assert!(parse_and_validate(source).is_err());
        }
    }
}
