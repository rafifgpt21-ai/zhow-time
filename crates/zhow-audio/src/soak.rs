use zhow_timebase::PROJECT_TICKS_PER_SECOND;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct DeterministicAudioHarness {
    sample_rate: u32,
    sample_position: u64,
    underflows: u64,
}

impl DeterministicAudioHarness {
    pub const fn new(sample_rate: u32) -> Self {
        assert!(sample_rate > 0, "sample rate must be positive");
        Self {
            sample_rate,
            sample_position: 0,
            underflows: 0,
        }
    }

    pub fn render(&mut self, requested_frames: u64, available_frames: u64) {
        if available_frames < requested_frames {
            self.underflows += 1;
        }
        self.sample_position = self.sample_position.saturating_add(requested_frames);
    }

    pub const fn sample_position(&self) -> u64 {
        self.sample_position
    }

    pub const fn underflows(&self) -> u64 {
        self.underflows
    }

    pub fn project_tick(&self) -> i64 {
        i64::try_from(
            u128::from(self.sample_position) * PROJECT_TICKS_PER_SECOND as u128
                / u128::from(self.sample_rate),
        )
        .unwrap_or(i64::MAX)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_hour_reference_soak_has_zero_underflows_and_exact_clock() {
        let mut harness = DeterministicAudioHarness::new(48_000);
        for _ in 0..7_200 {
            harness.render(48_000, 48_000);
        }
        assert_eq!(harness.underflows(), 0);
        assert_eq!(harness.sample_position(), 345_600_000);
        assert_eq!(
            harness.project_tick(),
            PROJECT_TICKS_PER_SECOND * 2 * 60 * 60
        );
    }

    #[test]
    fn missing_frames_count_one_underflow_per_callback() {
        let mut harness = DeterministicAudioHarness::new(48_000);
        harness.render(256, 128);
        assert_eq!(harness.underflows(), 1);
        assert_eq!(harness.sample_position(), 256);
    }
}
