use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::sync::{broadcast, watch};
use tokio::time::{MissedTickBehavior, interval, sleep};
use tracing::warn;
use uuid::Uuid;
use zhow_domain::ZhowProject;
use zhow_protocol::v1::Envelope;
use zhow_protocol::v1::envelope::Payload;
use zhow_protocol::v1::{
    AudioStatus, EngineSnapshot, Heartbeat, Hello, LoadShowPlan, PlaybackAction, PlaybackCommand,
    PlaybackCommandResult,
};
use zhow_protocol::{PROTOCOL_VERSION, envelope, read_envelope, write_envelope};

#[derive(Debug)]
pub struct EngineBridge {
    pipe_name: String,
    authentication_token: String,
    updates: watch::Sender<EngineEvent>,
    outgoing: broadcast::Sender<Envelope>,
    latest_plan: Mutex<Option<Envelope>>,
}

impl EngineBridge {
    pub fn new() -> Self {
        let (updates, _) = watch::channel(EngineEvent::Connection {
            status: ConnectionStatus::Connecting,
            message: "Starting native playback engine".into(),
        });
        let (outgoing, _) = broadcast::channel(128);

        Self {
            pipe_name: format!(r"\\.\pipe\zhow-time-engine-{}", std::process::id()),
            authentication_token: Uuid::new_v4().to_string(),
            updates,
            outgoing,
            latest_plan: Mutex::new(None),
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
        snapshot: Box<EngineSnapshotDto>,
    },
    CommandResult {
        result: PlaybackCommandResultDto,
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
    playback_mode: String,
    transport_state: String,
    outputs_armed: bool,
    active_group_id: Option<String>,
    live_event_id: Option<String>,
    staged_event_id: Option<String>,
    event_elapsed_tick: String,
    event_duration_tick: String,
    last_command_sequence: String,
    last_command_id: String,
    audio: Option<AudioStatusDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStatusDto {
    backend: String,
    device_id: String,
    device_name: String,
    sample_rate: u32,
    channels: u32,
    buffer_frames: u32,
    sample_position: String,
    project_tick: String,
    underflows: String,
    stream_errors: String,
    callback_load: f32,
    queue_depth_frames: String,
    online: bool,
    recovering: bool,
    playing: bool,
    peaks: Vec<f32>,
    media_ready: u32,
    media_faults: u32,
    fault: String,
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackCommandResultDto {
    command_id: String,
    sequence: String,
    accepted: bool,
    duplicate: bool,
    message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackCommandDto {
    command_id: String,
    sequence: String,
    action: String,
    event_id: Option<String>,
    mode: Option<String>,
    armed: Option<bool>,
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

#[tauri::command]
pub fn load_playback_plan(
    state: tauri::State<'_, Arc<EngineBridge>>,
    project: ZhowProject,
    project_path: String,
) -> Result<(), String> {
    project.validate().map_err(|error| error.to_string())?;
    let project_json = serde_json::to_string(&project).map_err(|error| error.to_string())?;
    let message = envelope(Payload::LoadShowPlan(LoadShowPlan {
        project_json,
        project_path,
    }));
    *state
        .latest_plan
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(message.clone());
    let _ = state.outgoing.send(message);
    Ok(())
}

#[tauri::command]
pub fn send_playback_command(
    state: tauri::State<'_, Arc<EngineBridge>>,
    command: PlaybackCommandDto,
) -> Result<(), String> {
    let action = match command.action.as_str() {
        "go" => PlaybackAction::Go,
        "pause" => PlaybackAction::Pause,
        "resume" => PlaybackAction::Resume,
        "stop" => PlaybackAction::Stop,
        "previous" => PlaybackAction::Previous,
        "stage" => PlaybackAction::Stage,
        "setMode" => PlaybackAction::SetMode,
        "setArmed" => PlaybackAction::SetArmed,
        _ => return Err(format!("unsupported playback action {}", command.action)),
    };
    let sequence = command
        .sequence
        .parse::<u64>()
        .map_err(|_| "command sequence must be an unsigned integer")?;
    let message = envelope(Payload::PlaybackCommand(PlaybackCommand {
        command_id: command.command_id,
        sequence,
        action: action.into(),
        event_id: command.event_id.unwrap_or_default(),
        mode: command.mode.unwrap_or_default(),
        armed: command.armed.unwrap_or(false),
    }));
    state
        .outgoing
        .send(message)
        .map(|_| ())
        .map_err(|_| "native engine is not connected".into())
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
    let mut outgoing = bridge.outgoing.subscribe();
    let hello = envelope(Payload::Hello(Hello {
        authentication_token: bridge.authentication_token.clone(),
        client_name: "zhow-time-tauri-shell".into(),
        minimum_protocol_version: PROTOCOL_VERSION,
        maximum_protocol_version: PROTOCOL_VERSION,
    }));
    write_envelope(&mut writer, &hello).await?;
    let latest_plan = bridge
        .latest_plan
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    if let Some(plan) = latest_plan {
        write_envelope(&mut writer, &plan).await?;
    }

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
                            snapshot: Box::new((*snapshot).into()),
                        });
                    }
                    Some(Payload::PlaybackCommandResult(result)) => {
                        bridge.publish(EngineEvent::CommandResult {
                            result: result.into(),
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
            outgoing_message = outgoing.recv() => {
                match outgoing_message {
                    Ok(message) => write_envelope(&mut writer, &message).await?,
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        warn!(skipped, "engine command queue lagged");
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        return Err("engine command queue closed".into());
                    }
                }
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
            playback_mode: snapshot.playback_mode,
            transport_state: snapshot.transport_state,
            outputs_armed: snapshot.outputs_armed,
            active_group_id: non_empty(snapshot.active_group_id),
            live_event_id: non_empty(snapshot.live_event_id),
            staged_event_id: non_empty(snapshot.staged_event_id),
            event_elapsed_tick: snapshot.event_elapsed_tick.to_string(),
            event_duration_tick: snapshot.event_duration_tick.to_string(),
            last_command_sequence: snapshot.last_command_sequence.to_string(),
            last_command_id: snapshot.last_command_id,
            audio: snapshot.audio.map(Into::into),
        }
    }
}

impl From<AudioStatus> for AudioStatusDto {
    fn from(status: AudioStatus) -> Self {
        Self {
            backend: status.backend,
            device_id: status.device_id,
            device_name: status.device_name,
            sample_rate: status.sample_rate,
            channels: status.channels,
            buffer_frames: status.buffer_frames,
            sample_position: status.sample_position.to_string(),
            project_tick: status.project_tick.to_string(),
            underflows: status.underflows.to_string(),
            stream_errors: status.stream_errors.to_string(),
            callback_load: status.callback_load,
            queue_depth_frames: status.queue_depth_frames.to_string(),
            online: status.online,
            recovering: status.recovering,
            playing: status.playing,
            peaks: status.peaks,
            media_ready: status.media_ready,
            media_faults: status.media_faults,
            fault: status.fault,
        }
    }
}

impl From<PlaybackCommandResult> for PlaybackCommandResultDto {
    fn from(result: PlaybackCommandResult) -> Self {
        Self {
            command_id: result.command_id,
            sequence: result.sequence.to_string(),
            accepted: result.accepted,
            duplicate: result.duplicate,
            message: result.message,
        }
    }
}

fn non_empty(value: String) -> Option<String> {
    (!value.is_empty()).then_some(value)
}
