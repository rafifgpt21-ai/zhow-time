use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tokio::sync::broadcast;
use tokio::time::{MissedTickBehavior, interval, sleep};
use tracing::warn;
use uuid::Uuid;
use zhow_domain::ZhowProject;
use zhow_protocol::v1::Envelope;
use zhow_protocol::v1::envelope::Payload;
use zhow_protocol::v1::{
    AudioConfigurationResult, AudioControlPanelRequest, AudioControlPanelResult,
    AudioDeviceInventory, AudioDeviceInventoryRequest, AudioProfile, AudioStatus, AudioTestTone,
    AudioTestToneResult, ConfigureAudio, EngineSnapshot, Heartbeat, Hello, LoadShowPlan,
    PlaybackAction, PlaybackCommand, PlaybackCommandResult, VideoStatus,
};
use zhow_protocol::{PROTOCOL_VERSION, envelope, read_envelope, write_envelope};

#[derive(Debug)]
pub struct EngineBridge {
    pipe_name: String,
    authentication_token: String,
    updates: broadcast::Sender<EngineEvent>,
    latest_update: Mutex<EngineEvent>,
    outgoing: broadcast::Sender<Envelope>,
    latest_plan: Mutex<Option<Envelope>>,
}

impl EngineBridge {
    pub fn new() -> Self {
        let initial_update = EngineEvent::Connection {
            status: ConnectionStatus::Connecting,
            message: "Starting native playback engine".into(),
        };
        let (updates, _) = broadcast::channel(256);
        let (outgoing, _) = broadcast::channel(128);

        Self {
            pipe_name: format!(r"\\.\pipe\zhow-time-engine-{}", std::process::id()),
            authentication_token: Uuid::new_v4().to_string(),
            updates,
            latest_update: Mutex::new(initial_update),
            outgoing,
            latest_plan: Mutex::new(None),
        }
    }

    fn publish(&self, event: EngineEvent) {
        *self
            .latest_update
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = event.clone();
        let _ = self.updates.send(event);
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
    AudioInventory {
        inventory: AudioDeviceInventoryDto,
    },
    AudioConfigurationResult {
        result: AudioConfigurationResultDto,
    },
    AudioTestToneResult {
        result: AudioTestToneResultDto,
    },
    AudioControlPanelResult {
        result: AudioControlPanelResultDto,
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
    video: Option<VideoStatusDto>,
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
    profile_backend: String,
    profile_device_id: String,
    monitoring: bool,
    track_peaks: Vec<AudioTrackPeakDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTrackPeakDto {
    track_id: String,
    peak: f32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioStreamOptionDto {
    channels: u32,
    sample_format: String,
    minimum_sample_rate: u32,
    maximum_sample_rate: u32,
    minimum_buffer_frames: u32,
    maximum_buffer_frames: u32,
    is_default: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceDescriptorDto {
    id: String,
    backend: String,
    native_id: String,
    name: String,
    is_default: bool,
    default_sample_rate: u32,
    default_channels: u32,
    default_sample_format: String,
    stream_options: Vec<AudioStreamOptionDto>,
    is_available: bool,
    availability_error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioDeviceInventoryDto {
    request_id: String,
    devices: Vec<AudioDeviceDescriptorDto>,
    asio_compiled: bool,
    error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioProfileDto {
    backend: String,
    device_id: String,
    sample_rate: u32,
    channels: u32,
    sample_format: String,
    buffer_frames: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioConfigurationResultDto {
    request_id: String,
    accepted: bool,
    message: String,
    active_profile: Option<AudioProfileDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioTestToneResultDto {
    request_id: String,
    accepted: bool,
    message: String,
    channel: u32,
    playing: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioControlPanelResultDto {
    request_id: String,
    accepted: bool,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoStatusDto {
    backend: String,
    decoder_available: bool,
    output_online: bool,
    output_name: String,
    playing: bool,
    pre_roll_ready: bool,
    queued_frames: String,
    presented_frames: String,
    dropped_frames: String,
    late_frames: String,
    decode_errors: String,
    media_ready: u32,
    media_faults: u32,
    preview_frame_number: String,
    preview_pts_tick: String,
    preview_width: u32,
    preview_height: u32,
    fault: String,
    gpu_upload_errors: String,
    outputs: Vec<VideoOutputStatusDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoOutputStatusDto {
    output_target_id: String,
    output_name: String,
    online: bool,
    presented_frames: String,
    dropped_frames: String,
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
    let latest = state
        .latest_update
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    on_event.send(latest).map_err(|error| error.to_string())?;

    tauri::async_runtime::spawn(async move {
        loop {
            match updates.recv().await {
                Ok(event) => {
                    if on_event.send(event).is_err() {
                        break;
                    }
                }
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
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
        "playEvent" => PlaybackAction::PlayEvent,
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

#[tauri::command]
pub fn request_audio_devices(
    state: tauri::State<'_, Arc<EngineBridge>>,
    request_id: String,
    refresh: bool,
) -> Result<(), String> {
    let message = envelope(Payload::AudioDeviceInventoryRequest(
        AudioDeviceInventoryRequest {
            request_id,
            refresh,
        },
    ));
    state
        .outgoing
        .send(message)
        .map(|_| ())
        .map_err(|_| "native engine is not connected".into())
}

#[tauri::command]
pub fn configure_audio(
    state: tauri::State<'_, Arc<EngineBridge>>,
    request_id: String,
    profile: AudioProfileDto,
) -> Result<(), String> {
    let message = envelope(Payload::ConfigureAudio(ConfigureAudio {
        request_id,
        profile: Some(profile.into()),
    }));
    state
        .outgoing
        .send(message)
        .map(|_| ())
        .map_err(|_| "native engine is not connected".into())
}

#[tauri::command]
pub fn send_audio_test_tone(
    state: tauri::State<'_, Arc<EngineBridge>>,
    request_id: String,
    channel: u32,
    stop: bool,
) -> Result<(), String> {
    let message = envelope(Payload::AudioTestTone(AudioTestTone {
        request_id,
        stop,
        channel,
    }));
    state
        .outgoing
        .send(message)
        .map(|_| ())
        .map_err(|_| "native engine is not connected".into())
}

#[tauri::command]
pub fn open_audio_control_panel(
    state: tauri::State<'_, Arc<EngineBridge>>,
    request_id: String,
    device_id: String,
) -> Result<(), String> {
    let message = envelope(Payload::AudioControlPanelRequest(
        AudioControlPanelRequest {
            request_id,
            device_id,
        },
    ));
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
                    Some(Payload::AudioDeviceInventory(inventory)) => {
                        bridge.publish(EngineEvent::AudioInventory {
                            inventory: inventory.into(),
                        });
                    }
                    Some(Payload::AudioConfigurationResult(result)) => {
                        bridge.publish(EngineEvent::AudioConfigurationResult {
                            result: result.into(),
                        });
                    }
                    Some(Payload::AudioTestToneResult(result)) => {
                        bridge.publish(EngineEvent::AudioTestToneResult {
                            result: result.into(),
                        });
                    }
                    Some(Payload::AudioControlPanelResult(result)) => {
                        bridge.publish(EngineEvent::AudioControlPanelResult {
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
            video: snapshot.video.map(Into::into),
        }
    }
}

impl From<VideoStatus> for VideoStatusDto {
    fn from(status: VideoStatus) -> Self {
        Self {
            backend: status.backend,
            decoder_available: status.decoder_available,
            output_online: status.output_online,
            output_name: status.output_name,
            playing: status.playing,
            pre_roll_ready: status.pre_roll_ready,
            queued_frames: status.queued_frames.to_string(),
            presented_frames: status.presented_frames.to_string(),
            dropped_frames: status.dropped_frames.to_string(),
            late_frames: status.late_frames.to_string(),
            decode_errors: status.decode_errors.to_string(),
            media_ready: status.media_ready,
            media_faults: status.media_faults,
            preview_frame_number: status.preview_frame_number.to_string(),
            preview_pts_tick: status.preview_pts_tick.to_string(),
            preview_width: status.preview_width,
            preview_height: status.preview_height,
            fault: status.fault,
            gpu_upload_errors: status.gpu_upload_errors.to_string(),
            outputs: status
                .outputs
                .into_iter()
                .map(|output| VideoOutputStatusDto {
                    output_target_id: output.output_target_id,
                    output_name: output.output_name,
                    online: output.online,
                    presented_frames: output.presented_frames.to_string(),
                    dropped_frames: output.dropped_frames.to_string(),
                })
                .collect(),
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
            profile_backend: status.profile_backend,
            profile_device_id: status.profile_device_id,
            monitoring: status.monitoring,
            track_peaks: status
                .track_peaks
                .into_iter()
                .map(|value| AudioTrackPeakDto {
                    track_id: value.track_id,
                    peak: value.peak,
                })
                .collect(),
        }
    }
}

impl From<AudioDeviceInventory> for AudioDeviceInventoryDto {
    fn from(inventory: AudioDeviceInventory) -> Self {
        Self {
            request_id: inventory.request_id,
            devices: inventory
                .devices
                .into_iter()
                .map(|device| AudioDeviceDescriptorDto {
                    id: device.id,
                    backend: device.backend,
                    native_id: device.native_id,
                    name: device.name,
                    is_default: device.is_default,
                    default_sample_rate: device.default_sample_rate,
                    default_channels: device.default_channels,
                    default_sample_format: device.default_sample_format,
                    is_available: device.is_available,
                    availability_error: device.availability_error,
                    stream_options: device
                        .stream_options
                        .into_iter()
                        .map(|option| AudioStreamOptionDto {
                            channels: option.channels,
                            sample_format: option.sample_format,
                            minimum_sample_rate: option.minimum_sample_rate,
                            maximum_sample_rate: option.maximum_sample_rate,
                            minimum_buffer_frames: option.minimum_buffer_frames,
                            maximum_buffer_frames: option.maximum_buffer_frames,
                            is_default: option.is_default,
                        })
                        .collect(),
                })
                .collect(),
            asio_compiled: inventory.asio_compiled,
            error: inventory.error,
        }
    }
}

impl From<AudioProfileDto> for AudioProfile {
    fn from(profile: AudioProfileDto) -> Self {
        Self {
            backend: profile.backend,
            device_id: profile.device_id,
            sample_rate: profile.sample_rate,
            channels: profile.channels,
            sample_format: profile.sample_format,
            buffer_frames: profile.buffer_frames,
        }
    }
}

impl From<AudioProfile> for AudioProfileDto {
    fn from(profile: AudioProfile) -> Self {
        Self {
            backend: profile.backend,
            device_id: profile.device_id,
            sample_rate: profile.sample_rate,
            channels: profile.channels,
            sample_format: profile.sample_format,
            buffer_frames: profile.buffer_frames,
        }
    }
}

impl From<AudioConfigurationResult> for AudioConfigurationResultDto {
    fn from(result: AudioConfigurationResult) -> Self {
        Self {
            request_id: result.request_id,
            accepted: result.accepted,
            message: result.message,
            active_profile: result.active_profile.map(Into::into),
        }
    }
}

impl From<AudioTestToneResult> for AudioTestToneResultDto {
    fn from(result: AudioTestToneResult) -> Self {
        Self {
            request_id: result.request_id,
            accepted: result.accepted,
            message: result.message,
            channel: result.channel,
            playing: result.playing,
        }
    }
}

impl From<AudioControlPanelResult> for AudioControlPanelResultDto {
    fn from(result: AudioControlPanelResult) -> Self {
        Self {
            request_id: result.request_id,
            accepted: result.accepted,
            message: result.message,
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
