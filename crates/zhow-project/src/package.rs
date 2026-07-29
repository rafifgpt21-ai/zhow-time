use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use atomicwrites::{AllowOverwrite, AtomicFile};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zhow_domain::{Asset, ZhowProject};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::assets::resolve_asset;
use crate::{ProjectError, load, serialize};

const PACKAGE_FORMAT_VERSION: u32 = 1;
const MAX_PACKAGE_ENTRIES: usize = 10_000;
const MAX_COMPRESSED_BYTES: u64 = 512 * 1024 * 1024 * 1024;
const MAX_EXPANDED_BYTES: u64 = 100 * 1024 * 1024 * 1024;

#[derive(Debug)]
pub struct PackageImport {
    pub project_path: PathBuf,
    pub project: ZhowProject,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackageManifest {
    format_version: u32,
    project_id: Uuid,
    files: Vec<PackageFile>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PackageFile {
    path: String,
    byte_length: String,
    sha256: String,
}

pub fn export_package(
    project_path: impl AsRef<Path>,
    output_path: impl AsRef<Path>,
) -> Result<(), ProjectError> {
    let project_path = project_path.as_ref();
    let output_path = output_path.as_ref();
    if let Some(parent) = output_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let project = load(project_path)?;
    let project_directory = project_path
        .parent()
        .ok_or_else(|| ProjectError::InvalidPackage("project path has no parent".into()))?;
    let manifest_bytes = serialize(&project)?.into_bytes();

    let mut package_files = vec![PackageFile {
        path: "manifest.zhow".into(),
        byte_length: manifest_bytes.len().to_string(),
        sha256: checksum_bytes(&manifest_bytes),
    }];
    let mut resolved_assets = Vec::new();

    for asset in &project.assets {
        let source =
            resolve_asset(asset, project_directory).ok_or_else(|| ProjectError::MissingAsset {
                asset_id: asset.id,
                path: PathBuf::from(
                    asset
                        .relative_path
                        .as_deref()
                        .or(asset.absolute_path_hint.as_deref())
                        .unwrap_or(&asset.display_name),
                ),
            })?;
        let archive_path = asset_archive_path(asset);
        let metadata = fs::metadata(&source)?;
        package_files.push(PackageFile {
            path: archive_path.clone(),
            byte_length: metadata.len().to_string(),
            sha256: checksum_file(&source)?,
        });
        resolved_assets.push((source, archive_path, metadata.len()));
    }

    let package_manifest = PackageManifest {
        format_version: PACKAGE_FORMAT_VERSION,
        project_id: project.project_id,
        files: package_files,
    };
    let package_manifest_bytes = serde_json::to_vec_pretty(&package_manifest)?;
    let checksums = package_manifest
        .files
        .iter()
        .map(|file| format!("{}  {}", file.sha256, file.path))
        .collect::<Vec<_>>()
        .join("\n")
        + "\n";

    AtomicFile::new(output_path, AllowOverwrite)
        .write(|file| -> Result<(), ProjectError> {
            let mut writer = ZipWriter::new(file);
            let options = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated)
                .unix_permissions(0o644);
            writer.start_file("manifest.zhow", options)?;
            writer.write_all(&manifest_bytes)?;
            writer.start_file("package-manifest.json", options)?;
            writer.write_all(&package_manifest_bytes)?;
            writer.start_file("checksums.sha256", options)?;
            writer.write_all(checksums.as_bytes())?;

            for (source, archive_path, byte_length) in &resolved_assets {
                writer.start_file(
                    archive_path,
                    options.large_file(*byte_length > u64::from(u32::MAX)),
                )?;
                let mut input = File::open(source)?;
                std::io::copy(&mut input, &mut writer)?;
            }

            let output = writer.finish()?;
            output.sync_all()?;
            Ok(())
        })
        .map_err(|error| ProjectError::AtomicWrite(error.to_string()))
}

pub fn import_package(
    package_path: impl AsRef<Path>,
    destination: impl AsRef<Path>,
) -> Result<PackageImport, ProjectError> {
    let destination = destination.as_ref();
    if destination.exists() {
        return Err(ProjectError::InvalidPackage(
            "package destination already exists".into(),
        ));
    }

    let temporary = destination.with_extension(format!("import-{}", Uuid::new_v4()));
    fs::create_dir_all(&temporary)?;

    let result = import_into_temporary(package_path.as_ref(), &temporary).and_then(|project| {
        fs::rename(&temporary, destination)?;
        let project_path = destination.join("manifest.zhow");
        Ok(PackageImport {
            project_path,
            project,
        })
    });

    if result.is_err() {
        let _ = fs::remove_dir_all(&temporary);
    }
    result
}

fn import_into_temporary(
    package_path: &Path,
    temporary: &Path,
) -> Result<ZhowProject, ProjectError> {
    if fs::metadata(package_path)?.len() > MAX_COMPRESSED_BYTES {
        return Err(ProjectError::PackageTooLarge);
    }
    let file = File::open(package_path)?;
    let mut archive = ZipArchive::new(file)?;
    if archive.len() > MAX_PACKAGE_ENTRIES {
        return Err(ProjectError::TooManyPackageEntries);
    }

    let mut expanded = 0_u64;
    let mut checksums = HashMap::new();
    let mut extracted_paths = HashSet::new();
    let mut project = None;

    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        expanded = expanded
            .checked_add(entry.size())
            .ok_or(ProjectError::PackageTooLarge)?;
        if expanded > MAX_EXPANDED_BYTES {
            return Err(ProjectError::PackageTooLarge);
        }

        let enclosed = entry
            .enclosed_name()
            .ok_or_else(|| ProjectError::InvalidPackage("unsafe archive path".into()))?
            .to_path_buf();
        validate_relative_path(&enclosed)?;
        let normalized_path = enclosed.to_string_lossy().replace('\\', "/");
        if !extracted_paths.insert(normalized_path.clone()) {
            return Err(ProjectError::InvalidPackage(format!(
                "duplicate archive path {normalized_path}"
            )));
        }
        if entry.is_dir() {
            fs::create_dir_all(temporary.join(enclosed))?;
            continue;
        }
        if entry
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err(ProjectError::InvalidPackage(
                "symbolic links are not allowed".into(),
            ));
        }

        let target = temporary.join(&enclosed);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let mut output = File::create(&target)?;
        let mut hasher = Sha256::new();
        copy_and_hash(&mut entry, &mut output, &mut hasher)?;
        output.sync_all()?;
        checksums.insert(normalized_path, format!("{:x}", hasher.finalize()));

        drop(output);
        if enclosed == Path::new("manifest.zhow") {
            project = Some(load(&target)?);
        }
    }

    let mut project =
        project.ok_or_else(|| ProjectError::InvalidPackage("manifest.zhow is missing".into()))?;
    let package_manifest: PackageManifest =
        serde_json::from_reader(File::open(temporary.join("package-manifest.json"))?)?;
    if package_manifest.format_version != PACKAGE_FORMAT_VERSION {
        return Err(ProjectError::InvalidPackage(format!(
            "unsupported package format {}",
            package_manifest.format_version
        )));
    }
    if package_manifest.project_id != project.project_id {
        return Err(ProjectError::InvalidPackage(
            "project and package identifiers do not match".into(),
        ));
    }
    let mut declared_paths = HashSet::new();
    for expected in package_manifest.files {
        if !declared_paths.insert(expected.path.clone()) {
            return Err(ProjectError::InvalidPackage(format!(
                "{} is declared more than once",
                expected.path
            )));
        }
        let expected_path = Path::new(&expected.path);
        validate_relative_path(expected_path)?;
        let actual = checksums
            .get(&expected.path)
            .ok_or_else(|| ProjectError::InvalidPackage(format!("{} is missing", expected.path)))?;
        if actual != &expected.sha256 {
            return Err(ProjectError::InvalidPackage(format!(
                "{} failed checksum verification",
                expected.path
            )));
        }
        let expected_size = expected.byte_length.parse::<u64>().map_err(|_| {
            ProjectError::InvalidPackage(format!("{} has an invalid declared size", expected.path))
        })?;
        let actual_size = fs::metadata(temporary.join(expected_path))?.len();
        if actual_size != expected_size {
            return Err(ProjectError::InvalidPackage(format!(
                "{} has an invalid size",
                expected.path
            )));
        }
    }

    for asset in &mut project.assets {
        let packaged_path = asset_archive_path(asset);
        asset.relative_path = Some(packaged_path);
        asset.absolute_path_hint = None;
    }
    crate::save_atomic(temporary.join("manifest.zhow"), &project)?;

    Ok(project)
}

fn asset_archive_path(asset: &Asset) -> String {
    format!(
        "assets/{}/{}",
        asset.id,
        sanitize_file_name(&asset.display_name)
    )
}

fn sanitize_file_name(name: &str) -> String {
    let sanitized: String = name
        .chars()
        .map(|character| {
            if character.is_control() || r#"<>:"/\|?*"#.contains(character) {
                '_'
            } else {
                character
            }
        })
        .collect();
    let trimmed = sanitized.trim_end_matches(['.', ' ']);
    if trimmed.is_empty() {
        "asset".into()
    } else {
        trimmed.chars().take(160).collect()
    }
}

fn validate_relative_path(path: &Path) -> Result<(), ProjectError> {
    if path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(ProjectError::InvalidPackage(
            "archive path escapes destination".into(),
        ));
    }
    Ok(())
}

fn checksum_file(path: &Path) -> Result<String, ProjectError> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

fn checksum_bytes(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn copy_and_hash<R: Read, W: Write>(
    reader: &mut R,
    writer: &mut W,
    hasher: &mut Sha256,
) -> Result<(), ProjectError> {
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        writer.write_all(&buffer[..read])?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::*;
    use crate::tests::MINIMAL_PROJECT;
    use crate::{parse_and_validate, save_atomic};

    #[test]
    fn package_round_trip_verifies_project() {
        let directory = tempdir().expect("temporary directory");
        let project_path = directory.path().join("show.zhow");
        save_atomic(
            &project_path,
            &parse_and_validate(MINIMAL_PROJECT).expect("valid project"),
        )
        .expect("project save");

        let package = directory.path().join("show.zhowpkg");
        export_package(&project_path, &package).expect("package export");
        let destination = directory.path().join("imported");
        let imported = import_package(&package, &destination).expect("package import");

        assert_eq!(imported.project.meta.title, "Phase One");
        assert!(imported.project_path.is_file());
    }
}
