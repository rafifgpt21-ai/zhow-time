import type { PlaybackEvent, ZhowProject } from '../domain/project';
import {
  PROJECT_TICKS_PER_SECOND,
  type AudioDeviceInventory,
  type AudioProfile,
  type EngineEvent,
  type EngineSnapshot,
  type PlaybackCommand,
  type PlaybackCommandResult,
  type PlaybackMode,
  type TransportState,
} from '../protocol/engine';

type EventListener = (event: EngineEvent) => void;

const listeners = new Set<EventListener>();
const appliedCommandIds = new Set<string>();

let simulationTimer: number | null = null;
let simulationPreviousMs = 0;
let simulationProject: ZhowProject | null = null;
let simulationTick = 0n;
let simulationRevision = 1n;
let playbackMode: PlaybackMode = 'edit';
let transportState: TransportState = 'stopped';
let outputsArmed = false;
let liveEventId: string | null = null;
let stagedEventId: string | null = null;
let eventElapsedTick = 0n;
let lastCommandSequence = '0';
let lastCommandId = '';
let simulatedAudioProfile: AudioProfile = {
  backend: 'wasapi',
  deviceId: 'wasapi:sim-audio',
  sampleRate: 48_000,
  channels: 16,
  sampleFormat: 'f32',
  bufferFrames: 256,
};

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    if (simulationTimer !== null) window.clearInterval(simulationTimer);
    simulationTimer = null;
    listeners.clear();
  });
}

export async function subscribeToEngine(listener: EventListener): Promise<() => void> {
  if (window.__TAURI_INTERNALS__) {
    return subscribeThroughTauri(listener);
  }
  return subscribeToBrowserSimulation(listener);
}

export async function loadPlaybackPlan(project: ZhowProject, projectPath = ''): Promise<void> {
  if (window.__TAURI_INTERNALS__) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('load_playback_plan', { project, projectPath });
    return;
  }

  simulationProject = structuredClone(project);
  transportState = 'stopped';
  liveEventId = null;
  stagedEventId = flattenedEvents()[0]?.event.id ?? null;
  eventElapsedTick = 0n;
  simulationRevision += 1n;
  emitSnapshot();
}

export async function sendPlaybackCommand(command: PlaybackCommand): Promise<void> {
  if (window.__TAURI_INTERNALS__) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('send_playback_command', { command });
    return;
  }

  const result = applySimulatedCommand(command);
  emit({ type: 'commandResult', result });
  simulationRevision += 1n;
  emitSnapshot();
}

export async function requestAudioDevices(refresh = false): Promise<string> {
  const requestId = crypto.randomUUID();
  if (window.__TAURI_INTERNALS__) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('request_audio_devices', { requestId, refresh });
  } else {
    emit({ type: 'audioInventory', inventory: simulatedAudioInventory(requestId) });
  }
  return requestId;
}

export async function configureAudio(profile: AudioProfile): Promise<string> {
  const requestId = crypto.randomUUID();
  if (window.__TAURI_INTERNALS__) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('configure_audio', { requestId, profile });
  } else {
    simulatedAudioProfile = structuredClone(profile);
    emit({
      type: 'audioConfigurationResult',
      result: {
        requestId,
        accepted: true,
        message: 'simulated audio profile applied',
        activeProfile: structuredClone(profile),
      },
    });
    emitSnapshot();
  }
  return requestId;
}

export async function sendAudioTestTone(channel: number, stop = false): Promise<string> {
  const requestId = crypto.randomUUID();
  if (window.__TAURI_INTERNALS__) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('send_audio_test_tone', { requestId, channel, stop });
  } else {
    emit({
      type: 'audioTestToneResult',
      result: {
        requestId,
        accepted: true,
        message: stop ? 'simulated test tone stopped' : 'simulated two-second test tone started',
        channel,
        playing: !stop,
      },
    });
  }
  return requestId;
}

export async function openAudioControlPanel(deviceId: string): Promise<string> {
  const requestId = crypto.randomUUID();
  if (window.__TAURI_INTERNALS__) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('open_audio_control_panel', { requestId, deviceId });
  } else {
    emit({
      type: 'audioControlPanelResult',
      result: {
        requestId,
        accepted: false,
        message: 'ASIO Hardware Setup is available only in the native Windows build',
      },
    });
  }
  return requestId;
}

export async function loadAudioSettings(): Promise<AudioProfile | null> {
  if (window.__TAURI_INTERNALS__) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<AudioProfile | null>('load_audio_settings');
  }
  const source = window.localStorage.getItem('zhow-time.audio-settings.v1');
  return source ? (JSON.parse(source) as AudioProfile) : null;
}

export async function saveAudioSettings(profile: AudioProfile): Promise<void> {
  if (window.__TAURI_INTERNALS__) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('save_audio_settings', { profile });
    return;
  }
  window.localStorage.setItem('zhow-time.audio-settings.v1', JSON.stringify(profile));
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
  const subscription: EventListener = (event) => listener(event);
  listeners.add(subscription);
  subscription({
    type: 'connection',
    status: 'connected',
    message: 'Browser preview using deterministic simulated outputs',
  });
  subscription({ type: 'snapshot', snapshot: simulatedSnapshot() });

  if (simulationTimer === null) {
    simulationPreviousMs = performance.now();
    simulationTimer = window.setInterval(stepSimulation, 1000 / 30);
  }

  return () => {
    listeners.delete(subscription);
    if (listeners.size === 0 && simulationTimer !== null) {
      window.clearInterval(simulationTimer);
      simulationTimer = null;
    }
  };
}

function stepSimulation(): void {
  const now = performance.now();
  const elapsedMs = Math.max(0, Math.min(100, now - simulationPreviousMs));
  simulationPreviousMs = now;
  const deltaTick = BigInt(Math.round((elapsedMs * Number(PROJECT_TICKS_PER_SECOND)) / 1000));
  simulationTick += deltaTick;
  if (transportState === 'playing') {
    advancePlayback(deltaTick);
  }
  simulationRevision += 1n;
  emitSnapshot();
}

function advancePlayback(amount: bigint): void {
  let remaining = amount;
  while (transportState === 'playing' && remaining > 0n) {
    const current = findEvent(liveEventId);
    if (!current) {
      stopSimulation();
      return;
    }
    const duration = BigInt(current.event.durationTick);
    const untilEnd = duration - eventElapsedTick;
    if (remaining < untilEnd) {
      eventElapsedTick += remaining;
      return;
    }
    remaining -= untilEnd;
    eventElapsedTick = duration;
    completeEvent(current.event);
  }
}

function completeEvent(event: PlaybackEvent): void {
  const next = adjacentEvent(event.id, 1)?.event ?? null;
  if (event.nextAction === 'autoAdvance' && next) {
    liveEventId = next.id;
    stagedEventId = adjacentEvent(next.id, 1)?.event.id ?? null;
    eventElapsedTick = 0n;
  } else if (event.nextAction === 'waitForGo') {
    transportState = 'waiting';
    stagedEventId = next?.id ?? null;
  } else if (event.nextAction === 'loopEvent') {
    eventElapsedTick = 0n;
    stagedEventId = next?.id ?? null;
  } else {
    stopSimulation();
  }
}

function applySimulatedCommand(command: PlaybackCommand): PlaybackCommandResult {
  if (appliedCommandIds.has(command.commandId)) {
    return result(command, true, true, 'command already applied');
  }

  let accepted = true;
  let message = '';
  switch (command.action) {
    case 'setMode':
      playbackMode = command.mode ?? playbackMode;
      message = `mode set to ${playbackMode}`;
      break;
    case 'setArmed':
      outputsArmed = command.armed ?? false;
      message = outputsArmed ? 'simulated outputs armed' : 'outputs disarmed';
      break;
    case 'stage':
      if (!findEvent(command.eventId ?? null)) {
        accepted = false;
        message = 'event does not exist in the loaded plan';
      } else {
        stagedEventId = command.eventId ?? null;
        message = 'event staged';
      }
      break;
    case 'playEvent': {
      const selected = findEvent(command.eventId ?? null);
      if (!selected) {
        accepted = false;
        message = 'event does not exist in the loaded plan';
      } else if (playbackMode !== 'edit' && !outputsArmed) {
        accepted = false;
        message = 'arm simulated outputs before playback in Rehearsal or Live mode';
      } else {
        liveEventId = selected.event.id;
        stagedEventId = adjacentEvent(selected.event.id, 1)?.event.id ?? null;
        eventElapsedTick = 0n;
        transportState = 'playing';
        message = `playing ${selected.event.name}`;
      }
      break;
    }
    case 'go':
      if (playbackMode !== 'edit' && !outputsArmed) {
        accepted = false;
        message = 'arm simulated outputs before GO in Rehearsal or Live mode';
      } else if (transportState === 'paused') {
        transportState = 'playing';
        message = 'playback resumed';
      } else if (!stagedEventId) {
        accepted = false;
        message = 'no event is staged';
      } else {
        liveEventId = stagedEventId;
        stagedEventId = adjacentEvent(liveEventId, 1)?.event.id ?? null;
        eventElapsedTick = 0n;
        transportState = 'playing';
        message = 'GO accepted';
      }
      break;
    case 'pause':
      accepted = transportState === 'playing';
      message = accepted ? 'playback paused' : 'transport is not playing';
      if (accepted) transportState = 'paused';
      break;
    case 'resume':
      accepted = transportState === 'paused';
      message = accepted ? 'playback resumed' : 'transport is not paused';
      if (accepted) transportState = 'playing';
      break;
    case 'stop':
      stopSimulation();
      message = 'transport stopped';
      break;
    case 'previous': {
      const reference = stagedEventId ?? liveEventId;
      const previous = reference ? adjacentEvent(reference, -1)?.event.id : null;
      stagedEventId = previous ?? reference;
      accepted = Boolean(stagedEventId);
      message = accepted ? 'previous event staged' : 'no event is available';
      break;
    }
  }

  if (accepted) {
    appliedCommandIds.add(command.commandId);
    lastCommandId = command.commandId;
    lastCommandSequence = command.sequence;
  }
  return result(command, accepted, false, message);
}

function stopSimulation(): void {
  if (liveEventId) stagedEventId = liveEventId;
  liveEventId = null;
  eventElapsedTick = 0n;
  transportState = 'stopped';
}

function result(
  command: PlaybackCommand,
  accepted: boolean,
  duplicate: boolean,
  message: string,
): PlaybackCommandResult {
  return {
    commandId: command.commandId,
    sequence: command.sequence,
    accepted,
    duplicate,
    message,
  };
}

function flattenedEvents() {
  return (
    simulationProject?.eventGroups.flatMap((group) =>
      group.events.map((event) => ({ group, event })),
    ) ?? []
  );
}

function findEvent(eventId: string | null) {
  return eventId ? flattenedEvents().find((item) => item.event.id === eventId) : undefined;
}

function adjacentEvent(eventId: string, offset: -1 | 1) {
  const events = flattenedEvents();
  const index = events.findIndex((item) => item.event.id === eventId);
  return index >= 0 ? events[index + offset] : undefined;
}

function emit(event: EngineEvent): void {
  listeners.forEach((listener) => {
    listener(event);
  });
}

function emitSnapshot(): void {
  emit({ type: 'snapshot', snapshot: simulatedSnapshot() });
}

function simulatedSnapshot(): EngineSnapshot {
  const current = findEvent(liveEventId);
  const active = findEvent(stagedEventId) ?? current;
  return {
    engineSessionId: 'browser-simulation',
    engineVersion: '0.1.0-simulated',
    protocolVersion: 1,
    revision: simulationRevision.toString(),
    tick: simulationTick.toString(),
    clockSource: 'deterministic-manual-clock',
    monotonicMs: ((simulationTick * 1000n) / 70_560_000n).toString(),
    playbackMode,
    transportState,
    outputsArmed,
    activeGroupId: active?.group.id ?? null,
    liveEventId,
    stagedEventId,
    eventElapsedTick: eventElapsedTick.toString(),
    eventDurationTick: current?.event.durationTick ?? '0',
    lastCommandSequence,
    lastCommandId,
    audio: {
      backend: 'Browser simulation',
      deviceId: simulatedAudioProfile.deviceId,
      deviceName: 'Simulated 16-channel audio',
      sampleRate: simulatedAudioProfile.sampleRate,
      channels: simulatedAudioProfile.channels,
      bufferFrames: simulatedAudioProfile.bufferFrames ?? 0,
      samplePosition: (
        (eventElapsedTick * BigInt(simulatedAudioProfile.sampleRate)) /
        70_560_000n
      ).toString(),
      projectTick: eventElapsedTick.toString(),
      underflows: '0',
      streamErrors: '0',
      callbackLoad: transportState === 'playing' ? 0.08 : 0,
      queueDepthFrames: transportState === 'playing' ? '24000' : '0',
      online: true,
      recovering: false,
      playing: transportState === 'playing',
      peaks: Array.from({ length: simulatedAudioProfile.channels }, (_, index) =>
        transportState === 'playing' ? Math.max(0.04, 0.58 - index * 0.025) : 0,
      ),
      mediaReady: simulationProject?.assets.filter((asset) => asset.kind === 'audio').length ?? 0,
      mediaFaults: 0,
      fault: '',
      profileBackend: simulatedAudioProfile.backend,
      profileDeviceId: simulatedAudioProfile.deviceId,
      monitoring: true,
      trackPeaks:
        active?.event.tracks
          .filter((track) => track.type === 'audio')
          .map((track, index) => ({
            trackId: track.id,
            peak:
              transportState === 'playing' && !track.muted ? Math.max(0.08, 0.68 - index * 0.1) : 0,
          })) ?? [],
    },
    video: {
      backend: 'Browser media simulation',
      decoderAvailable: true,
      outputOnline: true,
      outputName: 'WebView stage preview',
      playing: transportState === 'playing',
      preRollReady: true,
      queuedFrames: transportState === 'playing' ? '6' : '0',
      presentedFrames: ((eventElapsedTick * 30n) / 70_560_000n).toString(),
      droppedFrames: '0',
      lateFrames: '0',
      decodeErrors: '0',
      mediaReady: simulationProject?.assets.filter((asset) => asset.kind === 'video').length ?? 0,
      mediaFaults: 0,
      previewFrameNumber: ((eventElapsedTick * 30n) / 70_560_000n).toString(),
      previewPtsTick: eventElapsedTick.toString(),
      previewWidth: simulationProject?.meta.canvas.width ?? 1920,
      previewHeight: simulationProject?.meta.canvas.height ?? 1080,
      fault: '',
      gpuUploadErrors: '0',
      outputs: [
        {
          outputTargetId: 'display-1',
          outputName: 'WebView stage preview',
          online: true,
          presentedFrames: ((eventElapsedTick * 30n) / 70_560_000n).toString(),
          droppedFrames: '0',
        },
      ],
    },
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
        name: 'Virtual DMX only',
        online: true,
        detail: '16 simulated universes · no hardware opened',
      },
      {
        id: 'sim-control',
        kind: 'control',
        name: 'Simulated command sink',
        online: true,
        detail: 'Commands logged, never transmitted',
      },
    ],
  };
}

function simulatedAudioInventory(requestId: string): AudioDeviceInventory {
  return {
    requestId,
    asioCompiled: false,
    error: '',
    devices: [
      {
        id: 'wasapi:sim-audio',
        backend: 'wasapi',
        nativeId: 'sim-audio',
        name: 'Simulated 16-channel audio',
        isDefault: true,
        defaultSampleRate: 48_000,
        defaultChannels: 16,
        defaultSampleFormat: 'f32',
        isAvailable: true,
        availabilityError: '',
        streamOptions: [
          {
            channels: 16,
            sampleFormat: 'f32',
            minimumSampleRate: 44_100,
            maximumSampleRate: 96_000,
            minimumBufferFrames: 32,
            maximumBufferFrames: 2048,
            isDefault: true,
          },
        ],
      },
    ],
  };
}
