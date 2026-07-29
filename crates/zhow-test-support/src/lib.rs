//! Deterministic clocks and simulated device descriptions for tests and Phase 0.

use serde::{Deserialize, Serialize};

pub use zhow_scheduler::ManualClock;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatedDevice {
    pub id: String,
    pub kind: DeviceKind,
    pub name: String,
    pub online: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceKind {
    Audio,
    Video,
    Dmx,
    Control,
}

pub fn phase_zero_devices() -> Vec<SimulatedDevice> {
    vec![
        SimulatedDevice {
            id: "sim-audio".into(),
            kind: DeviceKind::Audio,
            name: "Simulated 16-channel audio".into(),
            online: true,
            detail: "48 kHz · 256 sample buffer".into(),
        },
        SimulatedDevice {
            id: "sim-video".into(),
            kind: DeviceKind::Video,
            name: "Simulated stage output".into(),
            online: true,
            detail: "3840 × 2160 · 60 fps".into(),
        },
        SimulatedDevice {
            id: "sim-dmx".into(),
            kind: DeviceKind::Dmx,
            name: "Simulated DMX node".into(),
            online: true,
            detail: "16 universes · 44 Hz".into(),
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn phase_zero_devices_are_ready() {
        let devices = phase_zero_devices();
        assert_eq!(devices.len(), 3);
        assert!(devices.iter().all(|device| device.online));
    }
}

