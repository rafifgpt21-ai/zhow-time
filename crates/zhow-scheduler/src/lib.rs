//! Scheduler primitives that remain independent from device adapters.

mod playback;

use std::sync::atomic::{AtomicI64, Ordering};
use std::time::Instant;

pub use playback::{
    CommandOutcome, PlaybackCommand, PlaybackCommandKind, PlaybackMachine, PlaybackMode,
    PlaybackSnapshot, TransportState,
};
use zhow_timebase::{PROJECT_TICKS_PER_SECOND, TimelineTick};

pub trait Clock: Send + Sync {
    fn now(&self) -> TimelineTick;
}

#[derive(Debug)]
pub struct ManualClock {
    tick: AtomicI64,
}

impl ManualClock {
    pub const fn new(tick: TimelineTick) -> Self {
        Self {
            tick: AtomicI64::new(tick.get()),
        }
    }

    pub fn set(&self, tick: TimelineTick) {
        self.tick.store(tick.get(), Ordering::Release);
    }

    pub fn advance(&self, amount: TimelineTick) -> TimelineTick {
        let previous = self.tick.fetch_add(amount.get(), Ordering::AcqRel);
        TimelineTick::new(previous + amount.get())
    }
}

impl Clock for ManualClock {
    fn now(&self) -> TimelineTick {
        TimelineTick::new(self.tick.load(Ordering::Acquire))
    }
}

#[derive(Debug)]
pub struct MonotonicClock {
    started_at: Instant,
}

impl Default for MonotonicClock {
    fn default() -> Self {
        Self::new()
    }
}

impl MonotonicClock {
    pub fn new() -> Self {
        Self {
            started_at: Instant::now(),
        }
    }
}

impl Clock for MonotonicClock {
    fn now(&self) -> TimelineTick {
        let elapsed_nanos = self.started_at.elapsed().as_nanos();
        let ticks =
            elapsed_nanos.saturating_mul(PROJECT_TICKS_PER_SECOND as u128) / 1_000_000_000_u128;
        TimelineTick::new(i64::try_from(ticks).unwrap_or(i64::MAX))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_clock_advances_deterministically() {
        let clock = ManualClock::new(TimelineTick::ZERO);
        assert_eq!(
            clock.advance(TimelineTick::new(17_640_000)).get(),
            17_640_000
        );
        assert_eq!(clock.now().get(), 17_640_000);
    }
}
