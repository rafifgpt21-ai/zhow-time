import { describe, expect, it } from 'vitest';

import { advancePreviewTick } from './previewTransport';

describe('advancePreviewTick', () => {
  it('stops at the event boundaries', () => {
    expect(advancePreviewTick(90n, 20n, 100n)).toEqual({ tick: 100n, ended: true });
    expect(advancePreviewTick(10n, -20n, 100n)).toEqual({ tick: 0n, ended: true });
  });

  it('wraps forward and reverse through an enabled authored loop', () => {
    const loop = {
      startTick: '20',
      endTick: '60',
      enabledByDefault: true,
      exitQuantization: 'immediate' as const,
    };
    expect(advancePreviewTick(55n, 10n, 100n, loop)).toEqual({ tick: 25n, ended: false });
    expect(advancePreviewTick(25n, -10n, 100n, loop)).toEqual({ tick: 55n, ended: false });
  });
});
