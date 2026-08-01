use std::collections::HashMap;
use std::path::{Path, PathBuf};

use uuid::Uuid;
use zhow_domain::{AssetKind, TrackKind, ZhowProject};
use zhow_project::{AssetResolution, scan_assets};
use zhow_protocol::v1::{VideoOutputStatus, VideoStatus};
use zhow_timebase::TimelineTick;
use zhow_video::{
    DecodeMessage, FrameDecision, FrameScheduler, GpuFrameTexture, GpuVideoBackend, VideoBackend,
    VideoDecodeStream, linear_fade_opacity, spawn_video_decode,
};

const DECODE_QUEUE_FRAMES: usize = 12;
const SCHEDULER_QUEUE_FRAMES: usize = 12;
const MAX_DRAIN_PER_STEP: usize = 8;

pub struct VideoController {
    backend: VideoBackend,
    event_plans: HashMap<Uuid, Vec<VideoSourcePlan>>,
    prepared_event: Option<Uuid>,
    sources: Vec<ActiveVideoSource>,
    media_ready: u32,
    media_faults: u32,
    decode_errors: u64,
    presented_frames: u64,
    dropped_frames: u64,
    late_frames: u64,
    preview: Option<PreviewIdentity>,
    fault: String,
    playing: bool,
    gpu: Option<GpuVideoBackend>,
    preview_texture: Option<GpuFrameTexture>,
    gpu_upload_errors: u64,
}

#[derive(Clone)]
struct VideoSourcePlan {
    path: PathBuf,
    output_target_id: String,
    start_tick: i64,
    duration_tick: i64,
    source_in_tick: i64,
    playback_rate: f32,
    fade_in_tick: i64,
    fade_out_tick: i64,
}

struct ActiveVideoSource {
    plan: VideoSourcePlan,
    decoder: VideoDecodeStream,
    scheduler: FrameScheduler,
    ended: bool,
    has_preroll: bool,
}

struct PreviewIdentity {
    frame_number: u64,
    pts_tick: i64,
    width: u32,
    height: u32,
}

impl VideoController {
    pub fn new() -> Self {
        let gpu = GpuVideoBackend::initialize().ok();
        Self {
            backend: VideoBackend::detect(),
            event_plans: HashMap::new(),
            prepared_event: None,
            sources: Vec::new(),
            media_ready: 0,
            media_faults: 0,
            decode_errors: 0,
            presented_frames: 0,
            dropped_frames: 0,
            late_frames: 0,
            preview: None,
            fault: String::new(),
            playing: false,
            gpu,
            preview_texture: None,
            gpu_upload_errors: 0,
        }
    }

    pub fn load_project(&mut self, project: &ZhowProject, project_path: &str) {
        self.event_plans.clear();
        self.prepared_event = None;
        self.sources.clear();
        self.media_ready = 0;
        self.media_faults = 0;
        self.decode_errors = 0;
        self.preview = None;
        self.preview_texture = None;
        self.gpu_upload_errors = 0;
        self.fault.clear();
        self.backend = VideoBackend::detect();

        if project_path.is_empty() {
            self.media_faults = project
                .assets
                .iter()
                .filter(|asset| matches!(asset.kind, AssetKind::Video))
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
            .filter(|asset| matches!(asset.kind, AssetKind::Video))
        {
            let ready = self.backend.available
                && resolutions
                    .get(&asset.id)
                    .is_some_and(|resolution| matches!(resolution, AssetResolution::Ready(_)));
            if ready {
                self.media_ready = self.media_ready.saturating_add(1);
            } else {
                self.media_faults = self.media_faults.saturating_add(1);
            }
        }
        if !self.backend.available
            && project
                .assets
                .iter()
                .any(|asset| matches!(asset.kind, AssetKind::Video))
        {
            self.fault = format!(
                "FFmpeg is required beside zhow-engine.exe or on PATH: {}",
                self.backend.detail
            );
        }

        for event in project
            .event_groups
            .iter()
            .flat_map(|group| group.events.iter())
        {
            let plans = event
                .tracks
                .iter()
                .filter(|track| {
                    track.kind == TrackKind::Video
                        && track.enabled.unwrap_or(true)
                        && !track.muted.unwrap_or(false)
                })
                .flat_map(|track| {
                    let output_target_id = track
                        .video
                        .as_ref()
                        .map(|video| video.output_target_id.clone())
                        .unwrap_or_else(|| "unassigned".into());
                    track
                        .clips
                        .iter()
                        .map(move |clip| (clip, output_target_id.clone()))
                })
                .filter_map(|(clip, output_target_id)| {
                    let path = match resolutions.get(&clip.asset_id)? {
                        AssetResolution::Ready(path) => path.clone(),
                        AssetResolution::Missing => return None,
                    };
                    Some(VideoSourcePlan {
                        path,
                        output_target_id,
                        start_tick: clip.start_tick.get(),
                        duration_tick: clip.duration_tick.get(),
                        source_in_tick: clip.source_in_tick.get(),
                        playback_rate: clip.playback_rate,
                        fade_in_tick: clip.fade_in_tick.get(),
                        fade_out_tick: clip.fade_out_tick.get(),
                    })
                })
                .collect::<Vec<_>>();
            if !plans.is_empty() {
                self.event_plans.insert(event.id, plans);
            }
        }
    }

    pub fn sync(
        &mut self,
        live_event_id: Option<Uuid>,
        staged_event_id: Option<Uuid>,
        event_tick: i64,
        should_play: bool,
    ) {
        let render_event = if should_play {
            live_event_id
        } else {
            staged_event_id.or(live_event_id)
        };
        self.prepare_event(render_event);
        self.playing = should_play;

        for source in &mut self.sources {
            let queued = source.scheduler.stats().queued_frames;
            let drain_limit = if should_play {
                MAX_DRAIN_PER_STEP
            } else {
                3_usize.saturating_sub(queued)
            };
            for _ in 0..drain_limit {
                match source.decoder.try_recv() {
                    Ok(Some(DecodeMessage::Frame(mut frame))) => {
                        let mapped = source.start_tick().saturating_add(
                            (frame.pts_tick.get() as f64 / f64::from(source.plan.playback_rate))
                                .round() as i64,
                        );
                        if mapped
                            >= source
                                .start_tick()
                                .saturating_add(source.plan.duration_tick)
                        {
                            source.ended = true;
                            break;
                        }
                        frame.pts_tick = TimelineTick::new(mapped);
                        source.has_preroll = true;
                        let _ = source.scheduler.push(frame);
                    }
                    Ok(Some(DecodeMessage::EndOfStream)) => {
                        source.ended = true;
                        break;
                    }
                    Ok(Some(DecodeMessage::Fault(error))) => {
                        source.ended = true;
                        self.decode_errors = self.decode_errors.saturating_add(1);
                        self.fault = error;
                        break;
                    }
                    Ok(None) => break,
                    Err(error) => {
                        source.ended = true;
                        self.decode_errors = self.decode_errors.saturating_add(1);
                        self.fault = error.to_string();
                        break;
                    }
                }
            }
            if should_play
                && let FrameDecision::Present(frame) =
                    source.scheduler.present_due(TimelineTick::new(event_tick))
            {
                let elapsed_tick = event_tick.saturating_sub(source.plan.start_tick);
                let opacity = linear_fade_opacity(
                    elapsed_tick,
                    source.plan.duration_tick,
                    source.plan.fade_in_tick,
                    source.plan.fade_out_tick,
                );
                if let Some(gpu) = &self.gpu {
                    match gpu.upload_rgb24_with_opacity(&frame, opacity) {
                        Ok(texture) => self.preview_texture = Some(texture),
                        Err(error) => {
                            self.gpu_upload_errors = self.gpu_upload_errors.saturating_add(1);
                            self.fault = error.to_string();
                        }
                    }
                }
                self.preview = Some(PreviewIdentity {
                    frame_number: frame.frame_number,
                    pts_tick: frame.pts_tick.get(),
                    width: frame.width,
                    height: frame.height,
                });
            }
        }
        self.update_scheduler_totals();
    }

    pub fn status(&self) -> VideoStatus {
        let queued_frames = self
            .sources
            .iter()
            .map(|source| source.scheduler.stats().queued_frames as u64)
            .sum();
        let preview = self.preview.as_ref();
        let mut output_stats = HashMap::<String, (u64, u64)>::new();
        for source in &self.sources {
            let stats = source.scheduler.stats();
            let entry = output_stats
                .entry(source.plan.output_target_id.clone())
                .or_default();
            entry.0 = entry.0.saturating_add(stats.presented_frames);
            entry.1 = entry
                .1
                .saturating_add(stats.dropped_frames.saturating_add(stats.rejected_frames));
        }
        VideoStatus {
            backend: if self.backend.available {
                self.gpu.as_ref().map_or_else(
                    || format!("{} · GPU unavailable", self.backend.version),
                    |gpu| format!("{} · {}", self.backend.version, gpu.adapter_name()),
                )
            } else {
                "FFmpeg unavailable".into()
            },
            decoder_available: self.backend.available,
            output_online: self.backend.available && self.gpu.is_some(),
            output_name: "Engine preview compositor".into(),
            playing: self.playing,
            pre_roll_ready: self.sources.is_empty()
                || self
                    .sources
                    .iter()
                    .all(|source| source.has_preroll || source.ended),
            queued_frames,
            presented_frames: self.presented_frames,
            dropped_frames: self.dropped_frames,
            late_frames: self.late_frames,
            decode_errors: self.decode_errors,
            media_ready: self.media_ready,
            media_faults: self.media_faults,
            preview_frame_number: preview.map_or(0, |frame| frame.frame_number),
            preview_pts_tick: preview.map_or(0, |frame| frame.pts_tick),
            preview_width: preview.map_or(0, |frame| frame.width),
            preview_height: preview.map_or(0, |frame| frame.height),
            fault: self.fault.clone(),
            gpu_upload_errors: self.gpu_upload_errors,
            outputs: output_stats
                .into_iter()
                .map(
                    |(output_target_id, (presented_frames, dropped_frames))| VideoOutputStatus {
                        output_target_id: output_target_id.clone(),
                        output_name: format!("Direct output {output_target_id}"),
                        online: self.backend.available && self.gpu.is_some(),
                        presented_frames,
                        dropped_frames,
                    },
                )
                .collect(),
        }
    }

    fn prepare_event(&mut self, event_id: Option<Uuid>) {
        if self.prepared_event == event_id {
            return;
        }
        self.prepared_event = event_id;
        self.sources.clear();
        self.preview = None;
        let Some(plans) = event_id.and_then(|id| self.event_plans.get(&id)) else {
            return;
        };
        if !self.backend.available {
            return;
        }
        for plan in plans {
            match spawn_video_decode(
                plan.path.clone(),
                TimelineTick::new(plan.source_in_tick),
                DECODE_QUEUE_FRAMES,
            ) {
                Ok(decoder) => self.sources.push(ActiveVideoSource {
                    plan: plan.clone(),
                    decoder,
                    scheduler: FrameScheduler::new(
                        SCHEDULER_QUEUE_FRAMES,
                        TimelineTick::new(2_352_000),
                    ),
                    ended: false,
                    has_preroll: false,
                }),
                Err(error) => {
                    self.decode_errors = self.decode_errors.saturating_add(1);
                    self.fault = error.to_string();
                }
            }
        }
    }

    fn update_scheduler_totals(&mut self) {
        self.presented_frames = self
            .sources
            .iter()
            .map(|source| source.scheduler.stats().presented_frames)
            .sum();
        self.dropped_frames = self
            .sources
            .iter()
            .map(|source| {
                let stats = source.scheduler.stats();
                stats.dropped_frames.saturating_add(stats.rejected_frames)
            })
            .sum();
        self.late_frames = self
            .sources
            .iter()
            .map(|source| source.scheduler.stats().late_frames)
            .sum();
    }
}

impl ActiveVideoSource {
    fn start_tick(&self) -> i64 {
        self.plan.start_tick
    }
}
