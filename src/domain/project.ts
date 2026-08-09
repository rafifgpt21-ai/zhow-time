import { type ErrorObject } from 'ajv';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

import projectV1Schema from '../../schemas/project-v1.schema.json';
import projectSchema from '../../schemas/project-v2.schema.json';

export const PROJECT_SCHEMA_VERSION = 2 as const;
export const PROJECT_TICKS_PER_SECOND = 70_560_000n;

export const VIDEO_OUTPUT_TARGETS = [
  { id: 'display-1', label: 'HDMI 1 · Main LED' },
  { id: 'display-2', label: 'HDMI 2 · Stage Backdrop' },
  { id: 'display-3', label: 'Display 3' },
  { id: 'display-4', label: 'Display 4' },
] as const;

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

export interface ProjectAsset {
  id: string;
  kind: 'video' | 'audio' | 'image' | 'other';
  displayName: string;
  binId?: string;
  durationTick?: string;
  keywords?: string[];
  relativePath?: string;
  absolutePathHint?: string;
  byteLength: string;
  sha256?: string;
}

export interface AssetBin {
  id: string;
  name: string;
  parentId?: string;
}

export interface ProjectTrack {
  id: string;
  name: string;
  type: 'tempo' | 'video' | 'audio' | 'dmx' | 'command';
  enabled?: boolean;
  muted?: boolean;
  locked: boolean;
  audio?: {
    assetId?: string;
    gainDb: number;
    pan: number;
    outputChannels: number[];
  };
  tempo?: {
    clips: TempoClip[];
  };
  gridPolicy?: GridPolicy;
  clips?: MediaClip[];
  video?: VideoTrackSettings;
}

export interface MediaClip {
  id: string;
  assetId: string;
  startTick: string;
  durationTick: string;
  sourceInTick: string;
  playbackRate: number;
  fadeInTick: string;
  fadeOutTick: string;
}

export interface VideoTrackSettings {
  outputTargetId: string;
}

export interface TempoClip {
  id: string;
  startTick: string;
  durationTick: string;
  microsecondsPerQuarter: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: 1 | 2 | 4 | 8 | 16 | 32;
  firstBarNumber: number;
  pickupOffsetTick: string;
  continueGridFromPrevious: boolean;
}

export interface GridPolicy {
  division:
    | 'bar'
    | 'beat'
    | 'half'
    | 'quarter'
    | 'eighth'
    | 'sixteenth'
    | 'thirtySecond'
    | 'eighthTriplet'
    | 'sixteenthTriplet';
  editSnap: boolean;
  runtimeQuantize: boolean;
  musicalLockDefault: boolean;
}

export interface PlaybackEvent {
  id: string;
  name: string;
  durationTick: string;
  nextAction: 'autoAdvance' | 'waitForGo' | 'loopEvent' | 'stop';
  tracks: ProjectTrack[];
  markers?: Marker[];
  loop?: LoopRange;
}

export interface Marker {
  id: string;
  name: string;
  tick: string;
  color: string;
}

export interface LoopRange {
  startTick: string;
  endTick: string;
  enabledByDefault: boolean;
  exitQuantization: 'immediate' | 'beat' | 'bar';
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
  assets: ProjectAsset[];
  assetBins?: AssetBin[];
  eventGroups: EventGroup[];
}

interface LegacyTempoSegment {
  startTick: string;
  microsecondsPerQuarter: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: 1 | 2 | 4 | 8 | 16 | 32;
}

type LegacyProjectV1 = Omit<ZhowProject, 'schemaVersion'> & {
  schemaVersion: 1;
  tempoMap: LegacyTempoSegment[];
};

export interface NewProjectInput {
  title: string;
  description?: string;
  frameRate: FrameRate;
  sampleRate: 44100 | 48000 | 96000;
  canvasWidth: number;
  canvasHeight: number;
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
ajv.addSchema(projectV1Schema);
const validateSchema = ajv.compile(projectSchema);
const validateV1Schema = ajv.getSchema(projectV1Schema.$id);

export function createProject(
  input: NewProjectInput,
  options: { id?: string; now?: Date } = {},
): ZhowProject {
  const now = (options.now ?? new Date()).toISOString();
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
    assets: [],
    assetBins: [],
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

  const normalized =
    isRecord(value) && value.schemaVersion === 1
      ? migrateProjectV1(value)
      : normalizeVideoOutputBindings(value);
  const issues = validateProject(normalized);
  if (issues.length > 0) {
    throw new ProjectValidationError(issues);
  }
  return normalized as ZhowProject;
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

  project.assets.forEach((asset, index) => {
    addUniqueId(ids, asset.id, `/assets/${index}/id`, issues);
  });

  const assetBinIds = new Set((project.assetBins ?? []).map((bin) => bin.id));
  project.assetBins?.forEach((bin, index) => {
    addUniqueId(ids, bin.id, `/assetBins/${index}/id`, issues);
    if (bin.parentId && !assetBinIds.has(bin.parentId)) {
      issues.push({
        path: `/assetBins/${index}/parentId`,
        message: 'Asset bin parent must reference another bin',
      });
    }
    const visited = new Set<string>([bin.id]);
    let parentId = bin.parentId;
    while (parentId) {
      if (visited.has(parentId)) {
        issues.push({
          path: `/assetBins/${index}/parentId`,
          message: 'Asset bins cannot contain a parent cycle',
        });
        break;
      }
      visited.add(parentId);
      parentId = project.assetBins?.find((candidate) => candidate.id === parentId)?.parentId;
    }
  });
  project.assets.forEach((asset, index) => {
    if (asset.binId && !assetBinIds.has(asset.binId)) {
      issues.push({
        path: `/assets/${index}/binId`,
        message: 'Asset bin must reference an existing bin',
      });
    }
  });

  project.eventGroups.forEach((group, groupIndex) => {
    addUniqueId(ids, group.id, `/eventGroups/${groupIndex}/id`, issues);
    group.events.forEach((event, eventIndex) => {
      const eventPath = `/eventGroups/${groupIndex}/events/${eventIndex}`;
      addUniqueId(ids, event.id, `/eventGroups/${groupIndex}/events/${eventIndex}/id`, issues);
      if (BigInt(event.durationTick) <= 0n) {
        issues.push({
          path: `/eventGroups/${groupIndex}/events/${eventIndex}/durationTick`,
          message: 'Event duration must be positive',
        });
      }
      event.markers?.forEach((marker, markerIndex) => {
        const markerPath = `${eventPath}/markers/${markerIndex}`;
        addUniqueId(ids, marker.id, `${markerPath}/id`, issues);
        const tick = BigInt(marker.tick);
        if (
          !marker.name.trim() ||
          marker.name.length > 200 ||
          tick < 0n ||
          tick > BigInt(event.durationTick) ||
          !/^#[0-9a-fA-F]{6}$/.test(marker.color)
        ) {
          issues.push({
            path: markerPath,
            message: 'Marker must have a valid name, color, and event-bounded tick',
          });
        }
      });
      if (event.loop) {
        const start = BigInt(event.loop.startTick);
        const end = BigInt(event.loop.endTick);
        if (
          start < 0n ||
          end <= start ||
          end > BigInt(event.durationTick) ||
          !['immediate', 'beat', 'bar'].includes(event.loop.exitQuantization)
        ) {
          issues.push({
            path: `${eventPath}/loop`,
            message: 'Loop range must be ordered and bounded by the event',
          });
        }
      }
      const tempoTrackIndexes = event.tracks
        .map((track, index) => (track.type === 'tempo' ? index : -1))
        .filter((index) => index >= 0);
      if (tempoTrackIndexes.length > 1 || tempoTrackIndexes.some((index) => index !== 0)) {
        issues.push({
          path: `${eventPath}/tracks`,
          message: 'An event may have one Tempo Track and it must be first',
        });
      }
      event.tracks.forEach((track, trackIndex) => {
        const trackPath = `${eventPath}/tracks/${trackIndex}`;
        addUniqueId(ids, track.id, `${trackPath}/id`, issues);
        if (track.type === 'tempo') {
          if (
            !track.tempo ||
            track.audio ||
            track.gridPolicy ||
            track.video ||
            (track.clips?.length ?? 0) > 0 ||
            track.enabled !== undefined ||
            track.muted !== undefined
          ) {
            issues.push({
              path: trackPath,
              message: 'Tempo Track has invalid structural settings',
            });
          }
          let previousEnd: bigint | null = null;
          track.tempo?.clips.forEach((clip, clipIndex) => {
            const clipPath = `${trackPath}/tempo/clips/${clipIndex}`;
            addUniqueId(ids, clip.id, `${clipPath}/id`, issues);
            const start = BigInt(clip.startTick);
            const duration = BigInt(clip.durationTick);
            const end = start + duration;
            const invalid =
              start < 0n ||
              duration <= 0n ||
              end > BigInt(event.durationTick) ||
              (previousEnd !== null && start < previousEnd) ||
              absBigInt(BigInt(clip.pickupOffsetTick)) > duration ||
              (clip.continueGridFromPrevious && previousEnd !== start);
            if (invalid) {
              issues.push({
                path: clipPath,
                message: 'Tempo Clip must be event-bounded, ordered, and non-overlapping',
              });
            }
            previousEnd = end;
          });
        } else {
          if (track.tempo) {
            issues.push({
              path: `${trackPath}/tempo`,
              message: 'Tempo settings are valid only on the Tempo Track',
            });
          }
          if (typeof track.enabled !== 'boolean' || typeof track.muted !== 'boolean') {
            issues.push({
              path: trackPath,
              message: 'Content tracks require enabled and muted state',
            });
          }
        }
        if (track.video && track.type !== 'video') {
          issues.push({
            path: `${trackPath}/video`,
            message: 'Video composition settings are valid only on video tracks',
          });
        }
        if (track.type === 'video' && !track.video) {
          issues.push({
            path: `${trackPath}/video`,
            message: 'Video tracks require a physical output target binding',
          });
        }
        if (track.video && track.type === 'video') {
          const outputTargetId = track.video.outputTargetId.trim();
          if (!outputTargetId) {
            issues.push({
              path: `${trackPath}/video/outputTargetId`,
              message: 'Video tracks require a physical output target binding',
            });
          }
        }
        if ((track.clips?.length ?? 0) > 0 && !['audio', 'video'].includes(track.type)) {
          issues.push({
            path: `${trackPath}/clips`,
            message: 'Media clips are valid only on audio and video tracks',
          });
        }
        let previousClipEnd: bigint | null = null;
        track.clips?.forEach((clip, clipIndex) => {
          const clipPath = `${trackPath}/clips/${clipIndex}`;
          addUniqueId(ids, clip.id, `${clipPath}/id`, issues);
          const start = BigInt(clip.startTick);
          const duration = BigInt(clip.durationTick);
          const end = start + duration;
          const asset = project.assets.find((candidate) => candidate.id === clip.assetId);
          const assetMatches =
            asset &&
            ((track.type === 'audio' && asset.kind === 'audio') ||
              (track.type === 'video' && asset.kind === 'video'));
          if (
            start < 0n ||
            duration <= 0n ||
            end > BigInt(event.durationTick) ||
            BigInt(clip.sourceInTick) < 0n ||
            BigInt(clip.fadeInTick) < 0n ||
            BigInt(clip.fadeOutTick) < 0n ||
            BigInt(clip.fadeInTick) > duration ||
            BigInt(clip.fadeOutTick) > duration ||
            (previousClipEnd !== null && start < previousClipEnd) ||
            !Number.isFinite(clip.playbackRate) ||
            clip.playbackRate < 0.05 ||
            clip.playbackRate > 8 ||
            !assetMatches
          ) {
            issues.push({
              path: clipPath,
              message: 'Media Clip must be bounded, ordered, non-overlapping, and type-matched',
            });
          }
          previousClipEnd = end;
        });
        if (track.type === 'video' && track.video) {
          const targetPath = `${trackPath}/video/outputTargetId`;
          const targetId = track.video.outputTargetId;
          const eventTargets = event.tracks
            .slice(0, trackIndex)
            .filter((candidate) => candidate.type === 'video' && candidate.video)
            .map((candidate) => candidate.video?.outputTargetId);
          if (eventTargets.includes(targetId)) {
            issues.push({
              path: targetPath,
              message: `Output target ${targetId} is already assigned to another video track`,
            });
          }
        }
        if (
          track.gridPolicy &&
          (track.gridPolicy.editSnap ||
            track.gridPolicy.runtimeQuantize ||
            track.gridPolicy.musicalLockDefault) &&
          tempoTrackIndexes.length === 0
        ) {
          issues.push({
            path: `${trackPath}/gridPolicy`,
            message: 'An active Grid Policy requires a Tempo Track in the same event',
          });
        }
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

export function migrateProjectV1(value: unknown): ZhowProject {
  if (!validateV1Schema || !validateV1Schema(value)) {
    throw new ProjectValidationError((validateV1Schema?.errors ?? []).map(schemaErrorToIssue));
  }
  const legacy = value as LegacyProjectV1;
  let previousTick: bigint | null = null;
  for (const [index, segment] of legacy.tempoMap.entries()) {
    const tick = BigInt(segment.startTick);
    if ((index === 0 && tick > 0n) || (previousTick !== null && tick <= previousTick)) {
      throw new ProjectValidationError([
        {
          path: `/tempoMap/${index}/startTick`,
          message: 'Legacy tempo segments must be strictly ordered and begin by tick zero',
        },
      ]);
    }
    previousTick = tick;
  }

  const { tempoMap, ...project } = legacy;
  return {
    ...project,
    schemaVersion: PROJECT_SCHEMA_VERSION,
    eventGroups: project.eventGroups.map((group) => ({
      ...group,
      events: group.events.map((event) => ({
        ...event,
        tracks: [...createMigratedTempoTracks(project.projectId, event, tempoMap), ...event.tracks],
      })),
    })),
  };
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
  const footageBinId = crypto.randomUUID();
  const audioBinId = crypto.randomUUID();
  const graphicsBinId = crypto.randomUUID();
  const ambienceAssetId = crypto.randomUUID();
  const musicAssetId = crypto.randomUUID();
  const stageVideoAssetId = crypto.randomUUID();
  const sponsorVideoAssetId = crypto.randomUUID();
  const demoAssets: ProjectAsset[] = [
    {
      id: ambienceAssetId,
      kind: 'audio',
      displayName: 'House Ambience.wav',
      binId: audioBinId,
      durationTick: seconds(60),
      keywords: ['demo', 'ambience', 'house'],
      byteLength: '0',
    },
    {
      id: musicAssetId,
      kind: 'audio',
      displayName: 'Opening Music.wav',
      binId: audioBinId,
      durationTick: seconds(60),
      keywords: ['demo', 'music', 'show'],
      byteLength: '0',
    },
    {
      id: stageVideoAssetId,
      kind: 'video',
      displayName: 'Stage Look.mov',
      binId: footageBinId,
      durationTick: seconds(60),
      keywords: ['demo', 'stage', 'loop'],
      byteLength: '0',
    },
    {
      id: sponsorVideoAssetId,
      kind: 'video',
      displayName: 'Sponsor Roll.mov',
      binId: graphicsBinId,
      durationTick: seconds(30),
      keywords: ['demo', 'sponsor', 'graphics'],
      byteLength: '0',
    },
  ];
  const tracks = (label: string, durationSeconds: number): ProjectTrack[] => {
    const hasTempoRegions = label === 'Act One';
    const content = (['video', 'audio', 'dmx', 'command'] as const).map((type) => {
      const assetId =
        type === 'audio'
          ? label === 'House Open' || label === 'Intermission'
            ? ambienceAssetId
            : musicAssetId
          : label === 'Opening Preset' || label === 'Welcome'
            ? sponsorVideoAssetId
            : stageVideoAssetId;
      return {
        id: crypto.randomUUID(),
        name: `${label} ${type}`,
        type,
        enabled: true,
        muted: false,
        locked: false,
        ...(['audio', 'video'].includes(type)
          ? {
              clips: [
                {
                  id: crypto.randomUUID(),
                  assetId,
                  startTick: '0',
                  durationTick: seconds(Math.max(2, Math.floor(durationSeconds / 2))),
                  sourceInTick: '0',
                  playbackRate: 1,
                  fadeInTick: type === 'audio' ? seconds(1) : '0',
                  fadeOutTick: type === 'audio' ? seconds(1) : '0',
                },
              ],
            }
          : {}),
        ...(type === 'audio'
          ? {
              audio: {
                gainDb: 0,
                pan: 0,
                outputChannels: [1, 2],
              },
              ...(hasTempoRegions
                ? {
                    gridPolicy: {
                      division: 'beat' as const,
                      editSnap: true,
                      runtimeQuantize: false,
                      musicalLockDefault: false,
                    },
                  }
                : {}),
            }
          : {}),
        ...(type === 'video'
          ? {
              video: createDefaultVideoSettings(),
            }
          : {}),
      } satisfies ProjectTrack;
    });
    if (!hasTempoRegions) return content;
    const tempoTrack: ProjectTrack = {
      id: crypto.randomUUID(),
      name: `${label} tempo`,
      type: 'tempo',
      locked: false,
      tempo: {
        clips: [
          {
            id: crypto.randomUUID(),
            startTick: '0',
            durationTick: seconds(4),
            microsecondsPerQuarter: 500_000,
            timeSignatureNumerator: 4,
            timeSignatureDenominator: 4,
            firstBarNumber: 1,
            pickupOffsetTick: '0',
            continueGridFromPrevious: false,
          },
          {
            id: crypto.randomUUID(),
            startTick: seconds(6),
            durationTick: seconds(durationSeconds - 6),
            microsecondsPerQuarter: 400_000,
            timeSignatureNumerator: 3,
            timeSignatureDenominator: 4,
            firstBarNumber: 1,
            pickupOffsetTick: '0',
            continueGridFromPrevious: false,
          },
        ],
      },
    };
    return [tempoTrack, ...content];
  };
  const event = (
    name: string,
    durationSeconds: number,
    nextAction: PlaybackEvent['nextAction'],
  ): PlaybackEvent => ({
    id: crypto.randomUUID(),
    name,
    durationTick: seconds(durationSeconds),
    nextAction,
    tracks: tracks(name, durationSeconds),
  });

  return markProjectModified({
    ...project,
    assetBins: [
      { id: footageBinId, name: 'Footage' },
      { id: audioBinId, name: 'Audio' },
      { id: graphicsBinId, name: 'Graphics', parentId: footageBinId },
    ],
    assets: demoAssets,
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

export function createDefaultVideoSettings(
  outputTargetId: string = VIDEO_OUTPUT_TARGETS[0].id,
): VideoTrackSettings {
  return { outputTargetId };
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

function createMigratedTempoTracks(
  projectId: string,
  event: PlaybackEvent,
  tempoMap: LegacyTempoSegment[],
): ProjectTrack[] {
  const eventDuration = BigInt(event.durationTick);
  const clips = tempoMap.flatMap((segment, index): TempoClip[] => {
    const segmentStart = BigInt(segment.startTick);
    const nextStart =
      index + 1 < tempoMap.length ? BigInt(tempoMap[index + 1].startTick) : eventDuration;
    const start = segmentStart < 0n ? 0n : segmentStart;
    const end = nextStart < eventDuration ? nextStart : eventDuration;
    if (start >= eventDuration || end <= start) return [];
    return [
      {
        id: migrationUuid(`${projectId}:${event.id}:tempo-clip:${index}`),
        startTick: start.toString(),
        durationTick: (end - start).toString(),
        microsecondsPerQuarter: segment.microsecondsPerQuarter,
        timeSignatureNumerator: segment.timeSignatureNumerator,
        timeSignatureDenominator: segment.timeSignatureDenominator,
        firstBarNumber: 1,
        pickupOffsetTick: '0',
        continueGridFromPrevious: index > 0 && start === BigInt(tempoMap[index].startTick),
      },
    ];
  });
  if (clips.length === 0) return [];
  return [
    {
      id: migrationUuid(`${projectId}:${event.id}:tempo-track`),
      name: 'Migrated Tempo',
      type: 'tempo',
      locked: true,
      tempo: { clips },
    },
  ];
}

function migrationUuid(seed: string): string {
  const hashes = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  for (let index = 0; index < seed.length; index += 1) {
    const code = seed.charCodeAt(index);
    for (let hashIndex = 0; hashIndex < hashes.length; hashIndex += 1) {
      hashes[hashIndex] = Math.imul((hashes[hashIndex] ?? 0) ^ (code + hashIndex), 0x01000193);
    }
  }
  const digits = hashes
    .map((hash) => (hash >>> 0).toString(16).padStart(8, '0'))
    .join('')
    .split('');
  digits[12] = '5';
  digits[16] = (8 + (Number.parseInt(digits[16] ?? '0', 16) & 3)).toString(16);
  const hex = digits.join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function absBigInt(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeVideoOutputBindings(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.eventGroups)) return value;
  const project = structuredClone(value);
  if (!isRecord(project)) return value;
  const groups = toUnknownArray(project.eventGroups);
  if (!groups) return value;
  project.eventGroups = groups.map((group) => {
    if (!isRecord(group)) return group;
    const events = toUnknownArray(group.events);
    if (!events) return group;
    return {
      ...group,
      events: events.map((event) => {
        if (!isRecord(event)) return event;
        const tracks = toUnknownArray(event.tracks);
        if (!tracks) return event;
        const usedTargets = new Set<string>();
        return {
          ...event,
          tracks: tracks.map((track) => {
            if (!isRecord(track) || track.type !== 'video') return track;
            const legacy = isRecord(track.video) ? track.video : {};
            const requested =
              typeof legacy.outputTargetId === 'string'
                ? legacy.outputTargetId
                : typeof legacy.outputId === 'string'
                  ? legacy.outputId
                  : '';
            const fallback = VIDEO_OUTPUT_TARGETS.find((target) => !usedTargets.has(target.id));
            const outputTargetId = requested || fallback?.id || `display-${usedTargets.size + 1}`;
            usedTargets.add(outputTargetId);
            return { ...track, video: { outputTargetId } };
          }),
        };
      }),
    };
  });
  return project;
}

function toUnknownArray(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}
