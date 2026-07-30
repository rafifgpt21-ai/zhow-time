import { useEffect, useRef, type RefObject } from 'react';

import { PROJECT_TICKS_PER_SECOND, formatTick, type EngineSnapshot } from '../protocol/engine';
import { useEngineStore } from '../store/engineStore';

const STALE_SNAPSHOT_MS = 250;
const SLEW_WINDOW_MS = 80;
const HARD_CORRECTION_TICKS = Number(PROJECT_TICKS_PER_SECOND) / 4;

export interface TransportAnchor {
  eventId: string;
  durationTick: bigint;
  editTick: bigint;
}

interface ClockState {
  eventId: string;
  duration: number;
  anchorTick: number;
  anchorReceivedMs: number;
  playing: boolean;
  hardCorrection: boolean;
}

export interface SmoothPlayheadBinding {
  playheadRef: RefObject<HTMLElement | null>;
  readoutRef: RefObject<HTMLOutputElement | null>;
  currentTick: RefObject<bigint>;
}

export function estimatePlayheadTick(
  snapshot: Pick<
    EngineSnapshot,
    'liveEventId' | 'eventElapsedTick' | 'transportState' | 'eventDurationTick'
  > | null,
  eventId: string,
  editTick: bigint,
  receivedAtMs: number,
  nowMs: number,
): bigint {
  if (!snapshot || snapshot.liveEventId !== eventId) return editTick;
  const duration = BigInt(snapshot.eventDurationTick);
  const anchor = BigInt(snapshot.eventElapsedTick);
  if (snapshot.transportState !== 'playing') return clampTick(anchor, duration);
  const elapsedMs = Math.max(0, Math.min(STALE_SNAPSHOT_MS, nowMs - receivedAtMs));
  const elapsedMicros = BigInt(Math.round(elapsedMs * 1000));
  const extrapolated = anchor + (elapsedMicros * PROJECT_TICKS_PER_SECOND) / 1_000_000n;
  return clampTick(extrapolated, duration);
}

export function useSmoothPlayhead({
  eventId,
  durationTick,
  editTick,
}: TransportAnchor): SmoothPlayheadBinding {
  const playheadRef = useRef<HTMLElement>(null);
  const readoutRef = useRef<HTMLOutputElement>(null);
  const currentTick = useRef(editTick);
  const clock = useRef<ClockState>({
    eventId,
    duration: Number(durationTick),
    anchorTick: Number(editTick),
    anchorReceivedMs: 0,
    playing: false,
    hardCorrection: true,
  });

  useEffect(() => {
    const now = performance.now();
    const snapshot = useEngineStore.getState().snapshot;
    clock.current = clockFromSnapshot(snapshot, eventId, durationTick, editTick, now, true);
    currentTick.current = editTick;

    return useEngineStore.subscribe((state, previous) => {
      if (state.snapshot === previous.snapshot) return;
      const receivedAt = performance.now();
      const next = clockFromSnapshot(
        state.snapshot,
        eventId,
        durationTick,
        editTick,
        receivedAt,
        false,
      );
      const existing = clock.current;
      next.hardCorrection =
        existing.eventId !== next.eventId ||
        existing.playing !== next.playing ||
        Math.abs(existing.anchorTick - next.anchorTick) > HARD_CORRECTION_TICKS;
      clock.current = next;
    });
  }, [durationTick, editTick, eventId]);

  useEffect(() => {
    let frame = 0;
    let displayed = Number(editTick);
    let previousFrame = performance.now();

    const render = (now: number) => {
      const state = clock.current;
      const elapsed = state.playing
        ? Math.max(0, Math.min(STALE_SNAPSHOT_MS, now - state.anchorReceivedMs))
        : 0;
      const target = clampNumber(
        state.anchorTick + (elapsed * Number(PROJECT_TICKS_PER_SECOND)) / 1000,
        0,
        state.duration,
      );
      const frameDelta = Math.max(0, Math.min(50, now - previousFrame));
      if (state.hardCorrection || !state.playing) {
        displayed = target;
        state.hardCorrection = false;
      } else {
        const correction = Math.min(1, frameDelta / SLEW_WINDOW_MS);
        displayed += (target - displayed) * correction;
      }
      previousFrame = now;

      const rounded = BigInt(Math.max(0, Math.round(displayed)));
      currentTick.current = rounded;
      if (readoutRef.current) readoutRef.current.textContent = formatTick(rounded.toString());
      const playhead = playheadRef.current;
      const axis = playhead?.parentElement;
      if (playhead && axis) {
        const ratio = state.duration > 0 ? displayed / state.duration : 0;
        playhead.style.transform = `translate3d(${axis.clientWidth * clampNumber(ratio, 0, 1)}px, 0, 0)`;
      }
      frame = window.requestAnimationFrame(render);
    };

    frame = window.requestAnimationFrame(render);
    return () => window.cancelAnimationFrame(frame);
  }, [editTick]);

  return { playheadRef, readoutRef, currentTick };
}

function clockFromSnapshot(
  snapshot: EngineSnapshot | null,
  eventId: string,
  durationTick: bigint,
  editTick: bigint,
  receivedAtMs: number,
  hardCorrection: boolean,
): ClockState {
  const isLive = snapshot?.liveEventId === eventId;
  return {
    eventId,
    duration: Number(durationTick),
    anchorTick: isLive ? Number(BigInt(snapshot.eventElapsedTick)) : Number(editTick),
    anchorReceivedMs: receivedAtMs,
    playing: Boolean(isLive && snapshot?.transportState === 'playing'),
    hardCorrection,
  };
}

function clampTick(value: bigint, duration: bigint): bigint {
  return value < 0n ? 0n : value > duration ? duration : value;
}

function clampNumber(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
