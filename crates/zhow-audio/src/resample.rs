use crate::{AudioBlock, AudioError};

pub fn resample_planar_linear(
    input: &AudioBlock,
    target_sample_rate: u32,
) -> Result<AudioBlock, AudioError> {
    if input.sample_rate == 0
        || target_sample_rate == 0
        || input.frame_count == 0
        || input.channels.is_empty()
        || input
            .channels
            .iter()
            .any(|channel| channel.len() < input.frame_count)
    {
        return Err(AudioError::Media(
            "resampling requires valid rates and complete, non-empty channels".into(),
        ));
    }
    if input.sample_rate == target_sample_rate {
        return Ok(input.clone());
    }
    let output_frames = ((input.frame_count as u128 * u128::from(target_sample_rate))
        .div_ceil(u128::from(input.sample_rate)))
    .try_into()
    .map_err(|_| AudioError::Media("resampled block is too large".into()))?;
    let mut channels = vec![vec![0.0; output_frames]; input.channels.len()];
    for (output_channel, input_channel) in channels.iter_mut().zip(&input.channels) {
        for (output_frame, sample) in output_channel.iter_mut().enumerate() {
            let source_position =
                output_frame as f64 * f64::from(input.sample_rate) / f64::from(target_sample_rate);
            let left = (source_position.floor() as usize).min(input.frame_count.saturating_sub(1));
            let right = (left + 1).min(input.frame_count.saturating_sub(1));
            let fraction = (source_position - left as f64) as f32;
            *sample = input_channel[left] * (1.0 - fraction) + input_channel[right] * fraction;
        }
    }
    Ok(AudioBlock {
        sample_rate: target_sample_rate,
        channels,
        frame_count: output_frames,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampling_occurs_outside_the_callback_with_stable_channel_count() {
        let input = AudioBlock {
            sample_rate: 2,
            channels: vec![vec![0.0, 1.0]],
            frame_count: 2,
        };
        let output = resample_planar_linear(&input, 4).expect("resample");
        assert_eq!(output.sample_rate, 4);
        assert_eq!(output.frame_count, 4);
        assert_eq!(output.channels[0], vec![0.0, 0.5, 1.0, 1.0]);
    }
}
