use crate::VideoError;

/// Applies the only video envelope supported by the live playout model.
/// Composition, transforms, and blend modes intentionally do not exist here:
/// one decoded stream is presented directly to one physical output target.
pub fn linear_fade_opacity(
    elapsed_tick: i64,
    duration_tick: i64,
    fade_in_tick: i64,
    fade_out_tick: i64,
) -> f32 {
    let elapsed = elapsed_tick.clamp(0, duration_tick.max(0));
    let fade_in = if fade_in_tick <= 0 {
        1.0
    } else {
        (elapsed as f64 / fade_in_tick as f64).clamp(0.0, 1.0)
    };
    let fade_out = if fade_out_tick <= 0 {
        1.0
    } else {
        let remaining = duration_tick.saturating_sub(elapsed);
        (remaining as f64 / fade_out_tick as f64).clamp(0.0, 1.0)
    };
    (fade_in * fade_out) as f32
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

    pub fn render(&mut self, rgba: &[u8], opacity: f32) -> Result<&[u8], VideoError> {
        if rgba.len() != self.pixels.len()
            || !opacity.is_finite()
            || !(0.0..=1.0).contains(&opacity)
        {
            return Err(VideoError::Composition(
                "frame size or opacity is invalid".into(),
            ));
        }
        for (destination, source) in self.pixels.chunks_exact_mut(4).zip(rgba.chunks_exact(4)) {
            destination[..3].copy_from_slice(&source[..3]);
            destination[3] = (f32::from(source[3]) * opacity).round() as u8;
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
    fn passes_through_one_frame_without_layer_blending() {
        let mut compositor = Compositor::new(1, 1).expect("canvas");
        let output = compositor.render(&[100, 20, 5, 255], 0.5).expect("frame");
        assert_eq!(output, &[100, 20, 5, 128]);
    }

    #[test]
    fn evaluates_linear_fades_from_integer_ticks() {
        assert_eq!(linear_fade_opacity(0, 100, 20, 20), 0.0);
        assert_eq!(linear_fade_opacity(50, 100, 20, 20), 1.0);
        assert_eq!(linear_fade_opacity(90, 100, 20, 20), 0.5);
    }
}
