import { useEffect, useMemo, useState } from 'react';

import type { MediaClip, ProjectAsset } from '../../domain/project';
import {
  loadVideoThumbnailVisual,
  loadWaveformVisual,
  type VideoThumbnailVisual,
  type WaveformVisual,
} from '../../media/mediaVisualCache';
import { PROJECT_TICKS_PER_SECOND } from '../../protocol/engine';

type VisualState =
  | { status: 'idle' | 'loading' | 'paused' }
  | { status: 'waveform'; visual: WaveformVisual }
  | { status: 'filmstrip'; visual: VideoThumbnailVisual }
  | { status: 'error'; message: string };

export function MediaClipContent({
  asset,
  clip,
  analysisAllowed,
}: {
  asset: ProjectAsset | undefined;
  clip: MediaClip;
  analysisAllowed: boolean;
}) {
  const [state, setState] = useState<VisualState>({ status: 'idle' });

  useEffect(() => {
    let cancelled = false;
    if (!asset || !['audio', 'video'].includes(asset.kind)) return undefined;
    if (!analysisAllowed) return undefined;
    const task =
      asset.kind === 'audio' ? loadWaveformVisual(asset) : loadVideoThumbnailVisual(asset);
    void task
      .then((visual) => {
        if (cancelled) return;
        if ('levels' in visual) setState({ status: 'waveform', visual });
        else setState({ status: 'filmstrip', visual });
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({
            status: 'error',
            message: error instanceof Error ? error.message : 'Media analysis failed',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [analysisAllowed, asset]);

  if (!asset) return <span className="clip-visual-state missing">MISSING MEDIA</span>;
  if (asset.kind === 'image') return <span className="clip-visual-state">STILL IMAGE</span>;
  if (state.status === 'idle' || state.status === 'loading') {
    return (
      <span className="clip-visual-state">
        {analysisAllowed ? 'ANALYZING…' : 'ANALYSIS PAUSED · ARMED'}
      </span>
    );
  }
  if (state.status === 'paused') {
    return <span className="clip-visual-state">ANALYSIS PAUSED · ARMED</span>;
  }
  if (state.status === 'error')
    return (
      <span className="clip-visual-state error" title={state.message}>
        PREVIEW UNAVAILABLE
      </span>
    );
  if (state.status === 'waveform') return <Waveform visual={state.visual} clip={clip} />;
  if (state.status === 'filmstrip') return <Filmstrip visual={state.visual} clip={clip} />;
  return null;
}

function Waveform({ visual, clip }: { visual: WaveformVisual; clip: MediaClip }) {
  const paths = useMemo(() => {
    const level = visual.levels[1] ?? visual.levels[0];
    if (!level) return [];
    const sourceDurationTick = BigInt(
      Math.max(1, Math.round(visual.durationSeconds * Number(PROJECT_TICKS_PER_SECOND))),
    );
    const sourceStart = BigInt(clip.sourceInTick);
    const sourceLength = BigInt(
      Math.max(1, Math.round(Number(BigInt(clip.durationTick)) * clip.playbackRate)),
    );
    const startRatio = Number(sourceStart) / Number(sourceDurationTick);
    const endRatio = Number(sourceStart + sourceLength) / Number(sourceDurationTick);
    const startIndex = Math.max(0, Math.floor(startRatio * level.points));
    const endIndex = Math.min(
      level.points,
      Math.max(startIndex + 1, Math.ceil(endRatio * level.points)),
    );
    return level.channels.slice(0, 2).map((channel, channelIndex) => {
      const source = channel.slice(startIndex, endIndex);
      const stride = Math.max(1, Math.ceil(source.length / 180));
      const sampled = source.filter((_, index) => index % stride === 0);
      const bandHeight = 32 / Math.min(2, level.channels.length);
      const center = channelIndex * bandHeight + bandHeight / 2;
      const amplitude = bandHeight * 0.46;
      return sampled
        .map((point, index) => {
          const x = sampled.length <= 1 ? 0 : (index / (sampled.length - 1)) * 100;
          const y1 = center - point.maximum * amplitude;
          const y2 = center - point.minimum * amplitude;
          return `M${x.toFixed(2)} ${y1.toFixed(2)}V${y2.toFixed(2)}`;
        })
        .join('');
    });
  }, [clip.durationTick, clip.playbackRate, clip.sourceInTick, visual]);
  return (
    <svg
      className="clip-waveform"
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {paths.map((path, index) => (
        <path d={path} key={index} />
      ))}
    </svg>
  );
}

function Filmstrip({ visual, clip }: { visual: VideoThumbnailVisual; clip: MediaClip }) {
  const frames = useMemo(() => {
    const startSeconds = Number(BigInt(clip.sourceInTick)) / Number(PROJECT_TICKS_PER_SECOND);
    const sourceSeconds =
      (Number(BigInt(clip.durationTick)) / Number(PROJECT_TICKS_PER_SECOND)) * clip.playbackRate;
    const endSeconds = startSeconds + sourceSeconds;
    const inRange = visual.frames.filter(
      (frame) => frame.seconds >= startSeconds && frame.seconds <= endSeconds,
    );
    return (inRange.length ? inRange : visual.frames).slice(0, 10);
  }, [clip.durationTick, clip.playbackRate, clip.sourceInTick, visual.frames]);
  return (
    <div className="clip-filmstrip" aria-hidden="true">
      {frames.map((frame) => (
        <img alt="" draggable={false} key={frame.seconds} src={frame.dataUrl} />
      ))}
    </div>
  );
}
