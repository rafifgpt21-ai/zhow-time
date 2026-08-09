import { convertFileSrc, invoke } from '@tauri-apps/api/core';

import type { ProjectAsset } from '../domain/project';

export interface WaveformPoint {
  minimum: number;
  maximum: number;
  rms: number;
}

export interface WaveformLevel {
  points: number;
  channels: WaveformPoint[][];
}

export interface WaveformVisual {
  durationSeconds: number;
  sampleRate: number;
  levels: WaveformLevel[];
}

interface NativeWaveformAnalysis {
  durationSeconds: number;
  sampleRate: number;
  points: number;
  channels: WaveformPoint[][];
}

export interface VideoThumbnail {
  seconds: number;
  dataUrl: string;
}

export interface VideoThumbnailVisual {
  durationSeconds: number;
  width: number;
  height: number;
  frames: VideoThumbnail[];
}

const MAX_CACHE_ITEMS = 64;
const waveformCache = new Map<string, Promise<WaveformVisual>>();
const thumbnailCache = new Map<string, Promise<VideoThumbnailVisual>>();

export function loadWaveformVisual(asset: ProjectAsset): Promise<WaveformVisual> {
  const key = visualCacheKey(asset, 'waveform-v1');
  const cached = waveformCache.get(key);
  if (cached) return cached;
  const task = decodeWaveform(asset).catch((error) => {
    waveformCache.delete(key);
    throw error;
  });
  boundedSet(waveformCache, key, task);
  return task;
}

export function loadVideoThumbnailVisual(asset: ProjectAsset): Promise<VideoThumbnailVisual> {
  const key = visualCacheKey(asset, 'filmstrip-v1');
  const cached = thumbnailCache.get(key);
  if (cached) return cached;
  const task = decodeVideoThumbnails(asset).catch((error) => {
    thumbnailCache.delete(key);
    throw error;
  });
  boundedSet(thumbnailCache, key, task);
  return task;
}

export function buildWaveformLevel(channelData: Float32Array[], pointCount: number): WaveformLevel {
  const safePointCount = Math.max(1, Math.floor(pointCount));
  return {
    points: safePointCount,
    channels: channelData.slice(0, 8).map((samples) => {
      const windowSize = Math.max(1, Math.ceil(samples.length / safePointCount));
      return Array.from({ length: safePointCount }, (_, pointIndex) => {
        const start = pointIndex * windowSize;
        const end = Math.min(samples.length, start + windowSize);
        let minimum = 0;
        let maximum = 0;
        let squareSum = 0;
        for (let index = start; index < end; index += 1) {
          const sample = samples[index] ?? 0;
          if (sample < minimum) minimum = sample;
          if (sample > maximum) maximum = sample;
          squareSum += sample * sample;
        }
        return {
          minimum,
          maximum,
          rms: end > start ? Math.sqrt(squareSum / (end - start)) : 0,
        };
      });
    }),
  };
}

/** Compresses an arbitrary source range without dropping short transient peaks. */
export function resampleWaveformPoints(
  points: WaveformPoint[],
  startIndex: number,
  endIndex: number,
  targetPointCount: number,
): WaveformPoint[] {
  const start = Math.max(0, Math.min(points.length, Math.floor(startIndex)));
  const end = Math.max(start, Math.min(points.length, Math.ceil(endIndex)));
  const sourcePointCount = end - start;
  if (sourcePointCount <= 0) return [];
  const outputPointCount = Math.max(1, Math.min(sourcePointCount, Math.floor(targetPointCount)));
  return Array.from({ length: outputPointCount }, (_, outputIndex) => {
    const windowStart = start + Math.floor((outputIndex * sourcePointCount) / outputPointCount);
    const windowEnd = Math.max(
      windowStart + 1,
      start + Math.ceil(((outputIndex + 1) * sourcePointCount) / outputPointCount),
    );
    let minimum = 0;
    let maximum = 0;
    let squareSum = 0;
    let count = 0;
    for (let index = windowStart; index < Math.min(end, windowEnd); index += 1) {
      const point = points[index];
      if (!point) continue;
      minimum = Math.min(minimum, point.minimum);
      maximum = Math.max(maximum, point.maximum);
      squareSum += point.rms * point.rms;
      count += 1;
    }
    return {
      minimum,
      maximum,
      rms: count > 0 ? Math.sqrt(squareSum / count) : 0,
    };
  });
}

export function clearMediaVisualCache(): void {
  waveformCache.clear();
  thumbnailCache.clear();
}

async function decodeWaveform(asset: ProjectAsset): Promise<WaveformVisual> {
  const path = assetPath(asset);
  if (!path) throw new Error('Waveform analysis requires an available desktop media path');
  if (window.__TAURI_INTERNALS__) {
    const native = await invoke<NativeWaveformAnalysis>('analyze_audio_waveform', {
      path,
      pointCount: 16_384,
    });
    const sourceLevel: WaveformLevel = {
      points: native.points,
      channels: native.channels,
    };
    return {
      durationSeconds: native.durationSeconds,
      sampleRate: native.sampleRate,
      levels: [512, 4096]
        .map((points) => ({
          points,
          channels: sourceLevel.channels.map((channel) =>
            resampleWaveformPoints(channel, 0, channel.length, points),
          ),
        }))
        .concat(sourceLevel),
    };
  }
  const source = assetUrl(asset);
  if (!source) throw new Error('Waveform analysis requires the desktop application');
  const response = await fetch(source);
  if (!response.ok) throw new Error(`Waveform media read failed (${response.status})`);
  const bytes = await response.arrayBuffer();
  const AudioContextConstructor = window.AudioContext;
  if (!AudioContextConstructor) throw new Error('Web Audio decoding is unavailable');
  const context = new AudioContextConstructor();
  try {
    const buffer = await context.decodeAudioData(bytes.slice(0));
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
      buffer.getChannelData(index),
    );
    return {
      durationSeconds: buffer.duration,
      sampleRate: buffer.sampleRate,
      levels: [512, 4096, 16_384].map((points) => buildWaveformLevel(channels, points)),
    };
  } finally {
    await context.close();
  }
}

async function decodeVideoThumbnails(asset: ProjectAsset): Promise<VideoThumbnailVisual> {
  const source = assetUrl(asset);
  if (!source) throw new Error('Filmstrip analysis requires an available desktop media path');
  const video = document.createElement('video');
  video.muted = true;
  video.preload = 'auto';
  video.src = source;
  await waitForMediaEvent(video, 'loadedmetadata');
  if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) {
    await waitForMediaEvent(video, 'loadeddata');
  }
  const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  if (duration <= 0) throw new Error('Video duration is unavailable');
  const width = 160;
  const sourceWidth = Math.max(1, video.videoWidth);
  const sourceHeight = Math.max(1, video.videoHeight);
  const height = Math.max(54, Math.round((width * sourceHeight) / sourceWidth));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Video thumbnail canvas is unavailable');
  const frameCount = Math.min(24, Math.max(4, Math.ceil(duration / 5)));
  const frames: VideoThumbnail[] = [];
  for (let index = 0; index < frameCount; index += 1) {
    const seconds = Math.min(duration - 0.001, (duration * index) / Math.max(1, frameCount - 1));
    const seekSeconds = Math.max(0, seconds);
    if (Math.abs(video.currentTime - seekSeconds) > 0.0005) {
      const seeked = waitForMediaEvent(video, 'seeked');
      video.currentTime = seekSeconds;
      await seeked;
    }
    context.drawImage(video, 0, 0, width, height);
    frames.push({ seconds, dataUrl: canvas.toDataURL('image/jpeg', 0.66) });
  }
  video.removeAttribute('src');
  video.load();
  return { durationSeconds: duration, width, height, frames };
}

function waitForMediaEvent(
  media: HTMLMediaElement,
  eventName: 'loadedmetadata' | 'loadeddata' | 'seeked',
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error(`Media analysis timed out while waiting for ${eventName}`));
    }, 15_000);
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = () => {
      cleanup();
      reject(new Error('Media analysis decoder rejected the source'));
    };
    const cleanup = () => {
      window.clearTimeout(timer);
      media.removeEventListener(eventName, onReady);
      media.removeEventListener('error', onError);
    };
    media.addEventListener(eventName, onReady, { once: true });
    media.addEventListener('error', onError, { once: true });
  });
}

function assetUrl(asset: ProjectAsset): string | null {
  const path = assetPath(asset);
  if (!path || !window.__TAURI_INTERNALS__) return null;
  return convertFileSrc(path);
}

function assetPath(asset: ProjectAsset): string | null {
  return asset.absolutePathHint ?? asset.relativePath ?? null;
}

function visualCacheKey(asset: ProjectAsset, version: string): string {
  return [
    version,
    asset.sha256 ?? asset.absolutePathHint ?? asset.relativePath ?? asset.id,
    asset.byteLength,
  ].join(':');
}

function boundedSet<T>(cache: Map<string, T>, key: string, value: T): void {
  if (cache.size >= MAX_CACHE_ITEMS) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, value);
}
