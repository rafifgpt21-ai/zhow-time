use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};

use uuid::Uuid;
use zhow_audio::{
    AudioDeviceInfo, AudioDeviceInventory, AudioError, AudioProfile, AudioTelemetry,
    CpalAudioOutput, ReadAheadMessage, ReadAheadStream, RoutingMatrix, default_audio_profile,
    enumerate_output_devices_detailed, open_asio_control_panel, probe_audio,
    resample_planar_linear, spawn_read_ahead_at,
};
use zhow_domain::{AssetKind, ZhowProject};
use zhow_project::{AssetResolution, scan_assets};
use zhow_protocol::v1::{AudioStatus, AudioTrackPeak};

const READ_AHEAD_MILLISECONDS: u64 = 750;
const READ_AHEAD_LOW_WATER_MILLISECONDS: u64 = 500;
const PLAYHEAD_DISCONTINUITY_MILLISECONDS: i64 = 250;
const SEEK_FADE_MILLISECONDS: u64 = 8;
const TEST_TONE_FREQUENCY_HZ: f64 = 1_000.0;
const TEST_TONE_LEVEL: f32 = 0.1;
const TEST_TONE_DURATION_SECONDS: u64 = 2;

pub struct AudioClockStep {
    pub delta_tick: Option<i64>,
    pub output_fault: bool,
    pub clock_waiting: bool,
}

pub struct AudioController {
    output: Option<CpalAudioOutput>,
    inventory: AudioDeviceInventory,
    profile: Option<AudioProfile>,
    available_device: Option<AudioDeviceInfo>,
    previous_playing: bool,
    last_project_tick: i64,
    last_event_tick: i64,
    media_ready: u32,
    media_faults: u32,
    fault: String,
    event_plans: HashMap<Uuid, Vec<AudioSourcePlan>>,
    prepared_event: Option<Uuid>,
    sources: Vec<ActiveSource>,
    render_cursor_frame: u64,
    seek_fade_frames_remaining: u64,
    test_tone: Option<TestToneState>,
    master_gain: f32,
    track_peaks: HashMap<Uuid, f32>,
}

#[derive(Clone)]
struct AudioSourcePlan {
    track_id: Uuid,
    path: PathBuf,
    gain: f32,
    pan: f32,
    output_channels: Vec<u16>,
    start_tick: i64,
    duration_tick: i64,
    source_in_tick: i64,
    playback_rate: f32,
    fade_in_tick: i64,
    fade_out_tick: i64,
}

#[derive(Clone, Copy)]
struct AudioClipTiming {
    start_tick: i64,
    duration_tick: i64,
    source_in_tick: i64,
    playback_rate: f32,
    fade_in_tick: i64,
    fade_out_tick: i64,
}

struct ActiveSource {
    plan: AudioSourcePlan,
    stream: ReadAheadStream,
    routed: VecDeque<f32>,
    ended: bool,
    faulted: bool,
    source_skip_frames: Option<u64>,
    seeked_output_frames: Option<u64>,
}

struct TestToneState {
    channel: u16,
    remaining_frames: u64,
    phase: f64,
    drain_until_sample_position: Option<u64>,
}

#[derive(Clone, Copy)]
struct RenderRequest {
    frame_count: u64,
    render_start_frame: u64,
    sample_rate: u32,
    physical_channels: u16,
    master_gain: f32,
}

struct AudioStatusState<'a> {
    media_ready: u32,
    media_faults: u32,
    fault: &'a str,
    monitoring: bool,
    track_peaks: &'a HashMap<Uuid, f32>,
}

impl AudioController {
    pub fn new() -> Self {
        let (inventory, profile, available_device, fault) =
            match enumerate_output_devices_detailed() {
                Ok(inventory) => {
                    let profile = default_audio_profile(&inventory, 48_000);
                    let available = profile.as_ref().and_then(|profile| {
                        inventory
                            .devices
                            .iter()
                            .find(|device| device.id == profile.device_id)
                            .map(|device| AudioDeviceInfo {
                                id: device.id.clone(),
                                name: device.name.clone(),
                                is_default: device.is_default,
                                default_sample_rate: device.default_sample_rate,
                                default_channels: device.default_channels,
                                default_buffer_frames: 0,
                            })
                    });
                    (inventory, profile, available, String::new())
                }
                Err(error) => (
                    AudioDeviceInventory {
                        devices: Vec::new(),
                        asio_compiled: cfg!(feature = "asio"),
                    },
                    None,
                    None,
                    error.to_string(),
                ),
            };
        Self {
            output: None,
            inventory,
            profile,
            available_device,
            previous_playing: false,
            last_project_tick: 0,
            last_event_tick: 0,
            media_ready: 0,
            media_faults: 0,
            fault,
            event_plans: HashMap::new(),
            prepared_event: None,
            sources: Vec::new(),
            render_cursor_frame: 0,
            seek_fade_frames_remaining: 0,
            test_tone: None,
            master_gain: 1.0,
            track_peaks: HashMap::new(),
        }
    }

    pub fn refresh_inventory(&mut self) -> Result<AudioDeviceInventory, AudioError> {
        let restore_profile = self
            .profile
            .clone()
            .filter(|profile| profile.backend.eq_ignore_ascii_case("asio"))
            .filter(|_| self.output.is_some());
        if restore_profile.is_some() {
            drop(self.output.take());
        }
        let discovered = match enumerate_output_devices_detailed() {
            Ok(inventory) => inventory,
            Err(error) => {
                if let Some(profile) = restore_profile {
                    if let Err(restore_error) = self.configure(profile) {
                        return Err(AudioError::Device(format!(
                            "{error}; previous ASIO stream could not be restored: {restore_error}"
                        )));
                    }
                }
                return Err(error);
            }
        };
        self.inventory = discovered;
        if let Some(profile) = restore_profile {
            self.configure(profile)?;
        }
        Ok(self.inventory.clone())
    }

    pub fn inventory(&self) -> AudioDeviceInventory {
        self.inventory.clone()
    }

    pub fn profile(&self) -> Option<AudioProfile> {
        self.profile.clone()
    }

    fn configure(&mut self, profile: AudioProfile) -> Result<(), AudioError> {
        let queue_frames = profile.sample_rate.max(1) as usize;
        let needs_exclusive_reconfigure = self
            .profile
            .as_ref()
            .is_some_and(|current| current.backend.eq_ignore_ascii_case("asio"))
            || profile.backend.eq_ignore_ascii_case("asio");
        let previous_profile = self.profile.clone();
        if needs_exclusive_reconfigure {
            // ASIO only permits one loaded driver at a time, so close the old stream before
            // CPAL enumerates or opens the replacement profile.
            drop(self.output.take());
        }
        let candidate = match CpalAudioOutput::open_profile(&profile, queue_frames) {
            Ok(candidate) => candidate,
            Err(error) if needs_exclusive_reconfigure => {
                // ASIO only permits one loaded driver. Reopen the previous profile after a
                // failed switch so a rejected ASIO configuration does not leave the operator
                // without the last working output.
                if let Some(previous_profile) = previous_profile {
                    match CpalAudioOutput::open_profile(
                        &previous_profile,
                        previous_profile.sample_rate.max(1) as usize,
                    ) {
                        Ok(previous) => self.output = Some(previous),
                        Err(restore_error) => {
                            self.fault = format!(
                                "{error}; previous audio profile could not be restored: {restore_error}"
                            );
                        }
                    }
                }
                return Err(error);
            }
            Err(error) => return Err(error),
        };
        candidate.set_playing(false);
        let telemetry = candidate.telemetry();
        self.available_device = Some(AudioDeviceInfo {
            id: profile.device_id.clone(),
            name: telemetry.device_name,
            is_default: self
                .inventory
                .devices
                .iter()
                .find(|device| device.id == profile.device_id)
                .is_some_and(|device| device.is_default),
            default_sample_rate: telemetry.sample_rate,
            default_channels: telemetry.channels,
            default_buffer_frames: telemetry.buffer_frames,
        });
        self.output = Some(candidate);
        self.profile = Some(profile);
        self.previous_playing = false;
        self.last_project_tick = 0;
        self.render_cursor_frame = 0;
        self.last_event_tick = 0;
        self.test_tone = None;
        self.fault.clear();
        Ok(())
    }

    pub fn apply_profile(&mut self, profile: AudioProfile) -> Result<(), AudioError> {
        let result = self.configure(profile);
        // Applying a machine profile probes the real stream and records its actual format, but
        // does not retain hardware ownership while outputs are disarmed.
        drop(self.output.take());
        result
    }

    pub fn open_control_panel(&mut self, device_id: &str) -> Result<(), AudioError> {
        let profile = self
            .profile
            .as_ref()
            .ok_or_else(|| AudioError::Device("no audio profile is configured".into()))?;
        if !profile.backend.eq_ignore_ascii_case("asio") || profile.device_id != device_id {
            return Err(AudioError::Device(
                "apply the selected ASIO driver before opening Hardware Setup".into(),
            ));
        }
        let opened_for_panel = self.output.is_none();
        if opened_for_panel {
            self.ensure_monitor_output()?;
        }
        let result = open_asio_control_panel();
        if opened_for_panel {
            drop(self.output.take());
        }
        result
    }

    pub fn ensure_monitor_output(&mut self) -> Result<(), AudioError> {
        if self.output.is_some() {
            return Ok(());
        }
        let profile = self
            .profile
            .clone()
            .ok_or_else(|| AudioError::Device("no audio output profile is configured".into()))?;
        self.configure(profile)
    }

    pub fn start_test_tone(&mut self, channel: u16) -> Result<(), AudioError> {
        self.ensure_monitor_output()?;
        let telemetry = self
            .output
            .as_ref()
            .map(CpalAudioOutput::telemetry)
            .ok_or_else(|| AudioError::Device("audio output did not open".into()))?;
        if channel == 0 || channel > telemetry.channels {
            return Err(AudioError::Routing(format!(
                "test channel {channel} is outside the device's {} channels",
                telemetry.channels
            )));
        }
        self.test_tone = Some(TestToneState {
            channel: channel - 1,
            remaining_frames: u64::from(telemetry.sample_rate) * TEST_TONE_DURATION_SECONDS,
            phase: 0.0,
            drain_until_sample_position: None,
        });
        Ok(())
    }

    pub fn stop_test_tone(&mut self) {
        self.test_tone = None;
        if let Some(output) = &self.output {
            output.set_playing(false);
        }
    }

    pub fn load_project(&mut self, project: &ZhowProject, project_path: &str) {
        if self.output.is_none()
            && let Some(profile) = default_audio_profile(&self.inventory, project.meta.sample_rate)
        {
            self.profile = Some(profile);
        }
        self.media_ready = 0;
        self.media_faults = 0;
        self.event_plans.clear();
        self.prepared_event = None;
        self.sources.clear();
        self.render_cursor_frame = 0;
        self.master_gain = project.settings.master_volume;
        self.track_peaks.clear();
        if project_path.is_empty() {
            self.media_faults = project
                .assets
                .iter()
                .filter(|asset| matches!(asset.kind, AssetKind::Audio))
                .count()
                .try_into()
                .unwrap_or(u32::MAX);
            return;
        }

        let resolutions = match scan_assets(project, Path::new(project_path)) {
            Ok(statuses) => statuses
                .into_iter()
                .map(|status| (status.asset_id, status.resolution))
                .collect::<HashMap<_, _>>(),
            Err(error) => {
                self.fault = error.to_string();
                return;
            }
        };

        for asset in project
            .assets
            .iter()
            .filter(|asset| matches!(asset.kind, AssetKind::Audio))
        {
            let ready = resolutions
                .get(&asset.id)
                .and_then(|resolution| match resolution {
                    AssetResolution::Ready(path) => Some(path),
                    AssetResolution::Missing => None,
                })
                .is_some_and(|path| probe_audio(path).is_ok());
            if ready {
                self.media_ready = self.media_ready.saturating_add(1);
            } else {
                self.media_faults = self.media_faults.saturating_add(1);
            }
        }

        for event in project
            .event_groups
            .iter()
            .flat_map(|group| group.events.iter())
        {
            let plans = event
                .tracks
                .iter()
                .filter(|track| track.enabled.unwrap_or(true) && !track.muted.unwrap_or(false))
                .filter_map(|track| track.audio.as_ref().map(|audio| (track, audio)))
                .flat_map(|(track, audio)| {
                    if track.clips.is_empty() {
                        audio
                            .asset_id
                            .and_then(|asset_id| {
                                resolved_audio_plan(
                                    &resolutions,
                                    track.id,
                                    asset_id,
                                    audio,
                                    AudioClipTiming {
                                        start_tick: 0,
                                        duration_tick: event.duration_tick.get(),
                                        source_in_tick: 0,
                                        playback_rate: 1.0,
                                        fade_in_tick: 0,
                                        fade_out_tick: 0,
                                    },
                                )
                            })
                            .into_iter()
                            .collect::<Vec<_>>()
                    } else {
                        track
                            .clips
                            .iter()
                            .filter_map(|clip| {
                                resolved_audio_plan(
                                    &resolutions,
                                    track.id,
                                    clip.asset_id,
                                    audio,
                                    AudioClipTiming {
                                        start_tick: clip.start_tick.get(),
                                        duration_tick: clip.duration_tick.get(),
                                        source_in_tick: clip.source_in_tick.get(),
                                        playback_rate: clip.playback_rate,
                                        fade_in_tick: clip.fade_in_tick.get(),
                                        fade_out_tick: clip.fade_out_tick.get(),
                                    },
                                )
                            })
                            .collect()
                    }
                })
                .collect::<Vec<_>>();
            if !plans.is_empty() {
                self.event_plans.insert(event.id, plans);
            }
        }
    }

    pub fn set_armed(&mut self, armed: bool) -> Result<(), AudioError> {
        if !armed {
            drop(self.output.take());
            self.previous_playing = false;
            self.last_project_tick = 0;
            self.render_cursor_frame = 0;
            self.seek_fade_frames_remaining = 0;
            self.last_event_tick = 0;
            return Ok(());
        }
        self.ensure_monitor_output()
    }

    pub fn sync(
        &mut self,
        live_event_id: Option<Uuid>,
        staged_event_id: Option<Uuid>,
        event_elapsed_tick: i64,
        should_play: bool,
    ) -> AudioClockStep {
        let render_event = if should_play {
            live_event_id
        } else {
            staged_event_id.or(live_event_id)
        };
        let event_changed = self.prepared_event != render_event;
        let restarting_from_zero =
            should_play && event_elapsed_tick == 0 && self.last_event_tick > 0;
        let playhead_discontinuity = render_event.is_some()
            && is_playhead_discontinuity(
                self.last_event_tick,
                event_elapsed_tick,
                self.previous_playing,
            );
        let restart_audio = event_changed || restarting_from_zero || playhead_discontinuity;
        self.prepare_event(render_event, restart_audio, event_elapsed_tick);
        let Some(output) = self.output.as_mut() else {
            self.previous_playing = false;
            self.last_event_tick = event_elapsed_tick;
            return AudioClockStep {
                delta_tick: None,
                output_fault: false,
                clock_waiting: false,
            };
        };

        if restart_audio {
            let output_sample_rate = output.telemetry().sample_rate;
            output.set_playing(false);
            output.reset_position();
            self.last_project_tick = 0;
            self.render_cursor_frame = ticks_to_frames(event_elapsed_tick, output_sample_rate, 1.0);
            self.seek_fade_frames_remaining =
                u64::from(output_sample_rate) * SEEK_FADE_MILLISECONDS / 1_000;
            seek_sources(&mut self.sources, event_elapsed_tick, output_sample_rate);
        }
        if output.flush_pending() {
            self.previous_playing = false;
            self.last_event_tick = event_elapsed_tick;
            return AudioClockStep {
                delta_tick: None,
                output_fault: false,
                clock_waiting: true,
            };
        }

        let test_active = self.test_tone.is_some();
        if should_play || test_active {
            let before = output.telemetry();
            let target_frames = u64::from(before.sample_rate) * READ_AHEAD_MILLISECONDS / 1_000;
            let low_water_frames =
                u64::from(before.sample_rate) * READ_AHEAD_LOW_WATER_MILLISECONDS / 1_000;
            let missing_frames = if before.queue_depth_frames < low_water_frames {
                target_frames.saturating_sub(before.queue_depth_frames)
            } else {
                0
            };
            if missing_frames > 0 {
                let mut render = if should_play {
                    render_frames(
                        &mut self.sources,
                        RenderRequest {
                            frame_count: missing_frames,
                            render_start_frame: self.render_cursor_frame,
                            sample_rate: before.sample_rate,
                            physical_channels: before.channels,
                            master_gain: self.master_gain,
                        },
                        &mut self.media_faults,
                        &mut self.track_peaks,
                    )
                } else {
                    silence_frames(missing_frames, before.channels)
                };
                if should_play && render.is_none() {
                    output.set_playing(false);
                    self.previous_playing = false;
                    self.last_event_tick = event_elapsed_tick;
                    return AudioClockStep {
                        delta_tick: None,
                        output_fault: false,
                        clock_waiting: true,
                    };
                }
                if let Some(samples) = render.as_mut().filter(|_| should_play) {
                    apply_seek_fade(
                        samples,
                        before.channels,
                        before.sample_rate,
                        &mut self.seek_fade_frames_remaining,
                    );
                }
                if let (Some(samples), Some(tone)) = (render.as_mut(), self.test_tone.as_mut()) {
                    let tone_frames = render_test_tone(
                        samples,
                        missing_frames,
                        before.sample_rate,
                        before.channels,
                        tone,
                    );
                    if tone.remaining_frames == 0 && tone.drain_until_sample_position.is_none() {
                        tone.drain_until_sample_position = Some(
                            before
                                .sample_position
                                .saturating_add(before.queue_depth_frames)
                                .saturating_add(tone_frames),
                        );
                    }
                }
                if let Some(samples) = render {
                    match output.push_interleaved(&samples) {
                        Ok(()) => {
                            self.render_cursor_frame =
                                self.render_cursor_frame.saturating_add(missing_frames);
                        }
                        Err(AudioError::QueueFull) => {}
                        Err(error) => {
                            self.fault = error.to_string();
                        }
                    }
                }
            }
            output.set_playing(true);
        } else {
            output.set_playing(false);
        }

        let telemetry = output.telemetry();
        if self.test_tone.as_ref().is_some_and(|tone| {
            tone.drain_until_sample_position
                .is_some_and(|end| telemetry.sample_position >= end)
        }) {
            self.test_tone = None;
            if !should_play {
                output.set_playing(false);
            }
        }
        let output_fault = telemetry.stream_errors > 0 || !telemetry.online;
        let delta_tick = (should_play && !output_fault).then(|| {
            let delta = telemetry
                .project_tick
                .saturating_sub(self.last_project_tick);
            self.last_project_tick = telemetry.project_tick;
            delta
        });
        self.previous_playing = should_play && !output_fault;
        self.last_event_tick = event_elapsed_tick;
        if output_fault {
            self.fault =
                "audio device stream failed; playback paused at the current playhead".into();
        }
        AudioClockStep {
            delta_tick,
            output_fault,
            clock_waiting: false,
        }
    }

    fn prepare_event(&mut self, event_id: Option<Uuid>, force: bool, event_tick: i64) {
        if !force && self.prepared_event == event_id {
            return;
        }
        self.prepared_event = event_id;
        self.sources.clear();
        self.render_cursor_frame = 0;
        let Some(plans) = event_id.and_then(|id| self.event_plans.get(&id)) else {
            return;
        };
        for plan in plans {
            let local_event_tick = event_tick.saturating_sub(plan.start_tick).max(0);
            let source_tick = plan.source_in_tick.saturating_add(
                (local_event_tick as f64 * f64::from(plan.playback_rate))
                    .round()
                    .clamp(0.0, i64::MAX as f64) as i64,
            );
            let source_seconds =
                source_tick as f64 / zhow_timebase::PROJECT_TICKS_PER_SECOND as f64;
            match spawn_read_ahead_at(plan.path.clone(), 32, source_seconds) {
                Ok(stream) => self.sources.push(ActiveSource {
                    plan: plan.clone(),
                    stream,
                    routed: VecDeque::new(),
                    ended: false,
                    faulted: false,
                    source_skip_frames: None,
                    seeked_output_frames: None,
                }),
                Err(error) => {
                    self.media_faults = self.media_faults.saturating_add(1);
                    self.fault = error.to_string();
                }
            }
        }
    }

    pub fn status(&self) -> AudioStatus {
        let telemetry = self.output.as_ref().map(CpalAudioOutput::telemetry);
        to_wire_status(
            telemetry.as_ref(),
            self.available_device.as_ref(),
            self.profile.as_ref(),
            AudioStatusState {
                media_ready: self.media_ready,
                media_faults: self.media_faults,
                fault: &self.fault,
                monitoring: self.output.is_some(),
                track_peaks: &self.track_peaks,
            },
        )
    }
}

fn render_frames(
    sources: &mut [ActiveSource],
    request: RenderRequest,
    media_faults: &mut u32,
    track_peaks: &mut HashMap<Uuid, f32>,
) -> Option<Vec<f32>> {
    let RenderRequest {
        frame_count,
        render_start_frame,
        sample_rate,
        physical_channels,
        master_gain,
    } = request;
    let frames = usize::try_from(frame_count).ok()?;
    let channels = usize::from(physical_channels);
    let sample_count = frames.checked_mul(channels)?;
    let mut output = vec![0.0_f32; sample_count];
    track_peaks.clear();

    let render_end_frame = render_start_frame.saturating_add(frame_count);
    for source in sources.iter_mut() {
        let source_start = ticks_to_frames(source.plan.start_tick, sample_rate, 1.0);
        let source_duration = ticks_to_frames(source.plan.duration_tick, sample_rate, 1.0);
        let source_end = source_start.saturating_add(source_duration);
        let active_start = render_start_frame.max(source_start);
        let active_end = render_end_frame.min(source_end);
        if active_end <= active_start {
            continue;
        }
        discard_source_in(source, sample_rate, physical_channels, media_faults);
        if source
            .source_skip_frames
            .is_some_and(|remaining| remaining > 0)
        {
            return None;
        }
        let active_frames = active_end - active_start;
        let active_samples = usize::try_from(active_frames).ok()?.checked_mul(channels)?;
        fill_source_queue(
            source,
            sample_rate,
            physical_channels,
            active_samples,
            media_faults,
        );
        if source.routed.len() < active_samples && !source.ended && !source.faulted {
            return None;
        }
    }

    for source in sources.iter_mut() {
        let source_start = ticks_to_frames(source.plan.start_tick, sample_rate, 1.0);
        let source_duration = ticks_to_frames(source.plan.duration_tick, sample_rate, 1.0);
        let source_end = source_start.saturating_add(source_duration);
        let active_start = render_start_frame.max(source_start);
        let active_end = render_end_frame.min(source_end);
        if active_end <= active_start {
            continue;
        }
        let active_frames = active_end - active_start;
        let destination_offset = usize::try_from(active_start - render_start_frame)
            .ok()?
            .checked_mul(channels)?;
        let local_start_frame = active_start - source_start;
        let fade_in_frames = ticks_to_frames(source.plan.fade_in_tick, sample_rate, 1.0);
        let fade_out_frames = ticks_to_frames(source.plan.fade_out_tick, sample_rate, 1.0);
        for frame in 0..active_frames {
            let local_frame = local_start_frame + frame;
            let fade_in_gain = if fade_in_frames > 0 {
                (local_frame as f32 / fade_in_frames as f32).min(1.0)
            } else {
                1.0
            };
            let frames_remaining = source_duration.saturating_sub(local_frame);
            let fade_out_gain = if fade_out_frames > 0 {
                (frames_remaining as f32 / fade_out_frames as f32).min(1.0)
            } else {
                1.0
            };
            let fade = fade_in_gain.min(fade_out_gain);
            for channel in 0..channels {
                let destination =
                    destination_offset + usize::try_from(frame).ok()? * channels + channel;
                if let Some(sample) = source.routed.pop_front() {
                    let sample = sample * fade;
                    output[destination] += sample;
                    track_peaks
                        .entry(source.plan.track_id)
                        .and_modify(|peak| *peak = peak.max(sample.abs()))
                        .or_insert_with(|| sample.abs());
                }
            }
        }
    }
    apply_master_gain(&mut output, master_gain);
    Some(output)
}

fn is_playhead_discontinuity(previous_tick: i64, current_tick: i64, was_playing: bool) -> bool {
    if current_tick < previous_tick {
        return true;
    }
    let maximum_continuous_delta = zhow_timebase::PROJECT_TICKS_PER_SECOND
        .saturating_mul(PLAYHEAD_DISCONTINUITY_MILLISECONDS)
        / 1_000;
    if was_playing {
        current_tick.saturating_sub(previous_tick) > maximum_continuous_delta
    } else {
        current_tick != previous_tick
    }
}

fn seek_sources(sources: &mut [ActiveSource], event_tick: i64, sample_rate: u32) {
    for source in sources {
        let local_event_tick = event_tick.saturating_sub(source.plan.start_tick).max(0);
        let source_in_frames = ticks_to_frames(
            source.plan.source_in_tick,
            sample_rate,
            source.plan.playback_rate,
        );
        let local_frames = ticks_to_frames(local_event_tick, sample_rate, 1.0);
        source.source_skip_frames = Some(source_in_frames.saturating_add(local_frames));
        source.seeked_output_frames = None;
        source.routed.clear();
    }
}

fn apply_master_gain(output: &mut [f32], master_gain: f32) {
    for sample in output {
        *sample = (*sample * master_gain).clamp(-1.0, 1.0);
    }
}

fn apply_seek_fade(
    output: &mut [f32],
    channels: u16,
    sample_rate: u32,
    remaining_frames: &mut u64,
) {
    let total_frames = u64::from(sample_rate) * SEEK_FADE_MILLISECONDS / 1_000;
    if total_frames == 0 || *remaining_frames == 0 {
        return;
    }
    let channel_count = usize::from(channels);
    for frame in output.chunks_exact_mut(channel_count) {
        if *remaining_frames == 0 {
            break;
        }
        let progressed = total_frames.saturating_sub(*remaining_frames);
        let gain = progressed as f32 / total_frames as f32;
        for sample in frame {
            *sample *= gain;
        }
        *remaining_frames = remaining_frames.saturating_sub(1);
    }
}

fn silence_frames(frame_count: u64, channels: u16) -> Option<Vec<f32>> {
    let samples = usize::try_from(frame_count)
        .ok()?
        .checked_mul(usize::from(channels))?;
    Some(vec![0.0; samples])
}

fn render_test_tone(
    samples: &mut [f32],
    frame_count: u64,
    sample_rate: u32,
    channels: u16,
    state: &mut TestToneState,
) -> u64 {
    let rendered_frames = frame_count.min(state.remaining_frames);
    let channel_count = usize::from(channels);
    let selected_channel = usize::from(state.channel);
    let phase_step = std::f64::consts::TAU * TEST_TONE_FREQUENCY_HZ / f64::from(sample_rate);
    for frame in 0..usize::try_from(rendered_frames).unwrap_or(0) {
        if let Some(sample) = samples.get_mut(frame * channel_count + selected_channel) {
            *sample += (state.phase.sin() as f32) * TEST_TONE_LEVEL;
        }
        state.phase = (state.phase + phase_step) % std::f64::consts::TAU;
    }
    state.remaining_frames = state.remaining_frames.saturating_sub(rendered_frames);
    rendered_frames
}

fn fill_source_queue(
    source: &mut ActiveSource,
    sample_rate: u32,
    physical_channels: u16,
    target_samples: usize,
    media_faults: &mut u32,
) {
    while source.routed.len() < target_samples && !source.ended {
        let message = match source.stream.try_recv() {
            Ok(Some(message)) => message,
            Ok(None) => break,
            Err(error) => {
                mark_source_fault(source, media_faults, error.to_string());
                break;
            }
        };
        match message {
            ReadAheadMessage::Seeked { actual_seconds } => {
                let actual_output_frames = (actual_seconds * f64::from(sample_rate)
                    / f64::from(source.plan.playback_rate))
                .round()
                .clamp(0.0, u64::MAX as f64) as u64;
                source.seeked_output_frames = Some(actual_output_frames);
            }
            ReadAheadMessage::Block(block) => {
                let block = if block.sample_rate == sample_rate {
                    if (source.plan.playback_rate - 1.0).abs() < f32::EPSILON {
                        block
                    } else {
                        let target_rate =
                            (sample_rate as f32 / source.plan.playback_rate).round() as u32;
                        match resample_planar_linear(&block, target_rate.max(1)) {
                            Ok(block) => block,
                            Err(error) => {
                                mark_source_fault(source, media_faults, error.to_string());
                                break;
                            }
                        }
                    }
                } else {
                    let target_rate =
                        (sample_rate as f32 / source.plan.playback_rate).round() as u32;
                    match resample_planar_linear(&block, target_rate.max(1)) {
                        Ok(block) => block,
                        Err(error) => {
                            mark_source_fault(source, media_faults, error.to_string());
                            break;
                        }
                    }
                };
                let mut matrix = match RoutingMatrix::new(
                    block.channels.len(),
                    usize::from(physical_channels),
                ) {
                    Ok(matrix) => matrix,
                    Err(error) => {
                        mark_source_fault(source, media_faults, error.to_string());
                        break;
                    }
                };
                for logical in 0..block.channels.len() {
                    let output_index = logical.min(source.plan.output_channels.len() - 1);
                    let physical = usize::from(source.plan.output_channels[output_index] - 1);
                    if physical >= usize::from(physical_channels) {
                        continue;
                    }
                    let pan_gain = match logical {
                        0 if source.plan.pan > 0.0 => 1.0 - source.plan.pan,
                        1 if source.plan.pan < 0.0 => 1.0 + source.plan.pan,
                        _ => 1.0,
                    };
                    if let Err(error) = matrix.set(logical, physical, source.plan.gain * pan_gain) {
                        mark_source_fault(source, media_faults, error.to_string());
                        return;
                    }
                }
                let mut routed = vec![0.0; block.frame_count * usize::from(physical_channels)];
                if let Err(error) =
                    matrix.route_planar(&block.channels, &mut routed, block.frame_count)
                {
                    mark_source_fault(source, media_faults, error.to_string());
                    break;
                }
                source.routed.extend(routed);
            }
            ReadAheadMessage::EndOfStream => source.ended = true,
            ReadAheadMessage::Fault(error) => {
                mark_source_fault(source, media_faults, error);
            }
        }
    }
}

fn discard_source_in(
    source: &mut ActiveSource,
    sample_rate: u32,
    physical_channels: u16,
    media_faults: &mut u32,
) {
    let mut remaining = source.source_skip_frames.unwrap_or_else(|| {
        ticks_to_frames(
            source.plan.source_in_tick,
            sample_rate,
            source.plan.playback_rate,
        )
    });
    while remaining > 0 && !source.ended {
        let chunk_frames = remaining.min(4_096);
        let chunk_samples = usize::try_from(chunk_frames)
            .unwrap_or(usize::MAX)
            .saturating_mul(usize::from(physical_channels));
        fill_source_queue(
            source,
            sample_rate,
            physical_channels,
            chunk_samples,
            media_faults,
        );
        if let Some(seeked_frames) = source.seeked_output_frames.take() {
            remaining = remaining.saturating_sub(seeked_frames);
        }
        let available_frames = source.routed.len() / usize::from(physical_channels);
        let discard_frames = available_frames.min(chunk_frames as usize);
        let discard_samples = discard_frames * usize::from(physical_channels);
        source.routed.drain(..discard_samples);
        remaining = remaining.saturating_sub(discard_frames as u64);
        if discard_frames == 0 {
            break;
        }
    }
    source.source_skip_frames = Some(remaining);
}

fn ticks_to_frames(ticks: i64, sample_rate: u32, playback_rate: f32) -> u64 {
    if ticks <= 0 {
        return 0;
    }
    let frames = ticks as f64 * f64::from(sample_rate)
        / zhow_timebase::PROJECT_TICKS_PER_SECOND as f64
        / f64::from(playback_rate);
    frames.round().clamp(0.0, u64::MAX as f64) as u64
}

fn resolved_audio_plan(
    resolutions: &HashMap<Uuid, AssetResolution>,
    track_id: Uuid,
    asset_id: Uuid,
    audio: &zhow_domain::AudioTrackSettings,
    timing: AudioClipTiming,
) -> Option<AudioSourcePlan> {
    let path = match resolutions.get(&asset_id)? {
        AssetResolution::Ready(path) => path.clone(),
        AssetResolution::Missing => return None,
    };
    Some(AudioSourcePlan {
        track_id,
        path,
        gain: 10.0_f32.powf(audio.gain_db / 20.0),
        pan: audio.pan,
        output_channels: audio.output_channels.clone(),
        start_tick: timing.start_tick,
        duration_tick: timing.duration_tick,
        source_in_tick: timing.source_in_tick,
        playback_rate: timing.playback_rate,
        fade_in_tick: timing.fade_in_tick,
        fade_out_tick: timing.fade_out_tick,
    })
}

fn mark_source_fault(source: &mut ActiveSource, media_faults: &mut u32, _error: String) {
    if !source.faulted {
        *media_faults = media_faults.saturating_add(1);
        source.faulted = true;
    }
    source.ended = true;
}

fn to_wire_status(
    telemetry: Option<&AudioTelemetry>,
    available: Option<&AudioDeviceInfo>,
    profile: Option<&AudioProfile>,
    state: AudioStatusState<'_>,
) -> AudioStatus {
    AudioStatus {
        backend: telemetry.map_or_else(|| "CPAL".into(), |value| value.backend.clone()),
        device_id: telemetry.map_or_else(
            || available.map_or_else(String::new, |device| device.id.clone()),
            |value| value.device_id.clone(),
        ),
        device_name: telemetry.map_or_else(
            || {
                available.map_or_else(
                    || "No audio output device".into(),
                    |device| device.name.clone(),
                )
            },
            |value| value.device_name.clone(),
        ),
        sample_rate: telemetry.map_or_else(
            || available.map_or(0, |device| device.default_sample_rate),
            |value| value.sample_rate,
        ),
        channels: u32::from(telemetry.map_or_else(
            || available.map_or(0, |device| device.default_channels),
            |value| value.channels,
        )),
        buffer_frames: telemetry.map_or_else(
            || available.map_or(0, |device| device.default_buffer_frames),
            |value| value.buffer_frames,
        ),
        sample_position: telemetry.map_or(0, |value| value.sample_position),
        project_tick: telemetry.map_or(0, |value| value.project_tick),
        underflows: telemetry.map_or(0, |value| value.underflows),
        stream_errors: telemetry.map_or(0, |value| value.stream_errors),
        callback_load: telemetry.map_or(0.0, |value| value.callback_load),
        queue_depth_frames: telemetry.map_or(0, |value| value.queue_depth_frames),
        online: telemetry.map_or(available.is_some(), |value| value.online),
        recovering: telemetry.is_some_and(|value| value.recovering),
        playing: telemetry.is_some_and(|value| value.playing),
        peaks: telemetry.map_or_else(Vec::new, |value| value.peaks.clone()),
        media_ready: state.media_ready,
        media_faults: state.media_faults,
        fault: state.fault.into(),
        profile_backend: profile.map_or_else(String::new, |value| value.backend.clone()),
        profile_device_id: profile.map_or_else(String::new, |value| value.device_id.clone()),
        monitoring: state.monitoring,
        track_peaks: {
            let mut peaks = state
                .track_peaks
                .iter()
                .map(|(track_id, peak)| AudioTrackPeak {
                    track_id: track_id.to_string(),
                    peak: *peak,
                })
                .collect::<Vec<_>>();
            peaks.sort_by(|left, right| left.track_id.cmp(&right.track_id));
            peaks
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_ticks_map_to_output_frames_with_playback_rate() {
        assert_eq!(
            ticks_to_frames(zhow_timebase::PROJECT_TICKS_PER_SECOND, 48_000, 1.0),
            48_000
        );
        assert_eq!(
            ticks_to_frames(zhow_timebase::PROJECT_TICKS_PER_SECOND, 48_000, 2.0),
            24_000
        );
    }

    #[test]
    fn playhead_discontinuity_distinguishes_clock_progress_from_seeks() {
        let second = zhow_timebase::PROJECT_TICKS_PER_SECOND;
        assert!(!is_playhead_discontinuity(0, second / 100, true));
        assert!(is_playhead_discontinuity(0, second, true));
        assert!(is_playhead_discontinuity(second, second / 2, true));
        assert!(!is_playhead_discontinuity(second, second, false));
        assert!(is_playhead_discontinuity(second, second + 1, false));
    }

    #[test]
    fn test_tone_is_isolated_to_the_selected_channel_and_bounded() {
        let mut state = TestToneState {
            channel: 1,
            remaining_frames: 4,
            phase: 0.0,
            drain_until_sample_position: None,
        };
        let mut samples = vec![0.0; 12];
        assert_eq!(render_test_tone(&mut samples, 6, 48_000, 2, &mut state), 4);
        assert_eq!(state.remaining_frames, 0);
        assert!(samples.chunks_exact(2).all(|frame| frame[0] == 0.0));
        assert!(samples.iter().all(|sample| sample.abs() <= TEST_TONE_LEVEL));
        assert_eq!(samples[9], 0.0);
        assert_eq!(samples[11], 0.0);
    }

    #[test]
    fn project_master_gain_is_applied_before_output_clipping() {
        let mut output = [0.8, -0.5, 2.0];

        apply_master_gain(&mut output, 0.5);

        assert_eq!(output, [0.4, -0.25, 1.0]);
    }

    #[test]
    fn seek_fade_starts_at_silence_and_reaches_unity_without_channel_skew() {
        let mut output = vec![1.0; 16];
        let mut remaining = 4;
        apply_seek_fade(&mut output, 2, 500, &mut remaining);
        assert_eq!(remaining, 0);
        assert_eq!(output[0], 0.0);
        assert_eq!(output[0], output[1]);
        assert_eq!(output[6], output[7]);
        assert_eq!(output[8], 1.0);
    }

    #[test]
    fn wire_status_carries_stable_track_meter_identity() {
        let first = Uuid::parse_str("10000000-0000-4000-8000-000000000001").expect("uuid");
        let second = Uuid::parse_str("10000000-0000-4000-8000-000000000002").expect("uuid");
        let peaks = HashMap::from([(second, 0.25), (first, 0.75)]);

        let status = to_wire_status(
            None,
            None,
            None,
            AudioStatusState {
                media_ready: 0,
                media_faults: 0,
                fault: "",
                monitoring: false,
                track_peaks: &peaks,
            },
        );

        assert_eq!(status.track_peaks.len(), 2);
        assert_eq!(status.track_peaks[0].track_id, first.to_string());
        assert_eq!(status.track_peaks[0].peak, 0.75);
    }
}
