use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::Channel;
use tokio::sync::watch;
use tokio::time::{MissedTickBehavior, interval, sleep};
use tracing::warn;
use uuid::Uuid;
use zhow_protocol::v1::envelope::Payload;
use zhow_protocol::v1::{EngineSnapshot, Heartbeat, Hello};
use zhow_protocol::{PROTOCOL_VERSION, envelope, read_envelope, write_envelope};

#[derive(Debug)]
pub struct EngineBridge {
    pipe_name: String,
    authentication_token: String,
    updates: watch::Sender<EngineEvent>,
}

impl EngineBridge {
    pub fn new() -> Self {
        let (updates, _) = watch::channel(EngineEvent::Connection {
            status: ConnectionStatus::Connecting,
            message: "Starting native playback engine".into(),
        });

        Self {
            pipe_name: format!(r"\\.\pipe\zhow-time-engine-{}", std::process::id()),
            authentication_token: Uuid::new_v4().to_string(),
            updates,
        }
    }

    fn publish(&self, event: EngineEvent) {
        self.updates.send_replace(event);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum EngineEvent {
    Connection {
        status: ConnectionStatus,
        message: String,
    },
    Snapshot {
        snapshot: EngineSnapshotDto,
    },
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConnectionStatus {
    Connecting,
    Connected,
    Degraded,
    Disconnected,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineSnapshotDto {
    engine_session_id: String,
    engine_version: String,
    protocol_version: u32,
    revision: String,
    tick: String,
    clock_source: String,
    monotonic_ms: String,
    devices: Vec<DeviceStatusDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceStatusDto {
    id: String,
    kind: String,
    name: String,
    online: bool,
    detail: String,
}

#[tauri::command]
pub fn subscribe_engine(
    state: tauri::State<'_, Arc<EngineBridge>>,
    on_event: Channel<EngineEvent>,
) -> Result<(), String> {
    let mut updates = state.updates.subscribe();
    on_event
        .send(updates.borrow().clone())
        .map_err(|error| error.to_string())?;

    tauri::async_runtime::spawn(async move {
        while updates.changed().await.is_ok() {
            if on_event.send(updates.borrow_and_update().clone()).is_err() {
                break;
            }
        }
    });

    Ok(())
}

pub async fn run_manager(bridge: Arc<EngineBridge>) {
    bridge.publish(EngineEvent::Connection {
        status: ConnectionStatus::Connecting,
        message: "Launching isolated native playback engine".into(),
    });

    if let Err(error) = launch_engine(&bridge) {
        bridge.publish(EngineEvent::Connection {
            status: ConnectionStatus::Degraded,
            message: format!("Native engine could not start: {error}"),
        });
        return;
    }

    loop {
        match connect_and_stream(&bridge).await {
            Ok(()) => {
                bridge.publish(EngineEvent::Connection {
                    status: ConnectionStatus::Disconnected,
                    message: "Native engine closed the connection".into(),
                });
            }
            Err(error) => {
                bridge.publish(EngineEvent::Connection {
                    status: ConnectionStatus::Degraded,
                    message: format!("Reconnecting to native engine: {error}"),
                });
                warn!(%error, "engine bridge connection failed");
            }
        }
        sleep(Duration::from_millis(500)).await;
    }
}

#[cfg(target_os = "windows")]
async fn connect_and_stream(
    bridge: &EngineBridge,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    use tokio::net::windows::named_pipe::ClientOptions;

    let mut final_error = None;
    let mut pipe = None;
    for _ in 0..100 {
        match ClientOptions::new().open(&bridge.pipe_name) {
            Ok(connected_pipe) => {
                pipe = Some(connected_pipe);
                break;
            }
            Err(error) if error.raw_os_error() == Some(231) => {
                sleep(Duration::from_millis(50)).await;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                sleep(Duration::from_millis(50)).await;
            }
            Err(error) => {
                final_error = Some(error);
                break;
            }
        }
    }
    let pipe = pipe.ok_or_else(|| {
        final_error.unwrap_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "native engine pipe did not become ready within five seconds",
            )
        })
    })?;

    let (mut reader, mut writer) = tokio::io::split(pipe);
    let hello = envelope(Payload::Hello(Hello {
        authentication_token: bridge.authentication_token.clone(),
        client_name: "zhow-time-tauri-shell".into(),
        minimum_protocol_version: PROTOCOL_VERSION,
        maximum_protocol_version: PROTOCOL_VERSION,
    }));
    write_envelope(&mut writer, &hello).await?;

    let mut heartbeat_timer = interval(Duration::from_secs(1));
    heartbeat_timer.set_missed_tick_behavior(MissedTickBehavior::Skip);

    loop {
        tokio::select! {
            incoming = read_envelope(&mut reader) => {
                let incoming = incoming?;
                match incoming.payload {
                    Some(Payload::Welcome(_)) => {
                        bridge.publish(EngineEvent::Connection {
                            status: ConnectionStatus::Connected,
                            message: "Native playback engine connected".into(),
                        });
                    }
                    Some(Payload::Snapshot(snapshot)) => {
                        bridge.publish(EngineEvent::Snapshot {
                            snapshot: snapshot.into(),
                        });
                    }
                    Some(Payload::Error(error)) => {
                        return Err(format!("engine rejected request: {}: {}", error.code, error.message).into());
                    }
                    _ => {}
                }
            }
            _ = heartbeat_timer.tick() => {
                let heartbeat = envelope(Payload::Heartbeat(Heartbeat {
                    client_monotonic_ms: 0,
                }));
                write_envelope(&mut writer, &heartbeat).await?;
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
async fn connect_and_stream(
    _bridge: &EngineBridge,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    Err("Phase 0 native engine currently supports Windows only".into())
}

fn launch_engine(bridge: &EngineBridge) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let engine_path = sibling_engine_path()?;
    if !engine_path.is_file() {
        return Err(format!(
            "{} does not exist; run `cargo build -p zhow-engine` first",
            engine_path.display()
        )
        .into());
    }

    let mut command = Command::new(engine_path);
    command
        .arg("--pipe")
        .arg(&bridge.pipe_name)
        .env("ZHOW_ENGINE_TOKEN", &bridge.authentication_token);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }

    command.spawn()?;
    Ok(())
}

fn sibling_engine_path() -> Result<PathBuf, Box<dyn std::error::Error + Send + Sync>> {
    let current_executable = std::env::current_exe()?;
    let directory = current_executable
        .parent()
        .ok_or("application executable has no parent directory")?;

    #[cfg(target_os = "windows")]
    let name = "zhow-engine.exe";
    #[cfg(not(target_os = "windows"))]
    let name = "zhow-engine";

    Ok(directory.join(name))
}

impl From<EngineSnapshot> for EngineSnapshotDto {
    fn from(snapshot: EngineSnapshot) -> Self {
        Self {
            engine_session_id: snapshot.engine_session_id,
            engine_version: snapshot.engine_version,
            protocol_version: PROTOCOL_VERSION,
            revision: snapshot.revision.to_string(),
            tick: snapshot.tick.to_string(),
            clock_source: snapshot.clock_source,
            monotonic_ms: snapshot.monotonic_ms.to_string(),
            devices: snapshot
                .devices
                .into_iter()
                .map(|device| DeviceStatusDto {
                    id: device.id,
                    kind: device.kind,
                    name: device.name,
                    online: device.online,
                    detail: device.detail,
                })
                .collect(),
        }
    }
}
