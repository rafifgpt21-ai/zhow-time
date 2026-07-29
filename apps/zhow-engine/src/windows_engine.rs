use std::env;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::time::{MissedTickBehavior, interval};
use tracing::{info, warn};
use uuid::Uuid;
use zhow_protocol::v1::envelope::Payload;
use zhow_protocol::v1::{
    DeviceStatus, EngineSnapshot, Heartbeat, Hello, PlaybackAction,
    PlaybackCommand as WirePlaybackCommand, PlaybackCommandResult,
    ProtocolError as WireProtocolError, Welcome,
};
use zhow_protocol::{PROTOCOL_VERSION, envelope, read_envelope, write_envelope};
use zhow_scheduler::{PlaybackCommand, PlaybackCommandKind, PlaybackMachine, PlaybackMode};
use zhow_test_support::{DeviceKind, SimulatedDevice, phase_zero_devices};
use zhow_timebase::{PROJECT_TICKS_PER_SECOND, TimelineTick};

use crate::audio_engine::AudioController;

const STEP_INTERVAL: Duration = Duration::from_millis(250);
const STEP_TICKS: i64 = PROJECT_TICKS_PER_SECOND / 4;
const ORPHAN_TIMEOUT: Duration = Duration::from_secs(10);

struct EngineState {
    session_id: String,
    tick: AtomicI64,
    revision: AtomicU64,
    last_heartbeat: Mutex<Instant>,
    started_at: Instant,
    devices: Vec<SimulatedDevice>,
    playback: Mutex<PlaybackMachine>,
    audio: Mutex<AudioController>,
}

impl EngineState {
    fn new() -> Self {
        Self {
            session_id: Uuid::new_v4().to_string(),
            tick: AtomicI64::new(0),
            revision: AtomicU64::new(1),
            last_heartbeat: Mutex::new(Instant::now()),
            started_at: Instant::now(),
            devices: phase_zero_devices(),
            playback: Mutex::new(PlaybackMachine::default()),
            audio: Mutex::new(AudioController::new()),
        }
    }

    fn snapshot(&self) -> EngineSnapshot {
        let playback = self
            .playback
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .snapshot();
        let audio = self
            .audio
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .status();
        let clock_source = if audio.playing {
            "audio-sample-position"
        } else {
            "deterministic-manual-clock"
        };
        let mut devices: Vec<_> = self
            .devices
            .iter()
            .filter(|device| !matches!(device.kind, DeviceKind::Audio))
            .map(to_wire_device)
            .collect();
        devices.insert(
            0,
            DeviceStatus {
                id: audio.device_id.clone(),
                kind: "audio".into(),
                name: audio.device_name.clone(),
                online: audio.online,
                detail: format!(
                    "{} Hz · {} channels · {} frame buffer",
                    audio.sample_rate, audio.channels, audio.buffer_frames
                ),
            },
        );
        EngineSnapshot {
            engine_session_id: self.session_id.clone(),
            engine_version: env!("CARGO_PKG_VERSION").into(),
            revision: self.revision.load(Ordering::Acquire),
            tick: self.tick.load(Ordering::Acquire),
            clock_source: clock_source.into(),
            monotonic_ms: self.started_at.elapsed().as_millis() as u64,
            devices,
            playback_mode: playback.mode.as_str().into(),
            transport_state: playback.transport.as_str().into(),
            outputs_armed: playback.armed,
            active_group_id: optional_uuid(playback.active_group_id),
            live_event_id: optional_uuid(playback.live_event_id),
            staged_event_id: optional_uuid(playback.staged_event_id),
            event_elapsed_tick: playback.event_elapsed_tick.get(),
            event_duration_tick: playback.event_duration_tick.get(),
            last_command_sequence: playback.last_command_sequence,
            last_command_id: playback.last_command_id,
            audio: Some(audio),
        }
    }

    fn heartbeat(&self) {
        let mut last = self
            .last_heartbeat
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        *last = Instant::now();
    }
}

pub async fn run() -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    zhow_observability::init_json("zhow_engine")?;

    let pipe_name = argument("--pipe").ok_or("missing required --pipe argument")?;
    let authentication_token =
        env::var("ZHOW_ENGINE_TOKEN").map_err(|_| "ZHOW_ENGINE_TOKEN is required")?;
    let state = Arc::new(EngineState::new());

    info!(
        session_id = %state.session_id,
        pipe = %pipe_name,
        "starting Phase 3 audio-first playback engine"
    );

    tokio::spawn(run_fixed_clock(state.clone()));
    tokio::spawn(run_orphan_watchdog(state.clone()));

    let mut first_instance = true;
    loop {
        let server = ServerOptions::new()
            .first_pipe_instance(first_instance)
            .create(&pipe_name)?;
        first_instance = false;
        server.connect().await?;

        let client_state = state.clone();
        let client_token = authentication_token.clone();
        tokio::spawn(async move {
            if let Err(error) = handle_client(server, client_state, client_token).await {
                warn!(%error, "engine client disconnected");
            }
        });
    }
}

async fn run_fixed_clock(state: Arc<EngineState>) {
    let mut timer = interval(STEP_INTERVAL);
    timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
    timer.tick().await;

    loop {
        timer.tick().await;
        let playback = state
            .playback
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .snapshot();
        let audio_step = state
            .audio
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .sync(
                playback.live_event_id,
                playback.staged_event_id,
                playback.armed && playback.transport.as_str() == "playing",
            );

        let mut machine = state
            .playback
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if audio_step.output_fault {
            machine.pause_for_output_fault();
        } else if let Some(delta_tick) = audio_step.delta_tick {
            state.tick.fetch_add(delta_tick, Ordering::AcqRel);
            machine.advance(TimelineTick::new(delta_tick));
        } else {
            state.tick.fetch_add(STEP_TICKS, Ordering::AcqRel);
            machine.advance(TimelineTick::new(STEP_TICKS));
        }
        state.revision.fetch_add(1, Ordering::AcqRel);
    }
}

async fn run_orphan_watchdog(state: Arc<EngineState>) {
    let mut timer = interval(Duration::from_secs(1));
    timer.tick().await;

    loop {
        timer.tick().await;
        let elapsed = state
            .last_heartbeat
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .elapsed();

        if elapsed > ORPHAN_TIMEOUT {
            warn!(
                timeout_ms = ORPHAN_TIMEOUT.as_millis(),
                "controller heartbeat expired; stopping Phase 3 engine"
            );
            std::process::exit(0);
        }
    }
}

async fn handle_client(
    mut server: NamedPipeServer,
    state: Arc<EngineState>,
    authentication_token: String,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let hello_message = read_envelope(&mut server).await?;
    let Some(Payload::Hello(hello)) = hello_message.payload else {
        send_error(&mut server, "expected_hello", "first message must be Hello").await?;
        return Ok(());
    };

    validate_hello(&hello, &authentication_token)?;
    state.heartbeat();

    let welcome = envelope(Payload::Welcome(Welcome {
        engine_session_id: state.session_id.clone(),
        engine_version: env!("CARGO_PKG_VERSION").into(),
        negotiated_protocol_version: PROTOCOL_VERSION,
    }));
    write_envelope(&mut server, &welcome).await?;

    let (mut reader, mut writer) = tokio::io::split(server);
    write_snapshot(&mut writer, &state).await?;

    let mut snapshot_timer = interval(STEP_INTERVAL);
    snapshot_timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
    snapshot_timer.tick().await;

    loop {
        tokio::select! {
            _ = snapshot_timer.tick() => {
                write_snapshot(&mut writer, &state).await?;
            }
            incoming = read_envelope(&mut reader) => {
                let incoming = incoming?;
                match incoming.payload {
                    Some(Payload::Heartbeat(Heartbeat { .. })) => state.heartbeat(),
                    Some(Payload::SnapshotRequest(_)) => {
                        write_snapshot(&mut writer, &state).await?;
                    }
                    Some(Payload::LoadShowPlan(plan)) => {
                        match serde_json::from_str::<zhow_domain::ZhowProject>(&plan.project_json) {
                            Ok(project) => {
                                project.validate()?;
                                state
                                    .playback
                                    .lock()
                                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                                    .load_project(&project);
                                state
                                    .audio
                                    .lock()
                                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                                    .load_project(&project, &plan.project_path);
                                state.revision.fetch_add(1, Ordering::AcqRel);
                                write_snapshot(&mut writer, &state).await?;
                            }
                            Err(error) => {
                                let error = envelope(Payload::Error(WireProtocolError {
                                    code: "invalid_show_plan".into(),
                                    message: error.to_string(),
                                }));
                                write_envelope(&mut writer, &error).await?;
                            }
                        }
                    }
                    Some(Payload::PlaybackCommand(command)) => {
                        let result = apply_playback_command(&state, command);
                        write_envelope(
                            &mut writer,
                            &envelope(Payload::PlaybackCommandResult(result)),
                        )
                        .await?;
                        state.revision.fetch_add(1, Ordering::AcqRel);
                        write_snapshot(&mut writer, &state).await?;
                    }
                    _ => {
                        let error = envelope(Payload::Error(WireProtocolError {
                            code: "unsupported_message".into(),
                            message: "message is not valid in the connected state".into(),
                        }));
                        write_envelope(&mut writer, &error).await?;
                    }
                }
            }
        }
    }
}

fn validate_hello(
    hello: &Hello,
    authentication_token: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if hello.authentication_token != authentication_token {
        return Err("engine authentication failed".into());
    }
    if hello.minimum_protocol_version > PROTOCOL_VERSION
        || hello.maximum_protocol_version < PROTOCOL_VERSION
    {
        return Err("no mutually supported engine protocol version".into());
    }
    Ok(())
}

async fn write_snapshot<W>(
    writer: &mut W,
    state: &EngineState,
) -> Result<(), zhow_protocol::ProtocolError>
where
    W: tokio::io::AsyncWrite + Unpin,
{
    write_envelope(
        writer,
        &envelope(Payload::Snapshot(Box::new(state.snapshot()))),
    )
    .await
}

async fn send_error(
    server: &mut NamedPipeServer,
    code: &str,
    message: &str,
) -> Result<(), zhow_protocol::ProtocolError> {
    write_envelope(
        server,
        &envelope(Payload::Error(WireProtocolError {
            code: code.into(),
            message: message.into(),
        })),
    )
    .await
}

fn argument(name: &str) -> Option<String> {
    let mut args = env::args().skip(1);
    while let Some(argument) = args.next() {
        if argument == name {
            return args.next();
        }
    }
    None
}

fn to_wire_device(device: &SimulatedDevice) -> DeviceStatus {
    DeviceStatus {
        id: device.id.clone(),
        kind: match device.kind {
            DeviceKind::Audio => "audio",
            DeviceKind::Video => "video",
            DeviceKind::Dmx => "dmx",
            DeviceKind::Control => "control",
        }
        .into(),
        name: device.name.clone(),
        online: device.online,
        detail: device.detail.clone(),
    }
}

fn apply_playback_command(
    state: &EngineState,
    command: WirePlaybackCommand,
) -> PlaybackCommandResult {
    let command_id = command.command_id.clone();
    let sequence = command.sequence;
    let parsed = parse_playback_command(command);
    let outcome = match parsed {
        Ok(command) => {
            if let PlaybackCommandKind::SetArmed(armed) = &command.kind
                && let Err(error) = state
                    .audio
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .set_armed(*armed)
            {
                return PlaybackCommandResult {
                    command_id,
                    sequence,
                    accepted: false,
                    duplicate: false,
                    message: format!("audio output could not be armed: {error}"),
                };
            }
            state
                .playback
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .apply(command)
        }
        Err(message) => {
            return PlaybackCommandResult {
                command_id,
                sequence,
                accepted: false,
                duplicate: false,
                message,
            };
        }
    };

    PlaybackCommandResult {
        command_id,
        sequence,
        accepted: outcome.accepted,
        duplicate: outcome.duplicate,
        message: outcome.message,
    }
}

fn parse_playback_command(command: WirePlaybackCommand) -> Result<PlaybackCommand, String> {
    if command.command_id.trim().is_empty() {
        return Err("command_id is required".into());
    }
    let action = PlaybackAction::try_from(command.action)
        .map_err(|_| "unsupported playback action".to_string())?;
    let kind = match action {
        PlaybackAction::Go => PlaybackCommandKind::Go,
        PlaybackAction::Pause => PlaybackCommandKind::Pause,
        PlaybackAction::Resume => PlaybackCommandKind::Resume,
        PlaybackAction::Stop => PlaybackCommandKind::Stop,
        PlaybackAction::Previous => PlaybackCommandKind::Previous,
        PlaybackAction::Stage => PlaybackCommandKind::Stage(
            Uuid::parse_str(&command.event_id).map_err(|_| "invalid event_id".to_string())?,
        ),
        PlaybackAction::SetMode => PlaybackCommandKind::SetMode(match command.mode.as_str() {
            "edit" => PlaybackMode::Edit,
            "rehearsal" => PlaybackMode::Rehearsal,
            "live" => PlaybackMode::Live,
            _ => return Err("mode must be edit, rehearsal, or live".into()),
        }),
        PlaybackAction::SetArmed => PlaybackCommandKind::SetArmed(command.armed),
        PlaybackAction::Unspecified => return Err("playback action is required".into()),
    };

    Ok(PlaybackCommand {
        command_id: command.command_id,
        sequence: command.sequence,
        kind,
    })
}

fn optional_uuid(value: Option<Uuid>) -> String {
    value.map_or_else(String::new, |id| id.to_string())
}
