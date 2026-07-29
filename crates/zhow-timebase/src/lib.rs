//! Exact project-time primitives shared by the editor and playback engine.

use std::ops::{Add, Sub};

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use thiserror::Error;

/// Canonical ZhowTime timeline rate. This exactly represents all initially
/// supported audio sample rates and video frame rates.
pub const PROJECT_TICKS_PER_SECOND: i64 = 70_560_000;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TimelineTick(i64);

impl TimelineTick {
    pub const ZERO: Self = Self(0);

    pub const fn new(value: i64) -> Self {
        Self(value)
    }

    pub const fn get(self) -> i64 {
        self.0
    }

    pub fn checked_add(self, rhs: Self) -> Option<Self> {
        self.0.checked_add(rhs.0).map(Self)
    }

    pub fn checked_sub(self, rhs: Self) -> Option<Self> {
        self.0.checked_sub(rhs.0).map(Self)
    }
}

impl Serialize for TimelineTick {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(&self.0.to_string())
    }
}

impl<'de> Deserialize<'de> for TimelineTick {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: Deserializer<'de>,
    {
        let value = String::deserialize(deserializer)?;
        value
            .parse::<i64>()
            .map(Self)
            .map_err(serde::de::Error::custom)
    }
}

impl Add for TimelineTick {
    type Output = Self;

    fn add(self, rhs: Self) -> Self::Output {
        Self(self.0 + rhs.0)
    }
}

impl Sub for TimelineTick {
    type Output = Self;

    fn sub(self, rhs: Self) -> Self::Output {
        Self(self.0 - rhs.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRate {
    pub numerator: u32,
    pub denominator: u32,
    pub drop_frame: bool,
}

impl FrameRate {
    pub fn new(numerator: u32, denominator: u32, drop_frame: bool) -> Result<Self, TimeError> {
        let supported = matches!(
            (numerator, denominator),
            (24_000, 1_000)
                | (25_000, 1_000)
                | (30_000, 1_001)
                | (30_000, 1_000)
                | (50_000, 1_000)
                | (60_000, 1_001)
                | (60_000, 1_000)
        );

        if !supported {
            return Err(TimeError::UnsupportedFrameRate {
                numerator,
                denominator,
            });
        }

        if drop_frame && !matches!((numerator, denominator), (30_000, 1_001) | (60_000, 1_001)) {
            return Err(TimeError::InvalidDropFrameRate);
        }

        Ok(Self {
            numerator,
            denominator,
            drop_frame,
        })
    }

    pub fn ticks_per_frame(self) -> i64 {
        let scaled = i128::from(PROJECT_TICKS_PER_SECOND) * i128::from(self.denominator);
        let numerator = i128::from(self.numerator);
        debug_assert_eq!(scaled % numerator, 0);
        (scaled / numerator) as i64
    }
}

pub fn ticks_per_sample(sample_rate: u32) -> Result<i64, TimeError> {
    if !matches!(sample_rate, 44_100 | 48_000 | 96_000) {
        return Err(TimeError::UnsupportedSampleRate(sample_rate));
    }

    Ok(PROJECT_TICKS_PER_SECOND / i64::from(sample_rate))
}

#[derive(Debug, Error, PartialEq, Eq)]
pub enum TimeError {
    #[error("unsupported frame rate {numerator}/{denominator}")]
    UnsupportedFrameRate { numerator: u32, denominator: u32 },
    #[error("drop-frame display is only valid for 30000/1001 or 60000/1001")]
    InvalidDropFrameRate,
    #[error("unsupported audio sample rate {0}")]
    UnsupportedSampleRate(u32),
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_rate_exactly_represents_supported_samples() {
        assert_eq!(ticks_per_sample(44_100), Ok(1_600));
        assert_eq!(ticks_per_sample(48_000), Ok(1_470));
        assert_eq!(ticks_per_sample(96_000), Ok(735));
    }

    #[test]
    fn canonical_rate_exactly_represents_fractional_video_frames() {
        let ntsc_2997 = FrameRate::new(30_000, 1_001, true).expect("valid rate");
        let ntsc_5994 = FrameRate::new(60_000, 1_001, true).expect("valid rate");

        assert_eq!(ntsc_2997.ticks_per_frame(), 2_354_352);
        assert_eq!(ntsc_5994.ticks_per_frame(), 1_177_176);
    }

    #[test]
    fn rejects_drop_frame_for_integer_rate() {
        assert_eq!(
            FrameRate::new(30_000, 1_000, true),
            Err(TimeError::InvalidDropFrameRate)
        );
    }

    #[test]
    fn checked_tick_math_does_not_overflow() {
        assert_eq!(
            TimelineTick::new(i64::MAX).checked_add(TimelineTick::new(1)),
            None
        );
        assert_eq!(
            TimelineTick::new(10).checked_sub(TimelineTick::new(4)),
            Some(TimelineTick::new(6))
        );
    }
}
