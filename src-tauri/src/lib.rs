mod audio_settings;
mod engine_bridge;
mod project_commands;

use std::sync::Arc;

use engine_bridge::EngineBridge;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let bridge = Arc::new(EngineBridge::new());
            app.manage(bridge.clone());
            app.manage(project_commands::ProjectState::new(app.handle())?);
            app.manage(audio_settings::AudioSettingsState::new(app.handle())?);
            tauri::async_runtime::spawn(engine_bridge::run_manager(bridge));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            engine_bridge::subscribe_engine,
            engine_bridge::load_playback_plan,
            engine_bridge::send_playback_command,
            engine_bridge::request_audio_devices,
            engine_bridge::configure_audio,
            engine_bridge::send_audio_test_tone,
            engine_bridge::open_audio_control_panel,
            audio_settings::load_audio_settings,
            audio_settings::save_audio_settings,
            project_commands::list_recent_projects,
            project_commands::create_project,
            project_commands::import_project_source,
            project_commands::open_project,
            project_commands::save_project,
            project_commands::autosave_project,
            project_commands::list_project_recoveries,
            project_commands::recover_project,
            project_commands::discard_project_recovery,
            project_commands::toggle_recent_project_pinned,
            project_commands::remove_recent_project,
            project_commands::export_project_package,
            project_commands::import_project_package,
            project_commands::inspect_media_asset,
            project_commands::analyze_audio_waveform,
        ])
        .run(tauri::generate_context!())
        .expect("ZhowTime application failed");
}
