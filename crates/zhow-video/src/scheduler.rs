use std::collections::VecDeque;

use zhow_timebase::TimelineTick;

use crate::VideoFrame;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FrameSchedulerStats {
    pub queued_frames: usize,
    pub presented_frames: u64,
    pub dropped_frames: u64,
    pub late_frames: u64,
    pub rejected_frames: u64,
}

#[derive(Debug, PartialEq)]
pub enum FrameDecision {
    Hold,
    Present(VideoFrame),
}

pub struct FrameScheduler {
    capacity: usize,
    late_threshold_tick: TimelineTick,
    frames: VecDeque<VideoFrame>,
    stats: FrameSchedulerStats,
}

impl FrameScheduler {
    pub fn new(capacity: usize, late_threshold_tick: TimelineTick) -> Self {
        Self {
            capacity: capacity.max(1),
            late_threshold_tick,
            frames: VecDeque::with_capacity(capacity.max(1)),
            stats: FrameSchedulerStats::default(),
        }
    }

    pub fn push(&mut self, frame: VideoFrame) -> bool {
        if self.frames.len() >= self.capacity
            || self
                .frames
                .back()
                .is_some_and(|queued| frame.pts_tick < queued.pts_tick)
        {
            self.stats.rejected_frames = self.stats.rejected_frames.saturating_add(1);
            return false;
        }
        self.frames.push_back(frame);
        self.stats.queued_frames = self.frames.len();
        true
    }

    pub fn present_due(&mut self, master_tick: TimelineTick) -> FrameDecision {
        let mut selected = None;
        while self
            .frames
            .front()
            .is_some_and(|frame| frame.pts_tick <= master_tick)
        {
            if selected
                .replace(self.frames.pop_front().expect("front exists"))
                .is_some()
            {
                self.stats.dropped_frames = self.stats.dropped_frames.saturating_add(1);
            }
        }
        self.stats.queued_frames = self.frames.len();
        let Some(frame) = selected else {
            return FrameDecision::Hold;
        };
        if master_tick
            .checked_sub(frame.pts_tick)
            .is_some_and(|lateness| lateness > self.late_threshold_tick)
        {
            self.stats.late_frames = self.stats.late_frames.saturating_add(1);
        }
        self.stats.presented_frames = self.stats.presented_frames.saturating_add(1);
        FrameDecision::Present(frame)
    }

    pub fn clear(&mut self) {
        self.frames.clear();
        self.stats.queued_frames = 0;
    }

    pub fn stats(&self) -> FrameSchedulerStats {
        self.stats
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(pts: i64, id: u64) -> VideoFrame {
        VideoFrame {
            pts_tick: TimelineTick::new(pts),
            width: 1,
            height: 1,
            rgb24: vec![0, 0, 0],
            frame_number: id,
        }
    }

    #[test]
    fn presents_newest_due_frame_and_drops_stale_frames() {
        let mut scheduler = FrameScheduler::new(4, TimelineTick::new(5));
        assert!(scheduler.push(frame(10, 1)));
        assert!(scheduler.push(frame(20, 2)));
        assert!(scheduler.push(frame(30, 3)));
        let FrameDecision::Present(output) = scheduler.present_due(TimelineTick::new(25)) else {
            panic!("a frame should be due");
        };
        assert_eq!(output.frame_number, 2);
        assert_eq!(scheduler.stats().dropped_frames, 1);
        assert_eq!(scheduler.stats().queued_frames, 1);
    }

    #[test]
    fn bounded_queue_rejects_overload_without_blocking() {
        let mut scheduler = FrameScheduler::new(2, TimelineTick::new(1));
        assert!(scheduler.push(frame(1, 1)));
        assert!(scheduler.push(frame(2, 2)));
        assert!(!scheduler.push(frame(3, 3)));
        assert_eq!(scheduler.stats().rejected_frames, 1);
    }

    #[test]
    fn four_k_overload_drops_video_but_preserves_master_tick_decisions() {
        let frame_tick = 1_176_000;
        let mut scheduler = FrameScheduler::new(240, TimelineTick::new(frame_tick));
        for index in 0..120 {
            assert!(scheduler.push(frame(index * frame_tick, index as u64)));
        }
        let decision = scheduler.present_due(TimelineTick::new(90 * frame_tick));
        assert!(matches!(decision, FrameDecision::Present(_)));
        assert_eq!(scheduler.stats().presented_frames, 1);
        assert_eq!(scheduler.stats().dropped_frames, 90);
    }
}
