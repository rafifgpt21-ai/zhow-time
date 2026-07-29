use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};

use uuid::Uuid;
use walkdir::WalkDir;
use zhow_domain::{Asset, ZhowProject};

use crate::ProjectError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssetStatus {
    pub asset_id: Uuid,
    pub resolution: AssetResolution,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AssetResolution {
    Ready(PathBuf),
    Missing,
}

pub fn scan_assets(
    project: &ZhowProject,
    project_path: impl AsRef<Path>,
) -> Result<Vec<AssetStatus>, ProjectError> {
    let project_directory = project_path
        .as_ref()
        .parent()
        .ok_or_else(|| ProjectError::InvalidPackage("project path has no parent".into()))?;

    project
        .assets
        .iter()
        .map(|asset| {
            Ok(AssetStatus {
                asset_id: asset.id,
                resolution: resolve_asset(asset, project_directory)
                    .map(AssetResolution::Ready)
                    .unwrap_or(AssetResolution::Missing),
            })
        })
        .collect()
}

pub fn scan_relink_candidates(
    project: &ZhowProject,
    search_root: impl AsRef<Path>,
    max_entries: usize,
) -> Result<HashMap<Uuid, Vec<PathBuf>>, ProjectError> {
    let missing_by_name: HashMap<String, Vec<&Asset>> = project
        .assets
        .iter()
        .filter_map(|asset| {
            let name = asset
                .relative_path
                .as_deref()
                .or(asset.absolute_path_hint.as_deref())
                .and_then(|path| Path::new(path).file_name())
                .and_then(|name| name.to_str())?
                .to_lowercase();
            Some((name, asset))
        })
        .fold(HashMap::new(), |mut map, (name, asset)| {
            map.entry(name).or_default().push(asset);
            map
        });

    let mut candidates: HashMap<Uuid, Vec<PathBuf>> = HashMap::new();
    for entry in WalkDir::new(search_root)
        .follow_links(false)
        .into_iter()
        .filter_map(Result::ok)
        .filter(|entry| entry.file_type().is_file())
        .take(max_entries)
    {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        let Some(assets) = missing_by_name.get(&name) else {
            continue;
        };
        let byte_length = fs::metadata(entry.path())?.len().to_string();
        for asset in assets {
            if asset.byte_length == byte_length {
                candidates
                    .entry(asset.id)
                    .or_default()
                    .push(entry.path().to_path_buf());
            }
        }
    }
    Ok(candidates)
}

pub(crate) fn resolve_asset(asset: &Asset, project_directory: &Path) -> Option<PathBuf> {
    if let Some(relative) = &asset.relative_path {
        let relative_path = Path::new(relative);
        let path_is_safe = !relative_path.is_absolute()
            && relative_path
                .components()
                .all(|component| matches!(component, Component::Normal(_)));
        let project_root = fs::canonicalize(project_directory).ok();
        let candidate = fs::canonicalize(project_directory.join(relative_path)).ok();
        if path_is_safe
            && candidate
                .as_ref()
                .zip(project_root.as_ref())
                .is_some_and(|(candidate, root)| candidate.starts_with(root) && candidate.is_file())
        {
            return candidate;
        }
    }
    if let Some(absolute) = &asset.absolute_path_hint {
        let candidate = PathBuf::from(absolute);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}
