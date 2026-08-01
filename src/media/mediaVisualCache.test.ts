import { describe, expect, it } from 'vitest';

import { buildWaveformLevel } from './mediaVisualCache';

describe('buildWaveformLevel', () => {
  it('preserves the minimum and maximum sample in every peak window', () => {
    const level = buildWaveformLevel(
      [new Float32Array([0.25, -0.5, 0.75, 0.1, -1, 0.5, 0.2, -0.2])],
      2,
    );
    expect(level.points).toBe(2);
    expect(level.channels[0]).toEqual([
      { minimum: -0.5, maximum: 0.75 },
      { minimum: -1, maximum: 0.5 },
    ]);
  });

  it('keeps silent windows centered at zero', () => {
    const level = buildWaveformLevel([new Float32Array(12)], 3);
    expect(level.channels[0]).toEqual([
      { minimum: 0, maximum: 0 },
      { minimum: 0, maximum: 0 },
      { minimum: 0, maximum: 0 },
    ]);
  });
});
