use wgpu::util::{DeviceExt, TextureDataOrder};

use crate::{VideoError, VideoFrame};

pub struct GpuVideoBackend {
    device: wgpu::Device,
    queue: wgpu::Queue,
    adapter_name: String,
}

pub struct GpuFrameTexture {
    pub texture: wgpu::Texture,
    pub width: u32,
    pub height: u32,
    pub frame_number: u64,
}

impl GpuVideoBackend {
    pub fn initialize() -> Result<Self, VideoError> {
        pollster::block_on(Self::initialize_async())
    }

    async fn initialize_async() -> Result<Self, VideoError> {
        let instance = wgpu::Instance::default();
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                force_fallback_adapter: false,
                compatible_surface: None,
            })
            .await
            .map_err(|error| VideoError::Gpu(error.to_string()))?;
        let adapter_name = adapter.get_info().name;
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("ZhowTime video device"),
                ..Default::default()
            })
            .await
            .map_err(|error| VideoError::Gpu(error.to_string()))?;
        Ok(Self {
            device,
            queue,
            adapter_name,
        })
    }

    pub fn adapter_name(&self) -> &str {
        &self.adapter_name
    }

    pub fn upload_rgb24(&self, frame: &VideoFrame) -> Result<GpuFrameTexture, VideoError> {
        self.upload_rgb24_with_opacity(frame, 1.0)
    }

    pub fn upload_rgb24_with_opacity(
        &self,
        frame: &VideoFrame,
        opacity: f32,
    ) -> Result<GpuFrameTexture, VideoError> {
        frame.validate()?;
        if !opacity.is_finite() || !(0.0..=1.0).contains(&opacity) {
            return Err(VideoError::InvalidFrame);
        }
        let pixel_count = usize::try_from(frame.width)
            .ok()
            .and_then(|width| {
                usize::try_from(frame.height)
                    .ok()
                    .and_then(|height| width.checked_mul(height))
            })
            .ok_or(VideoError::InvalidFrame)?;
        let mut rgba =
            Vec::with_capacity(pixel_count.checked_mul(4).ok_or(VideoError::InvalidFrame)?);
        for pixel in frame.rgb24.chunks_exact(3) {
            rgba.extend_from_slice(&[
                pixel[0],
                pixel[1],
                pixel[2],
                (255.0 * opacity).round() as u8,
            ]);
        }
        let texture = self.device.create_texture_with_data(
            &self.queue,
            &wgpu::TextureDescriptor {
                label: Some("ZhowTime decoded video frame"),
                size: wgpu::Extent3d {
                    width: frame.width,
                    height: frame.height,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8UnormSrgb,
                usage: wgpu::TextureUsages::TEXTURE_BINDING
                    | wgpu::TextureUsages::COPY_DST
                    | wgpu::TextureUsages::RENDER_ATTACHMENT,
                view_formats: &[],
            },
            TextureDataOrder::LayerMajor,
            &rgba,
        );
        Ok(GpuFrameTexture {
            texture,
            width: frame.width,
            height: frame.height,
            frame_number: frame.frame_number,
        })
    }
}
