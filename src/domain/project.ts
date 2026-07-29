import { type ErrorObject } from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

import projectSchema from '../../schemas/project-v1.schema.json';

export const PROJECT_SCHEMA_VERSION = 1 as const;
export const PROJECT_TICKS_PER_SECOND = 70_560_000n;

export interface FrameRate {
  numerator: 24000 | 25000 | 30000 | 50000 | 60000;
  denominator: 1000 | 1001;
  dropFrame: boolean;
}

export interface ProjectMeta {
  title: string;
  description: string | null;
  createdAt: string;
  modifiedAt: string;
  appVersion: string;
  frameRate: FrameRate;
  sampleRate: 44100 | 48000 | 96000;
  canvas: {
    width: number;
    height: number;
  };
}

export interface ProjectSettings {
  masterVolume: number;
  masterOpacity: number;
  masterDimmer: number;
}

export interface TempoSegment {
  startTick: string;
  microsecondsPerQuarter: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: 1 | 2 | 4 | 8 | 16 | 32;
}

export interface ProjectAsset {
  id: string;
  kind: 'video' | 'audio' | 'image' | 'other';
  displayName: string;
  relativePath?: string;
  absolutePathHint?: string;
  byteLength: string;
  sha256?: string;
}

export interface ProjectTrack {
  id: string;
  name: string;
  type: 'video' | 'audio' | 'dmx' | 'command';
  enabled: boolean;
  muted: boolean;
  locked: boolean;
  audio?: {
    assetId?: string;
    gainDb: number;
    pan: number;
    outputChannels: number[];
  };
}

export interface PlaybackEvent {
  id: string;
  name: string;
  durationTick: string;
  nextAction: 'autoAdvance' | 'waitForGo' | 'loopEvent' | 'stop';
  tracks: ProjectTrack[];
}

export interface EventGroup {
  id: string;
  name: string;
  color: string;
  events: PlaybackEvent[];
}

export interface ZhowProject {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  projectId: string;
  meta: ProjectMeta;
  settings: ProjectSettings;
  tempoMap: TempoSegment[];
  assets: ProjectAsset[];
  eventGroups: EventGroup[];
}

export interface NewProjectInput {
  title: string;
  description?: string;
  frameRate: FrameRate;
  sampleRate: 44100 | 48000 | 96000;
  canvasWidth: number;
  canvasHeight: number;
  bpm: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: 1 | 2 | 4 | 8 | 16 | 32;
}

export interface ValidationIssue {
  path: string;
  message: string;
}

const ajv = new Ajv2020({
  allErrors: true,
  strict: true,
});
addFormats(ajv);
const validateSchema = ajv.compile(projectSchema);

export function createProject(
  input: NewProjectInput,
  options: { id?: string; now?: Date } = {},
): ZhowProject {
  const now = (options.now ?? new Date()).toISOString();
  const bpm = clamp(input.bpm, 1, 999);

  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    projectId: options.id ?? crypto.randomUUID(),
    meta: {
      title: input.title.trim(),
      description: input.description?.trim() || null,
      createdAt: now,
      modifiedAt: now,
      appVersion: '0.1.0',
      frameRate: input.frameRate,
      sampleRate: input.sampleRate,
      canvas: {
        width: input.canvasWidth,
        height: input.canvasHeight,
      },
    },
    settings: {
      masterVolume: 1,
      masterOpacity: 1,
      masterDimmer: 1,
    },
    tempoMap: [
      {
        startTick: '0',
        microsecondsPerQuarter: Math.round(60_000_000 / bpm),
        timeSignatureNumerator: input.timeSignatureNumerator,
        timeSignatureDenominator: input.timeSignatureDenominator,
      },
    ],
    assets: [],
    eventGroups: [],
  };
}

export function parseProject(source: string): ZhowProject {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new ProjectValidationError([
      {
        path: '/',
        message: error instanceof Error ? error.message : 'Project JSON is invalid',
      },
    ]);
  }

  const issues = validateProject(value);
  if (issues.length > 0) {
    throw new ProjectValidationError(issues);
  }
  return value as ZhowProject;
}

export function validateProject(value: unknown): ValidationIssue[] {
  if (!validateSchema(value)) {
    return (validateSchema.errors ?? []).map(schemaErrorToIssue);
  }

  const project = value as unknown as ZhowProject;
  const issues: ValidationIssue[] = [];
  const ids = new Set<string>();

  addUniqueId(ids, project.projectId, '/projectId', issues);

  if (!isSupportedFrameRate(project.meta.frameRate)) {
    issues.push({
      path: '/meta/frameRate',
      message: 'Unsupported frame-rate combination',
    });
  }

  if (!Number.isFinite(project.settings.masterVolume)) {
    issues.push({ path: '/settings/masterVolume', message: 'Master volume must be finite' });
  }

  let previousTempoTick: bigint | null = null;
  project.tempoMap.forEach((segment, index) => {
    const tick = BigInt(segment.startTick);
    if (previousTempoTick !== null && tick <= previousTempoTick) {
      issues.push({
        path: `/tempoMap/${index}/startTick`,
        message: 'Tempo segments must be strictly ordered',
      });
    }
    previousTempoTick = tick;
  });

  project.assets.forEach((asset, index) => {
    addUniqueId(ids, asset.id, `/assets/${index}/id`, issues);
  });

  project.eventGroups.forEach((group, groupIndex) => {
    addUniqueId(ids, group.id, `/eventGroups/${groupIndex}/id`, issues);
    group.events.forEach((event, eventIndex) => {
      addUniqueId(ids, event.id, `/eventGroups/${groupIndex}/events/${eventIndex}/id`, issues);
      if (BigInt(event.durationTick) <= 0n) {
        issues.push({
          path: `/eventGroups/${groupIndex}/events/${eventIndex}/durationTick`,
          message: 'Event duration must be positive',
        });
      }
      event.tracks.forEach((track, trackIndex) => {
        const trackPath = `/eventGroups/${groupIndex}/events/${eventIndex}/tracks/${trackIndex}`;
        addUniqueId(ids, track.id, `${trackPath}/id`, issues);
        if (track.audio && track.type !== 'audio') {
          issues.push({
            path: `${trackPath}/audio`,
            message: 'Audio settings are valid only on audio tracks',
          });
        }
        if (track.audio?.assetId) {
          const asset = project.assets.find((candidate) => candidate.id === track.audio?.assetId);
          if (!asset || asset.kind !== 'audio') {
            issues.push({
              path: `${trackPath}/audio/assetId`,
              message: 'Audio track must reference an audio asset in this project',
            });
          }
        }
      });
    });
  });

  return issues;
}

export function serializeProject(project: ZhowProject): string {
  const issues = validateProject(project);
  if (issues.length > 0) {
    throw new ProjectValidationError(issues);
  }
  return `${JSON.stringify(project, null, 2)}\n`;
}

export function markProjectModified(project: ZhowProject, now = new Date()): ZhowProject {
  return {
    ...project,
    meta: {
      ...project.meta,
      modifiedAt: now.toISOString(),
    },
  };
}

export function createPhaseTwoDemoShow(project: ZhowProject): ZhowProject {
  const seconds = (value: number) => (PROJECT_TICKS_PER_SECOND * BigInt(value)).toString();
  const tracks = (label: string): ProjectTrack[] =>
    (['video', 'audio', 'dmx', 'command'] as const).map((type) => ({
      id: crypto.randomUUID(),
      name: `${label} ${type}`,
      type,
      enabled: true,
      muted: false,
      locked: false,
      ...(type === 'audio'
        ? {
            audio: {
              gainDb: 0,
              pan: 0,
              outputChannels: [1, 2],
            },
          }
        : {}),
    }));
  const event = (
    name: string,
    durationSeconds: number,
    nextAction: PlaybackEvent['nextAction'],
  ): PlaybackEvent => ({
    id: crypto.randomUUID(),
    name,
    durationTick: seconds(durationSeconds),
    nextAction,
    tracks: tracks(name),
  });

  return markProjectModified({
    ...project,
    eventGroups: [
      {
        id: crypto.randomUUID(),
        name: 'Preset & Opening',
        color: '#42c9bb',
        events: [
          event('House Open', 8, 'autoAdvance'),
          event('Opening Preset', 5, 'waitForGo'),
          event('Walk In', 10, 'autoAdvance'),
          event('Welcome', 7, 'waitForGo'),
        ],
      },
      {
        id: crypto.randomUUID(),
        name: 'Main Show',
        color: '#e8a64a',
        events: [
          event('Act One', 12, 'loopEvent'),
          event('Intermission', 8, 'waitForGo'),
          event('Finale', 10, 'autoAdvance'),
          event('Curtain Call', 6, 'stop'),
        ],
      },
    ],
  });
}

export function missingAssets(project: ZhowProject): ProjectAsset[] {
  return project.assets.filter((asset) => !asset.relativePath && !asset.absolutePathHint);
}

export class ProjectValidationError extends Error {
  constructor(public readonly issues: ValidationIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join('\n'));
    this.name = 'ProjectValidationError';
  }
}

function schemaErrorToIssue(error: ErrorObject): ValidationIssue {
  return {
    path: error.instancePath || '/',
    message: error.message ?? 'Schema validation failed',
  };
}

function addUniqueId(ids: Set<string>, id: string, path: string, issues: ValidationIssue[]): void {
  if (ids.has(id)) {
    issues.push({ path, message: `Duplicate identifier ${id}` });
  } else {
    ids.add(id);
  }
}

function isSupportedFrameRate(rate: FrameRate): boolean {
  const key = `${rate.numerator}/${rate.denominator}`;
  const supported = new Set([
    '24000/1000',
    '25000/1000',
    '30000/1001',
    '30000/1000',
    '50000/1000',
    '60000/1001',
    '60000/1000',
  ]);
  const dropFrameAllowed = key === '30000/1001' || key === '60000/1001';
  return supported.has(key) && (!rate.dropFrame || dropFrameAllowed);
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}
