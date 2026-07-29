//! Validated project persistence, recovery, asset discovery, and portable packages.

mod assets;
mod package;
mod persistence;

use std::path::PathBuf;

use thiserror::Error;
use uuid::Uuid;
use zhow_domain::{ValidationError, ZhowProject};

pub use assets::{AssetResolution, AssetStatus, scan_assets, scan_relink_candidates};
pub use package::{PackageImport, export_package, import_package};
pub use persistence::{
    RecoveryCandidate, autosave_path, discard_recovery, list_recoveries, load, save_atomic,
    save_autosave,
};

pub fn parse_and_validate(source: &str) -> Result<ZhowProject, ProjectError> {
    let project: ZhowProject = serde_json::from_str(source)?;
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

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) const MINIMAL_PROJECT: &str =
        include_str!("../../../schemas/golden/v1/valid/minimal.zhow");

    #[test]
    fn validates_and_round_trips_minimal_project() {
        let project = parse_and_validate(MINIMAL_PROJECT).expect("valid project");
        let serialized = serialize(&project).expect("serializable project");

        assert!(serialized.contains(r#""startTick": "0""#));
        assert_eq!(project.meta.title, "Phase One");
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
