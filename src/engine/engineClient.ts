import type { EngineEvent, EngineSnapshot } from '../protocol/engine';

type EventListener = (event: EngineEvent) => void;

const SIMULATED_STEP_TICKS = 17_640_000n;

export async function subscribeToEngine(listener: EventListener): Promise<() => void> {
  if (window.__TAURI_INTERNALS__) {
    return subscribeThroughTauri(listener);
  }

  return subscribeToBrowserSimulation(listener);
}

async function subscribeThroughTauri(listener: EventListener): Promise<() => void> {
  const { Channel, invoke } = await import('@tauri-apps/api/core');
  const channel = new Channel<EngineEvent>();
  let active = true;

  channel.onmessage = (event) => {
    if (active) {
      listener(event);
    }
  };

  listener({
    type: 'connection',
    status: 'connecting',
    message: 'Connecting to native playback engine',
  });

  await invoke('subscribe_engine', { onEvent: channel });

  return () => {
    active = false;
  };
}

function subscribeToBrowserSimulation(listener: EventListener): () => void {
  let tick = 0n;
  let revision = 1n;

  listener({
    type: 'connection',
    status: 'connected',
    message: 'Browser preview using deterministic simulated engine',
  });
  listener({ type: 'snapshot', snapshot: simulatedSnapshot(tick, revision) });

  const interval = window.setInterval(() => {
    tick += SIMULATED_STEP_TICKS;
    revision += 1n;
    listener({ type: 'snapshot', snapshot: simulatedSnapshot(tick, revision) });
  }, 250);

  return () => {
    window.clearInterval(interval);
  };
}

function simulatedSnapshot(tick: bigint, revision: bigint): EngineSnapshot {
  return {
    engineSessionId: 'browser-simulation',
    engineVersion: '0.1.0-simulated',
    protocolVersion: 1,
    revision: revision.toString(),
    tick: tick.toString(),
    clockSource: 'deterministic-manual-clock',
    monotonicMs: ((tick * 1000n) / 70_560_000n).toString(),
    devices: [
      {
        id: 'sim-audio',
        kind: 'audio',
        name: 'Simulated 16-channel audio',
        online: true,
        detail: '48 kHz · 256 sample buffer',
      },
      {
        id: 'sim-video',
        kind: 'video',
        name: 'Simulated stage output',
        online: true,
        detail: '3840 × 2160 · 60 fps',
      },
      {
        id: 'sim-dmx',
        kind: 'dmx',
        name: 'Simulated DMX node',
        online: true,
        detail: '16 universes · 44 Hz',
      },
    ],
  };
}
