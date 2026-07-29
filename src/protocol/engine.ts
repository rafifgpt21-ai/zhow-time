export const PROJECT_TICKS_PER_SECOND = 70_560_000n;

export type EngineConnection = 'connecting' | 'connected' | 'degraded' | 'disconnected';
export type PlaybackMode = 'edit' | 'rehearsal' | 'live';
export type TransportState = 'stopped' | 'playing' | 'paused' | 'waiting';

export interface DeviceStatus {
  id: string;
  kind: 'audio' | 'video' | 'dmx' | 'control';
  name: string;
  online: boolean;
  detail: string;
}

export interface AudioStatus {
  backend: string;
  deviceId: string;
  deviceName: string;
  sampleRate: number;
  channels: number;
  bufferFrames: number;
  samplePosition: string;
  projectTick: string;
  underflows: string;
  streamErrors: string;
  callbackLoad: number;
  queueDepthFrames: string;
  online: boolean;
  recovering: boolean;
  playing: boolean;
  peaks: number[];
  mediaReady: number;
  mediaFaults: number;
  fault: string;
}

export interface EngineSnapshot {
  engineSessionId: string;
  engineVersion: string;
  protocolVersion: number;
  revision: string;
  tick: string;
  clockSource: string;
  monotonicMs: string;
  devices: DeviceStatus[];
  playbackMode: PlaybackMode;
  transportState: TransportState;
  outputsArmed: boolean;
  activeGroupId: string | null;
  liveEventId: string | null;
  stagedEventId: string | null;
  eventElapsedTick: string;
  eventDurationTick: string;
  lastCommandSequence: string;
  lastCommandId: string;
  audio: AudioStatus | null;
}

export interface PlaybackCommandResult {
  commandId: string;
  sequence: string;
  accepted: boolean;
  duplicate: boolean;
  message: string;
}

export interface PlaybackCommand {
  commandId: string;
  sequence: string;
  action: 'go' | 'pause' | 'resume' | 'stop' | 'previous' | 'stage' | 'setMode' | 'setArmed';
  eventId?: string;
  mode?: PlaybackMode;
  armed?: boolean;
}

export type EngineEvent =
  | { type: 'connection'; status: EngineConnection; message: string }
  | { type: 'snapshot'; snapshot: EngineSnapshot }
  | { type: 'commandResult'; result: PlaybackCommandResult };

export function formatTick(tick: string): string {
  const value = BigInt(tick);
  const wholeSeconds = value / PROJECT_TICKS_PER_SECOND;
  const hours = wholeSeconds / 3600n;
  const minutes = (wholeSeconds % 3600n) / 60n;
  const seconds = wholeSeconds % 60n;
  const milliseconds = ((value % PROJECT_TICKS_PER_SECOND) * 1000n) / PROJECT_TICKS_PER_SECOND;

  return `${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}.${pad(milliseconds, 3)}`;
}

function pad(value: bigint, length: number): string {
  return value.toString().padStart(length, '0');
}
