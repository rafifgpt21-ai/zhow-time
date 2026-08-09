use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use atomicwrites::{AllowOverwrite, AtomicFile};
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use uuid::Uuid;
use zhow_domain::{
    CURRENT_SCHEMA_VERSION, Canvas, EventGroup, ProjectMeta, ProjectSettings, ZhowProject,
};
use zhow_project::{AssetResolution, load, parse_and_validate, scan_assets};
use zhow_timebase::{FrameRate, PROJECT_TICKS_PER_SECOND};

pub struct ProjectState {
    recents_path: PathBuf,
    write_lock: Mutex<()>,
}

impl ProjectState {
    pub fn new(app: &AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let config_directory = app.path().app_config_dir()?;
        fs::create_dir_all(&config_directory)?;
        Ok(Self {
            recents_path: config_directory.join("recent-projects.json"),
            write_lock: Mutex::new(()),
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenProjectDto {
    path: String,
    project: ZhowProject,
    dirty: bool,
    recovered: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentProjectDto {
    path: String,
    title: String,
    last_opened_at: String,
    last_modified_at: String,
    pinned: bool,
    schema_version: u32,
    asset_count: usize,
    missing_asset_count: usize,
    available: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryCandidateDto {
    path: String,
    title: String,
    autosaved_at: String,
    project_modified_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewProjectInput {
    title: String,
    description: Option<String>,
    frame_rate: FrameRate,
    sample_rate: u32,
    canvas_width: u32,
    canvas_height: u32,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecentStore {
    projects: Vec<RecentProjectDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaImportInfo {
    canonical_path: String,
    display_name: String,
    kind: String,
    byte_length: String,
    duration_tick: Option<String>,
    detail: String,
}

#[tauri::command]
pub fn inspect_media_asset(path: String) -> Result<MediaImportInfo, String> {
    let canonical = PathBuf::from(path)
        .canonicalize()
        .map_err(|error| format!("Media file could not be opened: {error}"))?;
    if !canonical.is_file() {
        return Err("Selected media path is not a file".into());
    }
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let kind = media_kind(&extension)
        .ok_or_else(|| format!("Unsupported audio/video file extension: {extension}"))?;
    let metadata = fs::metadata(&canonical)
        .map_err(|error| format!("Media metadata could not be read: {error}"))?;
    let display_name = canonical
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("Imported media")
        .to_owned();
    let (duration_seconds, detail) = if kind == "audio" {
        let probe = zhow_audio::probe_audio(&canonical).map_err(|error| error.to_string())?;
        (
            probe.duration_seconds,
            format!(
                "{} Hz · {} channel(s) · {}",
                probe.sample_rate, probe.channels, probe.codec
            ),
        )
    } else {
        match zhow_video::probe_video(&canonical) {
            Ok(probe) => (
                probe.duration_seconds,
                format!(
                    "{}×{} · {:.3} fps · {}",
                    probe.width, probe.height, probe.frames_per_second, probe.pixel_format
                ),
            ),
            Err(error) => (
                None,
                format!("Imported; native video probe pending: {error}"),
            ),
        }
    };
    let duration_tick = duration_seconds.map(|seconds| {
        (seconds.max(0.0) * PROJECT_TICKS_PER_SECOND as f64)
            .round()
            .min(i64::MAX as f64)
            .to_string()
    });
    Ok(MediaImportInfo {
        canonical_path: canonical.to_string_lossy().into_owned(),
        display_name,
        kind: kind.into(),
        byte_length: metadata.len().to_string(),
        duration_tick,
        detail,
    })
}

#[tauri::command(async)]
pub async fn analyze_audio_waveform(
    path: String,
    point_count: usize,
) -> Result<zhow_audio::WaveformAnalysis, String> {
    tauri::async_runtime::spawn_blocking(move || zhow_audio::analyze_waveform(path, point_count))
        .await
        .map_err(|error| format!("Waveform analysis task failed: {error}"))?
        .map_err(|error| error.to_string())
}

fn media_kind(extension: &str) -> Option<&'static str> {
    if matches!(
        extension,
        "wav" | "wave" | "flac" | "mp3" | "aac" | "m4a" | "ogg" | "oga" | "opus" | "aiff" | "aif"
    ) {
        Some("audio")
    } else if matches!(
        extension,
        "mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v" | "mpeg" | "mpg" | "wmv"
    ) {
        Some("video")
    } else {
        None
    }
}

#[tauri::command(async)]
pub fn list_recent_projects(
    state: tauri::State<'_, ProjectState>,
) -> Result<Vec<RecentProjectDto>, String> {
    let mut store = read_recent_store(&state)?;
    for recent in &mut store.projects {
        recent.available = Path::new(&recent.path).is_file();
    }
    sort_recents(&mut store.projects);
    Ok(store.projects)
}

#[tauri::command(async)]
pub fn create_project(
    state: tauri::State<'_, ProjectState>,
    path: String,
    input: NewProjectInput,
) -> Result<OpenProjectDto, String> {
    let frame_rate = FrameRate::new(
        input.frame_rate.numerator,
        input.frame_rate.denominator,
        input.frame_rate.drop_frame,
    )
    .map_err(|error| error.to_string())?;
    let sample_rate = input.sample_rate;
    if !matches!(sample_rate, 44_100 | 48_000 | 96_000) {
        return Err("unsupported sample rate".into());
    }
    if input.title.trim().is_empty() {
        return Err("project title must not be empty".into());
    }
    if input.canvas_width == 0
        || input.canvas_height == 0
        || input.canvas_width > 16_384
        || input.canvas_height > 16_384
    {
        return Err("canvas dimensions must be between 1 and 16384".into());
    }
    let timestamp = now();
    let project = ZhowProject {
        schema_version: CURRENT_SCHEMA_VERSION,
        project_id: Uuid::now_v7(),
        meta: ProjectMeta {
            title: input.title.trim().into(),
            description: input
                .description
                .filter(|description| !description.trim().is_empty()),
            created_at: timestamp.clone(),
            modified_at: timestamp,
            app_version: env!("CARGO_PKG_VERSION").into(),
            frame_rate,
            sample_rate,
            canvas: Canvas {
                width: input.canvas_width,
                height: input.canvas_height,
            },
        },
        settings: ProjectSettings {
            master_volume: 1.0,
            master_opacity: 1.0,
            master_dimmer: 1.0,
        },
        assets: Vec::new(),
        asset_bins: Vec::new(),
        event_groups: Vec::<EventGroup>::new(),
    };
    project.validate().map_err(|error| error.to_string())?;
    zhow_project::save_atomic(&path, &project).map_err(|error| error.to_string())?;
    touch_recent(&state, &path, &project)?;
    Ok(open_dto(path, project, false, false))
}

#[tauri::command(async)]
pub fn import_project_source(
    state: tauri::State<'_, ProjectState>,
    path: String,
    source: String,
) -> Result<OpenProjectDto, String> {
    let project = parse_and_validate(&source).map_err(|error| error.to_string())?;
    zhow_project::save_atomic(&path, &project).map_err(|error| error.to_string())?;
    touch_recent(&state, &path, &project)?;
    Ok(open_dto(path, project, false, false))
}

#[tauri::command(async)]
pub fn open_project(
    state: tauri::State<'_, ProjectState>,
    path: String,
) -> Result<OpenProjectDto, String> {
    let project = load(&path).map_err(|error| error.to_string())?;
    touch_recent(&state, &path, &project)?;
    Ok(open_dto(path, project, false, false))
}

#[tauri::command(async)]
pub fn save_project(
    state: tauri::State<'_, ProjectState>,
    mut open_project: OpenProjectDto,
) -> Result<OpenProjectDto, String> {
    open_project.project.meta.modified_at = now();
    zhow_project::save_atomic(&open_project.path, &open_project.project)
        .map_err(|error| error.to_string())?;
    zhow_project::discard_recovery(&open_project.path).map_err(|error| error.to_string())?;
    touch_recent(&state, &open_project.path, &open_project.project)?;
    open_project.dirty = false;
    open_project.recovered = false;
    Ok(open_project)
}

#[tauri::command(async)]
pub fn autosave_project(open_project: OpenProjectDto) -> Result<(), String> {
    zhow_project::save_autosave(&open_project.path, &open_project.project)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn list_project_recoveries(
    state: tauri::State<'_, ProjectState>,
) -> Result<Vec<RecoveryCandidateDto>, String> {
    let store = read_recent_store(&state)?;
    let paths: Vec<PathBuf> = store
        .projects
        .iter()
        .map(|recent| PathBuf::from(&recent.path))
        .collect();
    let path_references: Vec<&Path> = paths.iter().map(PathBuf::as_path).collect();
    let candidates =
        zhow_project::list_recoveries(path_references).map_err(|error| error.to_string())?;

    candidates
        .into_iter()
        .map(|candidate| {
            let project = load(&candidate.recovery_path).map_err(|error| error.to_string())?;
            Ok(RecoveryCandidateDto {
                path: candidate.project_path.to_string_lossy().into_owned(),
                title: project.meta.title,
                autosaved_at: system_time(candidate.autosaved_at),
                project_modified_at: candidate
                    .project_modified_at
                    .map(system_time)
                    .unwrap_or_default(),
            })
        })
        .collect()
}

#[tauri::command(async)]
pub fn recover_project(path: String) -> Result<OpenProjectDto, String> {
    let project = load(zhow_project::autosave_path(&path)).map_err(|error| error.to_string())?;
    Ok(open_dto(path, project, true, true))
}

#[tauri::command(async)]
pub fn discard_project_recovery(path: String) -> Result<(), String> {
    zhow_project::discard_recovery(path).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn toggle_recent_project_pinned(
    state: tauri::State<'_, ProjectState>,
    path: String,
) -> Result<(), String> {
    update_recent_store(&state, |store| {
        if let Some(recent) = store.projects.iter_mut().find(|recent| recent.path == path) {
            recent.pinned = !recent.pinned;
        }
    })
}

#[tauri::command(async)]
pub fn remove_recent_project(
    state: tauri::State<'_, ProjectState>,
    path: String,
) -> Result<(), String> {
    update_recent_store(&state, |store| {
        store.projects.retain(|recent| recent.path != path);
    })
}

#[tauri::command(async)]
pub fn export_project_package(project_path: String, output_path: String) -> Result<(), String> {
    zhow_project::export_package(project_path, output_path).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn import_project_package(
    state: tauri::State<'_, ProjectState>,
    package_path: String,
    destination_root: String,
) -> Result<OpenProjectDto, String> {
    let package_path_ref = Path::new(&package_path);
    let folder_name = package_path_ref
        .file_stem()
        .and_then(|name| name.to_str())
        .map(sanitize_folder_name)
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Imported Show".into());
    let destination = Path::new(&destination_root).join(folder_name);
    let imported = zhow_project::import_package(package_path, destination)
        .map_err(|error| error.to_string())?;
    let path = imported.project_path.to_string_lossy().into_owned();
    touch_recent(&state, &path, &imported.project)?;
    Ok(open_dto(path, imported.project, false, false))
}

fn touch_recent(state: &ProjectState, path: &str, project: &ZhowProject) -> Result<(), String> {
    let statuses = scan_assets(project, path).map_err(|error| error.to_string())?;
    let missing_asset_count = statuses
        .iter()
        .filter(|status| status.resolution == AssetResolution::Missing)
        .count();
    let now = now();
    update_recent_store(state, |store| {
        let pinned = store
            .projects
            .iter()
            .find(|recent| recent.path == path)
            .is_some_and(|recent| recent.pinned);
        store.projects.retain(|recent| recent.path != path);
        store.projects.push(RecentProjectDto {
            path: path.into(),
            title: project.meta.title.clone(),
            last_opened_at: now,
            last_modified_at: project.meta.modified_at.clone(),
            pinned,
            schema_version: project.schema_version,
            asset_count: project.assets.len(),
            missing_asset_count,
            available: true,
        });
        sort_recents(&mut store.projects);
        store.projects.truncate(50);
    })
}

fn open_dto(path: String, project: ZhowProject, dirty: bool, recovered: bool) -> OpenProjectDto {
    OpenProjectDto {
        path,
        project,
        dirty,
        recovered,
    }
}

fn read_recent_store(state: &ProjectState) -> Result<RecentStore, String> {
    let _guard = state
        .write_lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    match fs::read_to_string(&state.recents_path) {
        Ok(source) => serde_json::from_str(&source).map_err(|error| error.to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(RecentStore::default()),
        Err(error) => Err(error.to_string()),
    }
}

fn update_recent_store(
    state: &ProjectState,
    update: impl FnOnce(&mut RecentStore),
) -> Result<(), String> {
    let _guard = state
        .write_lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut store = match fs::read_to_string(&state.recents_path) {
        Ok(source) => serde_json::from_str(&source).map_err(|error| error.to_string())?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => RecentStore::default(),
        Err(error) => return Err(error.to_string()),
    };
    update(&mut store);
    let source = serde_json::to_vec_pretty(&store).map_err(|error| error.to_string())?;
    AtomicFile::new(&state.recents_path, AllowOverwrite)
        .write(|file| -> Result<(), std::io::Error> {
            file.write_all(&source)?;
            file.sync_all()
        })
        .map_err(|error| error.to_string())
}

fn sort_recents(recents: &mut [RecentProjectDto]) {
    recents.sort_by(|left, right| {
        right
            .pinned
            .cmp(&left.pinned)
            .then_with(|| right.last_opened_at.cmp(&left.last_opened_at))
    });
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn system_time(value: std::time::SystemTime) -> String {
    chrono::DateTime::<Utc>::from(value).to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn sanitize_folder_name(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_control() || r#"<>:"/\|?*"#.contains(character) {
                '_'
            } else {
                character
            }
        })
        .collect::<String>()
        .trim_end_matches(['.', ' '])
        .chars()
        .take(160)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::media_kind;

    #[test]
    fn import_filter_accepts_supported_audio_and_video_only() {
        assert_eq!(media_kind("wav"), Some("audio"));
        assert_eq!(media_kind("mov"), Some("video"));
        assert_eq!(media_kind("exe"), None);
    }
}
