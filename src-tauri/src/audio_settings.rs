use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use atomicwrites::{AllowOverwrite, AtomicFile};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::engine_bridge::AudioProfileDto;

const AUDIO_SETTINGS_VERSION: u32 = 1;

pub struct AudioSettingsState {
    path: PathBuf,
    write_lock: Mutex<()>,
}

impl AudioSettingsState {
    pub fn new(app: &AppHandle) -> Result<Self, Box<dyn std::error::Error>> {
        let config_directory = app.path().app_config_dir()?;
        fs::create_dir_all(&config_directory)?;
        Ok(Self {
            path: config_directory.join("audio-settings.json"),
            write_lock: Mutex::new(()),
        })
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredAudioSettings {
    version: u32,
    profile: AudioProfileDto,
}

#[tauri::command]
pub fn load_audio_settings(
    state: tauri::State<'_, AudioSettingsState>,
) -> Result<Option<AudioProfileDto>, String> {
    let _guard = state
        .write_lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    match fs::read_to_string(&state.path) {
        Ok(source) => {
            let stored: StoredAudioSettings =
                serde_json::from_str(&source).map_err(|error| error.to_string())?;
            if stored.version != AUDIO_SETTINGS_VERSION {
                return Err(format!(
                    "unsupported audio settings version {}",
                    stored.version
                ));
            }
            Ok(Some(stored.profile))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.to_string()),
    }
}

#[tauri::command]
pub fn save_audio_settings(
    state: tauri::State<'_, AudioSettingsState>,
    profile: AudioProfileDto,
) -> Result<(), String> {
    let _guard = state
        .write_lock
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let source = serde_json::to_vec_pretty(&StoredAudioSettings {
        version: AUDIO_SETTINGS_VERSION,
        profile,
    })
    .map_err(|error| error.to_string())?;
    AtomicFile::new(&state.path, AllowOverwrite)
        .write(|file| -> Result<(), std::io::Error> {
            file.write_all(&source)?;
            file.sync_all()
        })
        .map_err(|error| error.to_string())
}
