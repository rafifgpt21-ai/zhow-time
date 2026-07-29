use crate::AudioError;

pub const MAX_LOGICAL_CHANNELS: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub struct RoutingMatrix {
    logical_channels: usize,
    physical_channels: usize,
    coefficients: Vec<f32>,
}

impl RoutingMatrix {
    pub fn new(logical_channels: usize, physical_channels: usize) -> Result<Self, AudioError> {
        if logical_channels == 0
            || logical_channels > MAX_LOGICAL_CHANNELS
            || physical_channels == 0
            || physical_channels > MAX_LOGICAL_CHANNELS
        {
            return Err(AudioError::Routing(format!(
                "channel counts must be between 1 and {MAX_LOGICAL_CHANNELS}",
            )));
        }
        Ok(Self {
            logical_channels,
            physical_channels,
            coefficients: vec![0.0; logical_channels * physical_channels],
        })
    }

    pub fn identity(channels: usize) -> Result<Self, AudioError> {
        let mut matrix = Self::new(channels, channels)?;
        for channel in 0..channels {
            matrix.set(channel, channel, 1.0)?;
        }
        Ok(matrix)
    }

    pub const fn logical_channels(&self) -> usize {
        self.logical_channels
    }

    pub const fn physical_channels(&self) -> usize {
        self.physical_channels
    }

    pub fn set(
        &mut self,
        logical_channel: usize,
        physical_channel: usize,
        coefficient: f32,
    ) -> Result<(), AudioError> {
        if logical_channel >= self.logical_channels || physical_channel >= self.physical_channels {
            return Err(AudioError::Routing("route index is out of bounds".into()));
        }
        if !coefficient.is_finite() || !(-4.0..=4.0).contains(&coefficient) {
            return Err(AudioError::Routing(
                "route coefficient must be finite and between -4 and 4".into(),
            ));
        }
        self.coefficients[logical_channel * self.physical_channels + physical_channel] =
            coefficient;
        Ok(())
    }

    pub fn get(&self, logical_channel: usize, physical_channel: usize) -> Option<f32> {
        (logical_channel < self.logical_channels && physical_channel < self.physical_channels)
            .then(|| self.coefficients[logical_channel * self.physical_channels + physical_channel])
    }

    pub fn route_planar(
        &self,
        logical: &[Vec<f32>],
        output: &mut [f32],
        frame_count: usize,
    ) -> Result<(), AudioError> {
        if logical.len() != self.logical_channels
            || logical.iter().any(|channel| channel.len() < frame_count)
            || output.len() < frame_count * self.physical_channels
        {
            return Err(AudioError::Routing(
                "source or destination buffer shape does not match the matrix".into(),
            ));
        }

        output[..frame_count * self.physical_channels].fill(0.0);
        for (logical_channel, source) in logical.iter().enumerate() {
            let routes = &self.coefficients[logical_channel * self.physical_channels
                ..(logical_channel + 1) * self.physical_channels];
            for (frame, sample) in source.iter().take(frame_count).enumerate() {
                for (physical_channel, coefficient) in routes.iter().enumerate() {
                    output[frame * self.physical_channels + physical_channel] +=
                        sample * coefficient;
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matrix_routes_and_sums_logical_channels() {
        let mut matrix = RoutingMatrix::new(2, 2).expect("matrix");
        matrix.set(0, 0, 1.0).expect("route");
        matrix.set(1, 0, 0.5).expect("route");
        matrix.set(1, 1, 1.0).expect("route");
        let input = vec![vec![0.5, 0.25], vec![0.2, -0.2]];
        let mut output = vec![0.0; 4];

        matrix
            .route_planar(&input, &mut output, 2)
            .expect("route buffers");

        assert_eq!(output, vec![0.6, 0.2, 0.15, -0.2]);
    }

    #[test]
    fn matrix_rejects_more_than_64_logical_channels() {
        assert!(RoutingMatrix::new(65, 2).is_err());
    }
}
