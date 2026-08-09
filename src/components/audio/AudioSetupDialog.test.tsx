import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { EngineSnapshot } from '../../protocol/engine';
import { useEngineStore } from '../../store/engineStore';
import { AudioSetupDialog } from './AudioSetupDialog';

const profile = {
  backend: 'asio' as const,
  deviceId: 'asio:Focusrite USB ASIO',
  sampleRate: 48_000,
  channels: 8,
  sampleFormat: 'f32',
  bufferFrames: null,
};

describe('AudioSetupDialog', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('zhow-time.audio-settings.v1', JSON.stringify(profile));
    useEngineStore.getState().reset();
    useEngineStore.getState().applyEvent({ type: 'snapshot', snapshot: snapshot() });
    useEngineStore.getState().applyEvent({
      type: 'audioInventory',
      inventory: {
        requestId: 'inventory-1',
        asioCompiled: true,
        error: '',
        devices: [
          {
            id: profile.deviceId,
            backend: 'asio',
            nativeId: 'Focusrite USB ASIO',
            name: 'Focusrite USB ASIO',
            isDefault: false,
            defaultSampleRate: 48_000,
            defaultChannels: 8,
            defaultSampleFormat: 'f32',
            isAvailable: true,
            availabilityError: '',
            streamOptions: [
              {
                channels: 8,
                sampleFormat: 'f32',
                minimumSampleRate: 44_100,
                maximumSampleRate: 96_000,
                minimumBufferFrames: 32,
                maximumBufferFrames: 2_048,
                isDefault: true,
              },
            ],
          },
          {
            id: 'asio:Disconnected Interface',
            backend: 'asio',
            nativeId: 'Disconnected Interface',
            name: 'Disconnected Interface',
            isDefault: false,
            defaultSampleRate: 0,
            defaultChannels: 0,
            defaultSampleFormat: '',
            isAvailable: false,
            availabilityError: 'driver could not be opened',
            streamOptions: [],
          },
        ],
      },
    });
  });

  it('makes the active ASIO driver and vendor Hardware Setup explicit', async () => {
    render(<AudioSetupDialog projectSampleRate={48_000} onClose={vi.fn()} onMessage={vi.fn()} />);

    expect(await screen.findByDisplayValue('Focusrite USB ASIO')).toBeVisible();
    expect(screen.getByRole('button', { name: 'HARDWARE SETUP' })).toBeEnabled();
    expect(screen.getByRole('option', { name: /Disconnected Interface/ })).toBeDisabled();
    expect(screen.queryByText(/not compiled/i)).not.toBeInTheDocument();
  });
});

function snapshot(): EngineSnapshot {
  return {
    engineSessionId: 'test-engine',
    engineVersion: '0.1.0',
    protocolVersion: 1,
    revision: '1',
    tick: '0',
    clockSource: 'audio-device',
    monotonicMs: '0',
    devices: [],
    playbackMode: 'edit',
    transportState: 'stopped',
    outputsArmed: false,
    activeGroupId: null,
    liveEventId: null,
    stagedEventId: null,
    eventElapsedTick: '0',
    eventDurationTick: '0',
    lastCommandSequence: '0',
    lastCommandId: '',
    audio: {
      backend: 'asio',
      deviceId: profile.deviceId,
      deviceName: 'Focusrite USB ASIO',
      sampleRate: 48_000,
      channels: 8,
      bufferFrames: 128,
      samplePosition: '0',
      projectTick: '0',
      underflows: '0',
      streamErrors: '0',
      callbackLoad: 0.06,
      queueDepthFrames: '0',
      online: true,
      recovering: false,
      playing: false,
      peaks: Array.from({ length: 8 }, () => 0),
      mediaReady: 0,
      mediaFaults: 0,
      fault: '',
      profileBackend: 'asio',
      profileDeviceId: profile.deviceId,
      monitoring: true,
      trackPeaks: [],
    },
    video: null,
  };
}
