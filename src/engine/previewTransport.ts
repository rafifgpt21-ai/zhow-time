import { useEffect, useRef, useState } from 'react';

import type { LoopRange } from '../domain/project';
import { PROJECT_TICKS_PER_SECOND } from '../protocol/engine';

export type PreviewTransportState = 'stopped' | 'playing' | 'paused';

interface PreviewTransportOptions {
  durationTick: bigint;
  loop?: LoopRange;
  initialTick?: bigint;
}

export interface PreviewTransport {
  tick: bigint;
  state: PreviewTransportState;
  rate: number;
  seek: (tick: bigint) => void;
  toggle: () => void;
  pause: () => void;
  stop: () => void;
  shuttle: (rate: number) => void;
}

export function usePreviewTransport({
  durationTick,
  loop,
  initialTick = 0n,
}: PreviewTransportOptions): PreviewTransport {
  const [tick, setTick] = useState(() => clampTick(initialTick, 0n, durationTick));
  const [state, setState] = useState<PreviewTransportState>('stopped');
  const [rate, setRate] = useState(1);
  const tickRef = useRef(tick);

  useEffect(() => {
    tickRef.current = tick;
  }, [tick]);

  useEffect(() => {
    if (state !== 'playing') return undefined;
    let previous = performance.now();
    let frame = 0;
    const advance = (now: number) => {
      const elapsedMs = Math.max(0, Math.min(100, now - previous));
      previous = now;
      const delta = BigInt(
        Math.round((elapsedMs * Number(PROJECT_TICKS_PER_SECOND) * rate) / 1000),
      );
      const advanced = advancePreviewTick(tickRef.current, delta, durationTick, loop);
      tickRef.current = advanced.tick;
      setTick(advanced.tick);
      if (advanced.ended) {
        setState('stopped');
        return;
      }
      frame = window.requestAnimationFrame(advance);
    };
    frame = window.requestAnimationFrame(advance);
    return () => window.cancelAnimationFrame(frame);
  }, [durationTick, loop, rate, state]);

  const seek = (nextTick: bigint) => {
    const clamped = clampTick(nextTick, 0n, durationTick);
    tickRef.current = clamped;
    setTick(clamped);
  };
  const toggle = () => {
    if (state === 'playing') {
      setState('paused');
      return;
    }
    setRate(1);
    setTick((current) => (current >= durationTick ? 0n : current));
    setState('playing');
  };
  const pause = () => setState('paused');
  const stop = () => {
    setState('stopped');
    setRate(1);
  };
  const shuttle = (nextRate: number) => {
    const safeRate = Math.min(8, Math.max(-8, nextRate));
    if (safeRate === 0) {
      pause();
      return;
    }
    setRate(safeRate);
    setState('playing');
  };

  return {
    tick: clampTick(tick, 0n, durationTick),
    state,
    rate,
    seek,
    toggle,
    pause,
    stop,
    shuttle,
  };
}

export function advancePreviewTick(
  current: bigint,
  delta: bigint,
  duration: bigint,
  loop?: LoopRange,
): { tick: bigint; ended: boolean } {
  let next = current + delta;
  if (loop?.enabledByDefault) {
    const start = BigInt(loop.startTick);
    const end = BigInt(loop.endTick);
    const length = end - start;
    if (length > 0n && delta >= 0n && next >= end && current < end) {
      next = start + ((next - end) % length);
    } else if (length > 0n && delta < 0n && next < start && current >= start) {
      const distance = start - next;
      const remainder = distance % length;
      next = remainder === 0n ? start : end - remainder;
    }
  }
  if (next >= duration) return { tick: duration, ended: true };
  if (next <= 0n) return { tick: 0n, ended: delta < 0n };
  return { tick: next, ended: false };
}

function clampTick(value: bigint, minimum: bigint, maximum: bigint): bigint {
  return value < minimum ? minimum : value > maximum ? maximum : value;
}
