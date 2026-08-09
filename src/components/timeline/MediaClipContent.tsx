import { useEffect, useMemo, useRef, useState } from 'react';

import type { MediaClip, ProjectAsset } from '../../domain/project';
import {
  loadVideoThumbnailVisual,
  loadWaveformVisual,
  resampleWaveformPoints,
  type VideoThumbnailVisual,
  type WaveformPoint,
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
  // Audio decoding only reads the source into memory; it does not start an output stream.
  // Keep it available while the native playback engine owns the armed audio device.
  const canAnalyze = analysisAllowed || asset?.kind === 'audio';
  const [state, setState] = useState<VisualState>(
    canAnalyze ? { status: 'idle' } : { status: 'paused' },
  );

  useEffect(() => {
    let cancelled = false;
    if (!asset || !['audio', 'video'].includes(asset.kind)) return undefined;
    if (!canAnalyze) return undefined;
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
  }, [asset, canAnalyze]);

  if (!asset) return <span className="clip-visual-state missing">MISSING MEDIA</span>;
  if (asset.kind === 'image') return <span className="clip-visual-state">STILL IMAGE</span>;
  if (state.status === 'idle' || state.status === 'loading') {
    return (
      <span className="clip-visual-state">
        {canAnalyze ? 'BUILDING WAVEFORM…' : 'PREVIEW PAUSED · OUTPUTS ARMED'}
      </span>
    );
  }
  if (state.status === 'paused') {
    return <span className="clip-visual-state paused">WAVEFORM PAUSED · ARMED</span>;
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
  const channels = useMemo(() => {
    const level = visual.levels.at(-1);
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
      const sampled = resampleWaveformPoints(
        channel,
        startIndex,
        endIndex,
        Math.max(24, Math.ceil(pixelWidth / 1.5)),
      );
      const bandHeight = 32 / Math.min(2, level.channels.length);
      const center = channelIndex * bandHeight + bandHeight / 2;
      const amplitude = bandHeight * 0.43;
      return {
        center,
        peakPath: envelopePath(sampled, center, amplitude, (point) => [
          point.maximum,
          point.minimum,
        ]),
        rmsPath: envelopePath(sampled, center, amplitude, (point) => [point.rms, -point.rms]),
        clippedPeaks: sampled.flatMap((point, index) =>
          point.maximum >= 0.995 || point.minimum <= -0.995
            ? [((index + 0.5) / sampled.length) * 100]
            : [],
        ),
      };
    });
  }, [clip.durationTick, clip.playbackRate, clip.sourceInTick, pixelWidth, visual]);
  const channelCount = Math.min(2, channels.length);
  const fadeIn = Math.min(100, percentOfClip(clip.fadeInTick, clip.durationTick));
  const fadeOut = Math.min(100, percentOfClip(clip.fadeOutTick, clip.durationTick));
  const fadeOutStart = 100 - fadeOut;
  return (
    <svg
      ref={svgRef}
      className="clip-waveform"
      viewBox="0 0 100 32"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <rect className="waveform-bed" width="100" height="32" />
      {Array.from({ length: channelCount }, (_, index) => (
        <line
          className="waveform-zero-line"
          key={`zero-${index}`}
          x1="0"
          x2="100"
          y1={(index + 0.5) * (32 / channelCount)}
          y2={(index + 0.5) * (32 / channelCount)}
        />
      ))}
      {channelCount > 1 && (
        <line className="waveform-channel-divider" x1="0" x2="100" y1="16" y2="16" />
      )}
      {channels.map((channel, index) => (
        <g key={index}>
          <path className="waveform-channel-peak" d={channel.peakPath} />
          <path className="waveform-channel-rms" d={channel.rmsPath} />
          {channel.clippedPeaks.map((x) => (
            <line
              className="waveform-clipped-peak"
              key={x}
              x1={x}
              x2={x}
              y1={channel.center - 1.4}
              y2={channel.center + 1.4}
            />
          ))}
        </g>
      ))}
      {fadeIn > 0 && (
        <>
          <path className="waveform-fade-shade" d={`M0 0 H${fadeIn.toFixed(2)} L0 32 Z`} />
          <line className="waveform-volume-curve" x1="0" y1="31" x2={fadeIn} y2="2" />
          <circle className="waveform-fade-handle" cx={fadeIn} cy="2" r="0.85" />
        </>
      )}
      <line className="waveform-gain-line" x1={fadeIn} y1="2" x2={fadeOutStart} y2="2" />
      {fadeOut > 0 && (
        <>
          <path className="waveform-fade-shade" d={`M${fadeOutStart.toFixed(2)} 0 H100 V32 Z`} />
          <line className="waveform-volume-curve" x1={fadeOutStart} y1="2" x2="100" y2="31" />
          <circle className="waveform-fade-handle" cx={fadeOutStart} cy="2" r="0.85" />
        </>
      )}
    </svg>
  );
}

function envelopePath(
  points: WaveformPoint[],
  center: number,
  amplitude: number,
  bounds: (point: WaveformPoint) => [number, number],
): string {
  if (points.length === 0) return '';
  const positions = points.map((point, index) => ({
    x: ((index + 0.5) / points.length) * 100,
    bounds: bounds(point),
  }));
  const upper = positions.map(
    ({ x, bounds: [maximum] }) => `${x.toFixed(3)} ${(center - maximum * amplitude).toFixed(3)}`,
  );
  const lower = positions
    .map(
      ({ x, bounds: [, minimum] }) =>
        `${x.toFixed(3)} ${(center - minimum * amplitude).toFixed(3)}`,
    )
    .reverse();
  const firstBounds = bounds(points[0]);
  const lastBounds = bounds(points.at(-1)!);
  return [
    `M0 ${(center - firstBounds[0] * amplitude).toFixed(3)}`,
    `L${upper.join(' L')}`,
    `L100 ${(center - lastBounds[0] * amplitude).toFixed(3)}`,
    `L100 ${(center - lastBounds[1] * amplitude).toFixed(3)}`,
    `L${lower.join(' L')}`,
    `L0 ${(center - firstBounds[1] * amplitude).toFixed(3)} Z`,
  ].join(' ');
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
