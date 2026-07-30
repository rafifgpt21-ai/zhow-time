use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};

use uuid::Uuid;
use zhow_audio::{
    AudioDeviceInfo, AudioError, AudioTelemetry, CpalAudioOutput, ReadAheadMessage,
    ReadAheadStream, RoutingMatrix, enumerate_output_devices, probe_audio, resample_planar_linear,
    spawn_read_ahead,
};
use zhow_domain::{AssetKind, ZhowProject};
use zhow_project::{AssetResolution, scan_assets};
use zhow_protocol::v1::AudioStatus;

const READ_AHEAD_MILLISECONDS: u64 = 750;

pub struct AudioClockStep {
    pub delta_tick: Option<i64>,
    pub output_fault: bool,
}

pub struct AudioController {
    output: Option<CpalAudioOutput>,
    available_device: Option<AudioDeviceInfo>,
    previous_playing: bool,
    last_project_tick: i64,
    media_ready: u32,
    media_faults: u32,
    fault: String,
    event_plans: HashMap<Uuid, Vec<AudioSourcePlan>>,
    prepared_event: Option<Uuid>,
    sources: Vec<ActiveSource>,
}

#[derive(Clone)]
struct AudioSourcePlan {
    path: PathBuf,
    gain: f32,
    pan: f32,
    output_channels: Vec<u16>,
}

struct ActiveSource {
    plan: AudioSourcePlan,
    stream: ReadAheadStream,
    routed: VecDeque<f32>,
    ended: bool,
    faulted: bool,
}

impl AudioController {
    pub fn new() -> Self {
        let (available_device, fault) = match enumerate_output_devices() {
            Ok(devices) => (
                devices
                    .iter()
                    .find(|device| device.is_default)
                    .or_else(|| devices.first())
                    .cloned(),
                String::new(),
            ),
            Err(error) => (None, error.to_string()),
        };
        Self {
            output: None,
            available_device,
            previous_playing: false,
            last_project_tick: 0,
            media_ready: 0,
            media_faults: 0,
            fault,
            event_plans: HashMap::new(),
            prepared_event: None,
            sources: Vec::new(),
        }
    }

    pub fn load_project(&mut self, project: &ZhowProject, project_path: &str) {
        self.media_ready = 0;
        self.media_faults = 0;
        self.event_plans.clear();
        self.prepared_event = None;
        self.sources.clear();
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
                .filter_map(|track| track.audio.as_ref())
                .filter_map(|audio| {
                    let asset_id = audio.asset_id?;
                    let path = match resolutions.get(&asset_id)? {
                        AssetResolution::Ready(path) => path.clone(),
                        AssetResolution::Missing => return None,
                    };
                    Some(AudioSourcePlan {
                        path,
                        gain: 10.0_f32.powf(audio.gain_db / 20.0),
                        pan: audio.pan,
                        output_channels: audio.output_channels.clone(),
                    })
                })
                .collect::<Vec<_>>();
            if !plans.is_empty() {
                self.event_plans.insert(event.id, plans);
            }
        }
    }

    pub fn set_armed(&mut self, armed: bool) -> Result<(), AudioError> {
        if !armed {
            if let Some(output) = &self.output {
                output.set_playing(false);
            }
            self.output = None;
            self.previous_playing = false;
            self.last_project_tick = 0;
            return Ok(());
        }
        if self.output.is_none() {
            let queue_frames = self
                .available_device
                .as_ref()
                .map_or(48_000, |device| device.default_sample_rate as usize);
            let output = CpalAudioOutput::open_default(queue_frames)?;
            self.available_device = Some(AudioDeviceInfo {
                id: output.telemetry().device_id,
                name: output.telemetry().device_name,
                is_default: true,
                default_sample_rate: output.telemetry().sample_rate,
                default_channels: output.telemetry().channels,
                default_buffer_frames: output.telemetry().buffer_frames,
            });
            self.output = Some(output);
            self.fault.clear();
        }
        Ok(())
    }

    pub fn sync(
        &mut self,
        live_event_id: Option<Uuid>,
        staged_event_id: Option<Uuid>,
        should_play: bool,
    ) -> AudioClockStep {
        let render_event = if should_play {
            live_event_id
        } else {
            staged_event_id.or(live_event_id)
        };
        self.prepare_event(render_event);
        let Some(output) = self.output.as_mut() else {
            self.previous_playing = false;
            return AudioClockStep {
                delta_tick: None,
                output_fault: false,
            };
        };

        if should_play {
            if !self.previous_playing {
                output.reset_position();
                self.last_project_tick = 0;
            }
            let before = output.telemetry();
            let target_frames = u64::from(before.sample_rate) * READ_AHEAD_MILLISECONDS / 1_000;
            let missing_frames = target_frames.saturating_sub(before.queue_depth_frames);
            if missing_frames > 0 {
                let render = render_frames(
                    &mut self.sources,
                    missing_frames,
                    before.sample_rate,
                    before.channels,
                    &mut self.media_faults,
                );
                if let Some(samples) = render {
                    if let Err(error) = output.push_interleaved(&samples)
                        && !matches!(error, AudioError::QueueFull)
                    {
                        self.fault = error.to_string();
                    }
                }
            }
            output.set_playing(true);
        } else {
            output.set_playing(false);
        }

        let telemetry = output.telemetry();
        let output_fault = telemetry.stream_errors > 0 || !telemetry.online;
        let delta_tick = (should_play && !output_fault).then(|| {
            let delta = telemetry
                .project_tick
                .saturating_sub(self.last_project_tick);
            self.last_project_tick = telemetry.project_tick;
            delta
        });
        self.previous_playing = should_play && !output_fault;
        if output_fault {
            self.fault =
                "audio device stream failed; playback paused at the current playhead".into();
        }
        AudioClockStep {
            delta_tick,
            output_fault,
        }
    }

    fn prepare_event(&mut self, event_id: Option<Uuid>) {
        if self.prepared_event == event_id {
            return;
        }
        self.prepared_event = event_id;
        self.sources.clear();
        let Some(plans) = event_id.and_then(|id| self.event_plans.get(&id)) else {
            return;
        };
        for plan in plans {
            match spawn_read_ahead(plan.path.clone(), 32) {
                Ok(stream) => self.sources.push(ActiveSource {
                    plan: plan.clone(),
                    stream,
                    routed: VecDeque::new(),
                    ended: false,
                    faulted: false,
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
            self.media_ready,
            self.media_faults,
            &self.fault,
        )
    }
}

fn render_frames(
    sources: &mut [ActiveSource],
    frame_count: u64,
    sample_rate: u32,
    physical_channels: u16,
    media_faults: &mut u32,
) -> Option<Vec<f32>> {
    let frames = usize::try_from(frame_count).ok()?;
    let channels = usize::from(physical_channels);
    let sample_count = frames.checked_mul(channels)?;
    let mut output = vec![0.0_f32; sample_count];

    for source in sources {
        fill_source_queue(
            source,
            sample_rate,
            physical_channels,
            sample_count,
            media_faults,
        );
        for target in &mut output {
            if let Some(sample) = source.routed.pop_front() {
                *target += sample;
            }
        }
    }
    for sample in &mut output {
        *sample = sample.clamp(-1.0, 1.0);
    }
    Some(output)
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
            ReadAheadMessage::Block(block) => {
                let block = if block.sample_rate == sample_rate {
                    block
                } else {
                    match resample_planar_linear(&block, sample_rate) {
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
    media_ready: u32,
    media_faults: u32,
    fault: &str,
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
        media_ready,
        media_faults,
        fault: fault.into(),
    }
}
