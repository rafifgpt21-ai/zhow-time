//! Project parsing. Atomic persistence and migrations are introduced in Phase 1.

use thiserror::Error;
use zhow_domain::{ValidationError, ZhowProject};

pub fn parse_and_validate(source: &str) -> Result<ZhowProject, ProjectError> {
    let project: ZhowProject = serde_json::from_str(source)?;
    project.validate()?;
    Ok(project)
}

pub fn serialize(project: &ZhowProject) -> Result<String, ProjectError> {
    project.validate()?;
    Ok(serde_json::to_string_pretty(project)?)
}

#[derive(Debug, Error)]
pub enum ProjectError {
    #[error("project JSON is invalid: {0}")]
    Json(#[from] serde_json::Error),
    #[error("project domain validation failed: {0}")]
    Validation(#[from] ValidationError),
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINIMAL_PROJECT: &str = r##"
    {
      "schemaVersion": 1,
      "projectId": "0198fe5b-ecb3-7d21-8db8-7ba9039d356d",
      "meta": {
        "title": "Phase Zero",
        "description": null,
        "createdAt": "2026-07-29T00:00:00Z",
        "modifiedAt": "2026-07-29T00:00:00Z",
        "appVersion": "0.1.0",
        "frameRate": {
          "numerator": 60000,
          "denominator": 1000,
          "dropFrame": false
        },
        "sampleRate": 48000,
        "canvas": { "width": 1920, "height": 1080 }
      },
      "settings": {
        "masterVolume": 1.0,
        "masterOpacity": 1.0,
        "masterDimmer": 1.0
      },
      "tempoMap": [{
        "startTick": "0",
        "microsecondsPerQuarter": 500000,
        "timeSignatureNumerator": 4,
        "timeSignatureDenominator": 4
      }],
      "assets": [],
      "eventGroups": []
    }
    "##;

    #[test]
    fn validates_and_round_trips_minimal_project() {
        let project = parse_and_validate(MINIMAL_PROJECT).expect("valid project");
        let serialized = serialize(&project).expect("serializable project");

        assert!(serialized.contains(r#""startTick": "0""#));
        assert_eq!(project.meta.title, "Phase Zero");
    }
}

