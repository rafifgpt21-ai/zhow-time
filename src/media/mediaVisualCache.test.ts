import { describe, expect, it } from 'vitest';

import { buildWaveformLevel, resampleWaveformPoints } from './mediaVisualCache';

describe('buildWaveformLevel', () => {
  it('preserves the minimum and maximum sample in every peak window', () => {
    const level = buildWaveformLevel(
      [new Float32Array([0.25, -0.5, 0.75, 0.1, -1, 0.5, 0.2, -0.2])],
      2,
    );
    expect(level.points).toBe(2);
    expect(level.channels[0]).toMatchObject([
      { minimum: -0.5, maximum: 0.75 },
      { minimum: -1, maximum: 0.5 },
    ]);
    expect(level.channels[0]?.[0]?.rms).toBeCloseTo(0.4704, 3);
    expect(level.channels[0]?.[1]?.rms).toBeCloseTo(0.5766, 3);
  });

  it('keeps silent windows centered at zero', () => {
    const level = buildWaveformLevel([new Float32Array(12)], 3);
    expect(level.channels[0]).toEqual([
      { minimum: 0, maximum: 0, rms: 0 },
      { minimum: 0, maximum: 0, rms: 0 },
      { minimum: 0, maximum: 0, rms: 0 },
    ]);
  });

  it('preserves a narrow transient while reducing the point count', () => {
    const source = Array.from({ length: 8 }, (_, index) => ({
      minimum: index === 3 ? -1 : -0.1,
      maximum: index === 3 ? 0.9 : 0.1,
      rms: index === 3 ? 0.7 : 0.05,
    }));
    const result = resampleWaveformPoints(source, 0, source.length, 2);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ minimum: -1, maximum: 0.9 });
    expect(result[0]?.rms).toBeGreaterThan(0.3);
  });
});
