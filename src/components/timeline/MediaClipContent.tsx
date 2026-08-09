import { useEffect, useMemo, useRef, useState } from 'react';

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
  const [state, setState] = useState<VisualState>(
    analysisAllowed ? { status: 'idle' } : { status: 'paused' },
  );

  useEffect(() => {
    let cancelled = false;
    if (!asset || !['audio', 'video'].includes(asset.kind) || !analysisAllowed) return undefined;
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
  const svgRef = useRef<SVGSVGElement>(null);
  const [pixelWidth, setPixelWidth] = useState(180);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !window.ResizeObserver) return undefined;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setPixelWidth(Math.max(32, Math.round(entry.contentRect.width)));
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, []);
  const paths = useMemo(() => {
    const level = visual.levels
      .slice(1)
      .reduce(
        (best, candidate) =>
          Math.abs(candidate.points - pixelWidth * 2) < Math.abs(best.points - pixelWidth * 2)
            ? candidate
            : best,
        visual.levels[0],
      );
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
      const stride = Math.max(1, Math.ceil(source.length / Math.max(32, pixelWidth)));
      const sampled = source.filter((_, index) => index % stride === 0);
      const bandHeight = 32 / Math.min(2, level.channels.length);
      const center = channelIndex * bandHeight + bandHeight / 2;
      const amplitude = bandHeight * 0.46;
      const upper = sampled.map((point, index) => {
        const x = sampled.length <= 1 ? 0 : (index / (sampled.length - 1)) * 100;
        return `${x.toFixed(2)} ${(center - point.maximum * amplitude).toFixed(2)}`;
      });
      const lower = sampled
        .map((point, index) => {
          const x = sampled.length <= 1 ? 0 : (index / (sampled.length - 1)) * 100;
          return `${x.toFixed(2)} ${(center - point.minimum * amplitude).toFixed(2)}`;
        })
        .reverse();
      return `M${upper.join(' L')} L${lower.join(' L')} Z`;
    });
  }, [clip.durationTick, clip.playbackRate, clip.sourceInTick, pixelWidth, visual]);
  const channels = Math.min(2, paths.length);
  const fadeIn = Math.min(100, percentOfClip(clip.fadeInTick, clip.durationTick));
  const fadeOut = Math.min(100, percentOfClip(clip.fadeOutTick, clip.durationTick));
  return (
    <svg
      ref={svgRef}
      className="clip-waveform"
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {Array.from({ length: channels }, (_, index) => (
        <line
          className="waveform-zero-line"
          key={`zero-${index}`}
          x1="0"
          x2="100"
          y1={(index + 0.5) * (32 / channels)}
          y2={(index + 0.5) * (32 / channels)}
        />
      ))}
      {channels > 1 && (
        <line className="waveform-channel-divider" x1="0" x2="100" y1="16" y2="16" />
      )}
      {paths.map((path, index) => (
        <path className="waveform-channel" d={path} key={index} />
      ))}
      <path
        className="waveform-volume-curve"
        d={`M0 31 L${fadeIn.toFixed(2)} 2 L${(100 - fadeOut).toFixed(2)} 2 L100 31`}
      />
    </svg>
  );
}

function percentOfClip(value: string, duration: string): number {
  const total = BigInt(duration);
  return total > 0n ? (Number(BigInt(value)) / Number(total)) * 100 : 0;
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
