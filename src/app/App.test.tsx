import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { formatTick, PROJECT_TICKS_PER_SECOND } from '../protocol/engine';
import { useEngineStore } from '../store/engineStore';
import { App } from './App';

describe('App', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useEngineStore.getState().reset();
    delete window.__TAURI_INTERNALS__;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects to the deterministic browser engine preview', async () => {
    render(<App />);

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('Native engine telemetry is live')).toBeVisible();
    expect(screen.getByText('00:00:00.000')).toBeVisible();
    expect(screen.getByText('Simulated 16-channel audio')).toBeVisible();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });

    expect(screen.getByText('00:00:00.250')).toBeVisible();
  });
});

describe('formatTick', () => {
  it('formats exact project ticks without floating point drift', () => {
    const tick = PROJECT_TICKS_PER_SECOND * 3661n + PROJECT_TICKS_PER_SECOND / 2n;
    expect(formatTick(tick.toString())).toBe('01:01:01.500');
  });
});
