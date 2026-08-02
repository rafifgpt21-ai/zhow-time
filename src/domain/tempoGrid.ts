import {
  PROJECT_TICKS_PER_SECOND,
  type GridPolicy,
  type PlaybackEvent,
  type TempoClip,
} from './project';

export type TempoGridLineKind = 'bar' | 'beat' | 'subdivision';

export interface TempoGridLine {
  tick: bigint;
  kind: TempoGridLineKind;
  clipId: string;
  barNumber: number;
  beatNumber: number;
}

export type TempoGridDivision = GridPolicy['division'];
export type TempoSnapDirection = 'nearest' | 'backward' | 'forward';

/**
 * Projects the event-local tempo clips into absolute tick positions. Gaps are
 * intentionally omitted so callers can retain their ordinary time grid there.
 */
export function buildTempoGridLines(
  event: PlaybackEvent,
  division: TempoGridDivision = 'sixteenth',
): TempoGridLine[] {
  const tempoTrack = event.tracks.find((track) => track.type === 'tempo');
  if (!tempoTrack?.tempo) return [];

  const lines = new Map<string, TempoGridLine>();
  for (const clip of tempoTrack.tempo.clips) {
    const start = BigInt(clip.startTick);
    const end = start + BigInt(clip.durationTick);
    const quarterTicks = quarterTicksFor(clip);
    const beatTicks = (quarterTicks * 4n) / BigInt(clip.timeSignatureDenominator);
    const barTicks = beatTicks * BigInt(clip.timeSignatureNumerator);
    const selectedTicks = subdivisionTicks(division, quarterTicks, beatTicks, barTicks);
    if (start >= end || beatTicks <= 0n || selectedTicks <= 0n) continue;

    // Bars and beats remain visible for every musical island. Finer divisions
    // add subdivisions, while coarser selections never hide beat boundaries.
    const step = selectedTicks < beatTicks ? selectedTicks : beatTicks;
    for (let tick = start; tick < end; tick += step) {
      const offset = tick - start;
      const beatIndex = offset / beatTicks;
      const isBar = offset % barTicks === 0n;
      const isBeat = offset % beatTicks === 0n;
      const kind: TempoGridLineKind = isBar ? 'bar' : isBeat ? 'beat' : 'subdivision';
      if (division === 'bar' && !isBar) continue;
      if (division === 'beat' && !isBeat) continue;
      if (division !== 'bar' && division !== 'beat' && !isBeat && selectedTicks >= beatTicks) {
        continue;
      }
      const line: TempoGridLine = {
        tick,
        kind,
        clipId: clip.id,
        barNumber: clip.firstBarNumber + Number(offset / barTicks),
        beatNumber: Number(beatIndex % BigInt(clip.timeSignatureNumerator)) + 1,
      };
      const key = tick.toString();
      const existing = lines.get(key);
      if (!existing || linePriority(line.kind) > linePriority(existing.kind)) {
        lines.set(key, line);
      }
    }
  }
  return [...lines.values()].sort((left, right) =>
    left.tick < right.tick ? -1 : left.tick > right.tick ? 1 : 0,
  );
}

export function snapToTempoGrid(
  event: PlaybackEvent,
  requestedTick: bigint,
  division: TempoGridDivision = 'beat',
  direction: TempoSnapDirection = 'nearest',
): bigint {
  const bounded = clampTick(requestedTick, 0n, BigInt(event.durationTick));
  const clip = event.tracks
    .find((track) => track.type === 'tempo')
    ?.tempo?.clips.find((candidate) => {
      const start = BigInt(candidate.startTick);
      return bounded >= start && bounded < start + BigInt(candidate.durationTick);
    });
  if (!clip) return bounded;

  const lines = buildTempoGridLines(event, division).filter((line) => line.clipId === clip.id);
  if (lines.length === 0) return bounded;
  if (direction === 'backward') {
    const previous = lines.filter((line) => line.tick <= bounded).at(-1);
    return previous?.tick ?? bounded;
  }
  if (direction === 'forward') {
    const next = lines.find((line) => line.tick >= bounded);
    return next?.tick ?? bounded;
  }
  let nearest = lines[0].tick;
  let distance = absBigInt(bounded - nearest);
  for (const line of lines.slice(1)) {
    const nextDistance = absBigInt(bounded - line.tick);
    if (nextDistance < distance) {
      nearest = line.tick;
      distance = nextDistance;
    }
  }
  return clampTick(
    nearest,
    BigInt(clip.startTick),
    BigInt(clip.startTick) + BigInt(clip.durationTick),
  );
}

export function bpmFromTempoClip(clip: TempoClip): number {
  return Math.round(60_000_000 / clip.microsecondsPerQuarter);
}

export function microsecondsPerQuarterFromBpm(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm <= 0) throw new Error('Tempo BPM must be positive');
  return Math.round(60_000_000 / bpm);
}

function quarterTicksFor(clip: TempoClip): bigint {
  return (PROJECT_TICKS_PER_SECOND * BigInt(clip.microsecondsPerQuarter)) / 1_000_000n;
}

function subdivisionTicks(
  division: TempoGridDivision,
  quarterTicks: bigint,
  beatTicks: bigint,
  barTicks: bigint,
): bigint {
  switch (division) {
    case 'bar':
      return barTicks;
    case 'beat':
      return beatTicks;
    case 'half':
      return quarterTicks * 2n;
    case 'quarter':
      return quarterTicks;
    case 'eighth':
      return quarterTicks / 2n;
    case 'sixteenth':
      return quarterTicks / 4n;
    case 'thirtySecond':
      return quarterTicks / 8n;
    case 'eighthTriplet':
      return quarterTicks / 3n;
    case 'sixteenthTriplet':
      return quarterTicks / 6n;
  }
}

function linePriority(kind: TempoGridLineKind): number {
  return kind === 'bar' ? 3 : kind === 'beat' ? 2 : 1;
}

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function clampTick(value: bigint, minimum: bigint, maximum: bigint): bigint {
  return value < minimum ? minimum : value > maximum ? maximum : value;
}
