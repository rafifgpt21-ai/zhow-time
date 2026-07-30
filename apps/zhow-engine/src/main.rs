#[cfg(target_os = "windows")]
mod audio_engine;
#[cfg(target_os = "windows")]
mod video_engine;
#[cfg(target_os = "windows")]
mod windows_engine;

#[cfg(target_os = "windows")]
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    windows_engine::run().await
}

#[cfg(not(target_os = "windows"))]
fn main() {
    eprintln!("Phase 0 native engine currently supports Windows only");
    std::process::exit(2);
}
