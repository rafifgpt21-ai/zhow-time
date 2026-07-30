use serde::{Deserialize, Serialize};

use crate::VideoError;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlendMode {
    Normal,
    Add,
    Multiply,
    Screen,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedPoint {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerPin {
    pub top_left: NormalizedPoint,
    pub top_right: NormalizedPoint,
    pub bottom_right: NormalizedPoint,
    pub bottom_left: NormalizedPoint,
}

impl Default for CornerPin {
    fn default() -> Self {
        Self {
            top_left: NormalizedPoint { x: 0.0, y: 0.0 },
            top_right: NormalizedPoint { x: 1.0, y: 0.0 },
            bottom_right: NormalizedPoint { x: 1.0, y: 1.0 },
            bottom_left: NormalizedPoint { x: 0.0, y: 1.0 },
        }
    }
}

impl CornerPin {
    pub fn validate(self) -> Result<(), VideoError> {
        let points = [
            self.top_left,
            self.top_right,
            self.bottom_right,
            self.bottom_left,
        ];
        if points
            .iter()
            .any(|point| !point.x.is_finite() || !point.y.is_finite())
        {
            return Err(VideoError::Composition(
                "corner-pin points must be finite".into(),
            ));
        }
        let mut sign = 0.0_f32;
        for index in 0..4 {
            let a = points[index];
            let b = points[(index + 1) % 4];
            let c = points[(index + 2) % 4];
            let cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
            if cross.abs() < f32::EPSILON {
                return Err(VideoError::Composition(
                    "corner-pin quad must have a non-zero area".into(),
                ));
            }
            if sign == 0.0 {
                sign = cross.signum();
            } else if cross.signum() != sign {
                return Err(VideoError::Composition(
                    "corner-pin quad must be convex and non-self-intersecting".into(),
                ));
            }
        }
        Ok(())
    }
}

pub struct Layer<'a> {
    pub rgba: &'a [u8],
    pub opacity: f32,
    pub blend_mode: BlendMode,
}

pub struct Compositor {
    width: u32,
    height: u32,
    pixels: Vec<u8>,
}

impl Compositor {
    pub fn new(width: u32, height: u32) -> Result<Self, VideoError> {
        let length = usize::try_from(width)
            .ok()
            .and_then(|width| {
                usize::try_from(height)
                    .ok()
                    .and_then(|height| width.checked_mul(height))
            })
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or_else(|| VideoError::Composition("canvas is too large".into()))?;
        if width == 0 || height == 0 {
            return Err(VideoError::Composition(
                "canvas dimensions must be positive".into(),
            ));
        }
        Ok(Self {
            width,
            height,
            pixels: vec![0; length],
        })
    }

    pub fn compose(&mut self, layers: &[Layer<'_>]) -> Result<&[u8], VideoError> {
        self.pixels.fill(0);
        for layer in layers {
            if layer.rgba.len() != self.pixels.len()
                || !layer.opacity.is_finite()
                || !(0.0..=1.0).contains(&layer.opacity)
            {
                return Err(VideoError::Composition(
                    "layer size or opacity is invalid".into(),
                ));
            }
            for (destination, source) in self
                .pixels
                .chunks_exact_mut(4)
                .zip(layer.rgba.chunks_exact(4))
            {
                let alpha = (f32::from(source[3]) / 255.0) * layer.opacity;
                for channel in 0..3 {
                    let base = f32::from(destination[channel]) / 255.0;
                    let top = f32::from(source[channel]) / 255.0;
                    let blended = match layer.blend_mode {
                        BlendMode::Normal => top,
                        BlendMode::Add => (base + top).min(1.0),
                        BlendMode::Multiply => base * top,
                        BlendMode::Screen => 1.0 - (1.0 - base) * (1.0 - top),
                    };
                    destination[channel] =
                        ((base * (1.0 - alpha) + blended * alpha) * 255.0).round() as u8;
                }
                destination[3] = 255;
            }
        }
        Ok(&self.pixels)
    }

    pub fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn alpha_blends_layers_deterministically() {
        let mut compositor = Compositor::new(1, 1).expect("canvas");
        let output = compositor
            .compose(&[
                Layer {
                    rgba: &[100, 0, 0, 255],
                    opacity: 1.0,
                    blend_mode: BlendMode::Normal,
                },
                Layer {
                    rgba: &[0, 100, 0, 255],
                    opacity: 0.5,
                    blend_mode: BlendMode::Normal,
                },
            ])
            .expect("composition");
        assert_eq!(output, &[50, 50, 0, 255]);
    }

    #[test]
    fn rejects_folded_corner_mapping() {
        let mapping = CornerPin {
            bottom_right: NormalizedPoint { x: -1.0, y: 0.5 },
            ..CornerPin::default()
        };
        assert!(mapping.validate().is_err());
    }
}
