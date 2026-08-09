export const PROJECT_TICKS_PER_SECOND = 70_560_000n;

export type EngineConnection = 'connecting' | 'connected' | 'degraded' | 'disconnected';
export type PlaybackMode = 'edit' | 'rehearsal' | 'live';
export type TransportState = 'stopped' | 'playing' | 'paused' | 'waiting';
export type AudioBackend = 'wasapi' | 'asio';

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
  profileBackend: string;
  profileDeviceId: string;
  monitoring: boolean;
  trackPeaks: AudioTrackPeak[];
}

export interface AudioTrackPeak {
  trackId: string;
  peak: number;
}

export interface AudioStreamOption {
  channels: number;
  sampleFormat: string;
  minimumSampleRate: number;
  maximumSampleRate: number;
  minimumBufferFrames: number;
  maximumBufferFrames: number;
  isDefault: boolean;
}

export interface AudioDeviceDescriptor {
  id: string;
  backend: string;
  nativeId: string;
  name: string;
  isDefault: boolean;
  defaultSampleRate: number;
  defaultChannels: number;
  defaultSampleFormat: string;
  streamOptions: AudioStreamOption[];
  isAvailable: boolean;
  availabilityError: string;
}

export interface AudioDeviceInventory {
  requestId: string;
  devices: AudioDeviceDescriptor[];
  asioCompiled: boolean;
  error: string;
}

export interface AudioProfile {
  backend: AudioBackend;
  deviceId: string;
  sampleRate: number;
  channels: number;
  sampleFormat: string;
  bufferFrames: number | null;
}

export interface AudioConfigurationResult {
  requestId: string;
  accepted: boolean;
  message: string;
  activeProfile: AudioProfile | null;
}

export interface AudioTestToneResult {
  requestId: string;
  accepted: boolean;
  message: string;
  channel: number;
  playing: boolean;
}

export interface AudioControlPanelResult {
  requestId: string;
  accepted: boolean;
  message: string;
}

export interface VideoStatus {
  backend: string;
  decoderAvailable: boolean;
  outputOnline: boolean;
  outputName: string;
  playing: boolean;
  preRollReady: boolean;
  queuedFrames: string;
  presentedFrames: string;
  droppedFrames: string;
  lateFrames: string;
  decodeErrors: string;
  mediaReady: number;
  mediaFaults: number;
  previewFrameNumber: string;
  previewPtsTick: string;
  previewWidth: number;
  previewHeight: number;
  fault: string;
  gpuUploadErrors: string;
  outputs: VideoOutputStatus[];
}

export interface VideoOutputStatus {
  outputTargetId: string;
  outputName: string;
  online: boolean;
  presentedFrames: string;
  droppedFrames: string;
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
  video: VideoStatus | null;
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
  action:
    | 'go'
    | 'playEvent'
    | 'pause'
    | 'resume'
    | 'stop'
    | 'previous'
    | 'stage'
    | 'setMode'
    | 'setArmed';
  eventId?: string;
  mode?: PlaybackMode;
  armed?: boolean;
}

export type EngineEvent =
  | { type: 'connection'; status: EngineConnection; message: string }
  | { type: 'snapshot'; snapshot: EngineSnapshot }
  | { type: 'commandResult'; result: PlaybackCommandResult }
  | { type: 'audioInventory'; inventory: AudioDeviceInventory }
  | { type: 'audioConfigurationResult'; result: AudioConfigurationResult }
  | { type: 'audioTestToneResult'; result: AudioTestToneResult }
  | { type: 'audioControlPanelResult'; result: AudioControlPanelResult };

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
