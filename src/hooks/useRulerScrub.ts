import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

interface RulerScrubOptions {
  durationTick: bigint;
  enabled?: boolean;
  onScrub: (tick: bigint) => void;
  onScrubStart?: () => void;
  onScrubEnd?: (tick: bigint, cancelled: boolean) => void;
}

interface ScrubGeometry {
  left: number;
  width: number;
}

export function tickAtClientX(
  clientX: number,
  geometry: ScrubGeometry,
  durationTick: bigint,
): bigint {
  if (geometry.width <= 0 || durationTick <= 0n) return 0n;
  const ratio = Math.min(1, Math.max(0, (clientX - geometry.left) / geometry.width));
  return BigInt(Math.round(Number(durationTick) * ratio));
}

export function useRulerScrub({
  durationTick,
  enabled = true,
  onScrub,
  onScrubStart,
  onScrubEnd,
}: RulerScrubOptions) {
  const [scrubbing, setScrubbing] = useState(false);
  const pointerIdRef = useRef<number | null>(null);
  const geometryRef = useRef<ScrubGeometry>({ left: 0, width: 0 });
  const lastTickRef = useRef(0n);

  const update = useCallback(
    (clientX: number) => {
      const tick = tickAtClientX(clientX, geometryRef.current, durationTick);
      lastTickRef.current = tick;
      onScrub(tick);
      return tick;
    },
    [durationTick, onScrub],
  );

  const finish = useCallback(
    (target: HTMLElement, pointerId: number, clientX: number, cancelled: boolean) => {
      if (pointerIdRef.current !== pointerId) return;
      const tick = cancelled ? lastTickRef.current : update(clientX);
      pointerIdRef.current = null;
      setScrubbing(false);
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture?.(pointerId);
      onScrubEnd?.(tick, cancelled);
    },
    [onScrubEnd, update],
  );

  return {
    scrubbing,
    scrubProps: {
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        if (!enabled || event.button !== 0 || pointerIdRef.current !== null) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        const rect = event.currentTarget.getBoundingClientRect();
        geometryRef.current = { left: rect.left, width: rect.width };
        pointerIdRef.current = event.pointerId;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        setScrubbing(true);
        onScrubStart?.();
        update(event.clientX);
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        if (pointerIdRef.current !== event.pointerId) return;
        event.preventDefault();
        update(event.clientX);
      },
      onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
        finish(event.currentTarget, event.pointerId, event.clientX, false);
      },
      onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => {
        finish(event.currentTarget, event.pointerId, event.clientX, true);
      },
      onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => {
        if (pointerIdRef.current !== event.pointerId) return;
        pointerIdRef.current = null;
        setScrubbing(false);
        onScrubEnd?.(lastTickRef.current, true);
      },
    },
  };
}
