mod engine_bridge;

use std::sync::Arc;

use engine_bridge::EngineBridge;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let bridge = Arc::new(EngineBridge::new());
            app.manage(bridge.clone());
            tauri::async_runtime::spawn(engine_bridge::run_manager(bridge));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![engine_bridge::subscribe_engine])
        .run(tauri::generate_context!())
        .expect("ZhowTime application failed");
}

