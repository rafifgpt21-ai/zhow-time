import { describe, expect, it } from 'vitest';

import { PROJECT_TICKS_PER_SECOND, type EngineSnapshot } from '../protocol/engine';
import { estimatePlayheadTick } from './transportClock';

const snapshot = {
  liveEventId: 'event',
  eventElapsedTick: PROJECT_TICKS_PER_SECOND.toString(),
  eventDurationTick: (PROJECT_TICKS_PER_SECOND * 10n).toString(),
  transportState: 'playing',
} satisfies Pick<
  EngineSnapshot,
  'liveEventId' | 'eventElapsedTick' | 'eventDurationTick' | 'transportState'
>;

describe('transport clock', () => {
  it.each([60, 120, 144, 240])('advances for every %i Hz animation frame without a cap', (hz) => {
    const frameMs = 1000 / hz;
    const first = estimatePlayheadTick(snapshot, 'event', 0n, 1000, 1000 + frameMs);
    const second = estimatePlayheadTick(snapshot, 'event', 0n, 1000, 1000 + frameMs * 2);
    expect(second).toBeGreaterThan(first);
  });

  it('stops extrapolating stale telemetry', () => {
    const stale = estimatePlayheadTick(snapshot, 'event', 0n, 1000, 2000);
    expect(stale).toBe(PROJECT_TICKS_PER_SECOND + PROJECT_TICKS_PER_SECOND / 4n);
  });

  it('uses the edit cursor when another event is live', () => {
    expect(estimatePlayheadTick(snapshot, 'other', 123n, 1000, 1010)).toBe(123n);
  });

  it('clamps at the event duration and does not extrapolate paused transport', () => {
    const nearEnd = {
      ...snapshot,
      eventElapsedTick: (PROJECT_TICKS_PER_SECOND * 10n - 1n).toString(),
    };
    expect(estimatePlayheadTick(nearEnd, 'event', 0n, 0, 100)).toBe(PROJECT_TICKS_PER_SECOND * 10n);
    expect(
      estimatePlayheadTick({ ...snapshot, transportState: 'paused' }, 'event', 0n, 0, 100),
    ).toBe(PROJECT_TICKS_PER_SECOND);
  });
});
