use ffmpeg_sidecar::command::ffmpeg_is_installed;
use ffmpeg_sidecar::download::auto_download;
use ffmpeg_sidecar::paths::sidecar_path;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if ffmpeg_is_installed() {
        println!("FFmpeg is already available.");
        return Ok(());
    }
    println!(
        "Downloading the FFmpeg development sidecar to {}",
        sidecar_path()?.display()
    );
    auto_download()?;
    println!("FFmpeg sidecar is ready.");
    Ok(())
}
