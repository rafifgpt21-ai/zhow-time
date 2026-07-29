export const PROJECT_TICKS_PER_SECOND = 70_560_000n;

export type EngineConnection = 'connecting' | 'connected' | 'degraded' | 'disconnected';

export interface DeviceStatus {
  id: string;
  kind: 'audio' | 'video' | 'dmx' | 'control';
  name: string;
  online: boolean;
  detail: string;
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
}

export type EngineEvent =
  | { type: 'connection'; status: EngineConnection; message: string }
  | { type: 'snapshot'; snapshot: EngineSnapshot };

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
