use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use atomicwrites::{AllowOverwrite, AtomicFile};
use zhow_domain::ZhowProject;

use crate::{ProjectError, parse_and_validate, serialize};

#[derive(Debug, Clone)]
pub struct RecoveryCandidate {
    pub project_path: PathBuf,
    pub recovery_path: PathBuf,
    pub autosaved_at: SystemTime,
    pub project_modified_at: Option<SystemTime>,
}

pub fn load(path: impl AsRef<Path>) -> Result<ZhowProject, ProjectError> {
    let source = fs::read_to_string(path)?;
    parse_and_validate(&source)
}

pub fn save_atomic(path: impl AsRef<Path>, project: &ZhowProject) -> Result<(), ProjectError> {
    let path = path.as_ref();
    ensure_parent(path)?;
    let source = serialize(project)?;

    if path.exists() {
        let backup = backup_path(path);
        fs::copy(path, backup)?;
    }

    write_atomic(path, source.as_bytes())
}

pub fn save_autosave(
    project_path: impl AsRef<Path>,
    project: &ZhowProject,
) -> Result<PathBuf, ProjectError> {
    let recovery_path = autosave_path(project_path);
    ensure_parent(&recovery_path)?;
    write_atomic(&recovery_path, serialize(project)?.as_bytes())?;
    Ok(recovery_path)
}

pub fn autosave_path(project_path: impl AsRef<Path>) -> PathBuf {
    let project_path = project_path.as_ref();
    let file_name = project_path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("Untitled.zhow");
    project_path.with_file_name(format!("{file_name}.autosave"))
}

pub fn discard_recovery(project_path: impl AsRef<Path>) -> Result<(), ProjectError> {
    let path = autosave_path(project_path);
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

pub fn list_recoveries<'a>(
    project_paths: impl IntoIterator<Item = &'a Path>,
) -> Result<Vec<RecoveryCandidate>, ProjectError> {
    let mut candidates = Vec::new();
    for project_path in project_paths {
        let recovery_path = autosave_path(project_path);
        let recovery_metadata = match fs::metadata(&recovery_path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        let project_modified_at = fs::metadata(project_path)
            .ok()
            .and_then(|metadata| metadata.modified().ok());
        let autosaved_at = recovery_metadata.modified()?;

        if project_modified_at.is_none_or(|modified| autosaved_at > modified) {
            candidates.push(RecoveryCandidate {
                project_path: project_path.to_path_buf(),
                recovery_path,
                autosaved_at,
                project_modified_at,
            });
        }
    }
    candidates.sort_by_key(|candidate| std::cmp::Reverse(candidate.autosaved_at));
    Ok(candidates)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), ProjectError> {
    AtomicFile::new(path, AllowOverwrite)
        .write(|file| -> Result<(), std::io::Error> {
            file.write_all(bytes)?;
            file.sync_all()
        })
        .map_err(|error| ProjectError::AtomicWrite(error.to_string()))
}

fn ensure_parent(path: &Path) -> Result<(), ProjectError> {
    let parent = path
        .parent()
        .ok_or_else(|| ProjectError::InvalidPackage("path has no parent directory".into()))?;
    fs::create_dir_all(parent)?;
    Ok(())
}

fn backup_path(path: &Path) -> PathBuf {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("project.zhow");
    path.with_file_name(format!("{file_name}.backup"))
}

#[cfg(test)]
mod tests {
    use tempfile::tempdir;

    use super::*;
    use crate::tests::MINIMAL_PROJECT;

    #[test]
    fn save_reopen_and_recovery_do_not_corrupt_previous_save() {
        let directory = tempdir().expect("temporary directory");
        let path = directory.path().join("show.zhow");
        let mut project = parse_and_validate(MINIMAL_PROJECT).expect("valid project");

        save_atomic(&path, &project).expect("initial save");
        project.meta.title = "Autosaved title".into();
        save_autosave(&path, &project).expect("autosave");

        assert_eq!(load(&path).expect("saved project").meta.title, "Phase One");
        assert_eq!(
            load(autosave_path(&path))
                .expect("recovery project")
                .meta
                .title,
            "Autosaved title"
        );
    }

    #[test]
    fn interrupted_atomic_write_preserves_the_previous_file() {
        let directory = tempdir().expect("temporary directory");
        let path = directory.path().join("show.zhow");
        fs::write(&path, b"previous complete project").expect("initial file");

        let result =
            AtomicFile::new(&path, AllowOverwrite).write(|file| -> Result<(), std::io::Error> {
                file.write_all(b"incomplete replacement")?;
                Err(std::io::Error::other("simulated save failure"))
            });

        assert!(result.is_err());
        assert_eq!(
            fs::read(&path).expect("previous file remains"),
            b"previous complete project"
        );
    }
}
