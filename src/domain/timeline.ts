import {
  createDefaultVideoSettings,
  PROJECT_TICKS_PER_SECOND,
  type LoopRange,
  type Marker,
  type MediaClip,
  type PlaybackEvent,
  type ProjectAsset,
  type ProjectTrack,
  type TempoClip,
  type ZhowProject,
  VIDEO_OUTPUT_TARGETS,
} from './project';
import { snapToTempoGrid } from './tempoGrid';
import type { MediaImportInfo } from '../projects/mediaImport';

const DEFAULT_MEDIA_DURATION_TICK = PROJECT_TICKS_PER_SECOND * 10n;

export interface TimelineSelection {
  eventId: string;
  trackId: string;
  clipId: string;
}

export type MediaClipDragMode = 'move' | 'trimStart' | 'trimEnd';

export function availableVideoOutputTargets(event: PlaybackEvent) {
  const assigned = new Set(
    event.tracks
      .filter((track) => track.type === 'video')
      .map((track) => track.video?.outputTargetId)
      .filter((target): target is string => Boolean(target)),
  );
  return VIDEO_OUTPUT_TARGETS.filter((target) => !assigned.has(target.id));
}

export function addPlaybackEvent(
  project: ZhowProject,
  groupId = project.eventGroups[0]?.id ?? crypto.randomUUID(),
  eventId = crypto.randomUUID(),
): { project: ZhowProject; eventId: string } {
  const event: PlaybackEvent = {
    id: eventId,
    name: 'New Event',
    durationTick: (PROJECT_TICKS_PER_SECOND * 30n).toString(),
    nextAction: 'waitForGo',
    tracks: [],
  };
  const groupExists = project.eventGroups.some((group) => group.id === groupId);
  return {
    eventId,
    project: {
      ...project,
      eventGroups: groupExists
        ? project.eventGroups.map((group) =>
            group.id === groupId ? { ...group, events: [...group.events, event] } : group,
          )
        : [
            ...project.eventGroups,
            { id: groupId, name: 'Show', color: '#42c9bb', events: [event] },
          ],
    },
  };
}

export function updatePlaybackEvent(
  project: ZhowProject,
  eventId: string,
  patch: Partial<Pick<PlaybackEvent, 'name' | 'durationTick' | 'nextAction' | 'markers' | 'loop'>>,
): ZhowProject {
  return updateEvent(project, eventId, (event) => {
    const next = { ...event, ...patch };
    if (!next.name.trim()) throw new Error('Event name cannot be empty');
    const duration = BigInt(next.durationTick);
    const lastClipEnd = event.tracks.reduce(
      (maximum, track) =>
        (track.clips ?? []).reduce((trackMaximum, clip) => {
          const end = BigInt(clip.startTick) + BigInt(clip.durationTick);
          return end > trackMaximum ? end : trackMaximum;
        }, maximum),
      0n,
    );
    if (duration <= 0n || duration < lastClipEnd) {
      throw new Error('Event duration cannot end before its last media clip');
    }
    return next;
  });
}

export function addMarker(
  project: ZhowProject,
  eventId: string,
  tick: bigint,
  name = 'Marker',
  color = '#00D2FF',
  id = crypto.randomUUID(),
): ZhowProject {
  return updateEvent(project, eventId, (event) => {
    const marker: Marker = {
      id,
      name: name.trim() || 'Marker',
      tick: clampTick(tick, 0n, BigInt(event.durationTick)).toString(),
      color,
    };
    return { ...event, markers: [...(event.markers ?? []), marker] };
  });
}

export function removeMarker(project: ZhowProject, eventId: string, markerId: string): ZhowProject {
  return updateEvent(project, eventId, (event) => ({
    ...event,
    markers: (event.markers ?? []).filter((marker) => marker.id !== markerId),
  }));
}

export function setLoopRange(
  project: ZhowProject,
  eventId: string,
  startTick: bigint,
  endTick: bigint,
  exitQuantization: LoopRange['exitQuantization'] = 'immediate',
): ZhowProject {
  return updateEvent(project, eventId, (event) => {
    const duration = BigInt(event.durationTick);
    const start = clampTick(startTick, 0n, duration - 1n);
    const end = clampTick(endTick, start + 1n, duration);
    return {
      ...event,
      loop: {
        startTick: start.toString(),
        endTick: end.toString(),
        enabledByDefault: true,
        exitQuantization,
      },
    };
  });
}

export function clearLoopRange(project: ZhowProject, eventId: string): ZhowProject {
  return updateEvent(project, eventId, (event) => {
    const next = { ...event };
    delete next.loop;
    return next;
  });
}

export function importAndPlaceMedia(
  project: ZhowProject,
  eventId: string,
  info: MediaImportInfo,
  requestedStartTick: bigint,
  ids: { assetId?: string; trackId?: string; clipId?: string } = {},
): { project: ZhowProject; selection: TimelineSelection } {
  const sourceEvent = project.eventGroups
    .flatMap((group) => group.events)
    .find((candidate) => candidate.id === eventId);
  if (!sourceEvent) throw new Error(`Event ${eventId} does not exist`);
  const outputTargetId =
    info.kind === 'video' ? availableVideoOutputTargets(sourceEvent)[0]?.id : undefined;
  if (info.kind === 'video' && !outputTargetId) {
    throw new Error('No unassigned video output target is available for this event');
  }
  const existingAsset = project.assets.find(
    (asset) =>
      asset.absolutePathHint?.toLocaleLowerCase() === info.canonicalPath.toLocaleLowerCase(),
  );
  const asset: ProjectAsset =
    existingAsset ??
    ({
      id: ids.assetId ?? crypto.randomUUID(),
      kind: info.kind,
      displayName: info.displayName,
      ...(info.durationTick ? { durationTick: info.durationTick } : {}),
      absolutePathHint: info.canonicalPath,
      byteLength: info.byteLength,
    } satisfies ProjectAsset);
  const trackId = ids.trackId ?? crypto.randomUUID();
  const clipId = ids.clipId ?? crypto.randomUUID();
  const mediaDuration = info.durationTick ? BigInt(info.durationTick) : DEFAULT_MEDIA_DURATION_TICK;
  const startTick = requestedStartTick < 0n ? 0n : requestedStartTick;
  const durationTick = mediaDuration > 0n ? mediaDuration : DEFAULT_MEDIA_DURATION_TICK;
  let eventFound = false;
  const eventGroups = project.eventGroups.map((group) => ({
    ...group,
    events: group.events.map((event) => {
      if (event.id !== eventId) return event;
      eventFound = true;
      const endTick = startTick + durationTick;
      const track: ProjectTrack = {
        id: trackId,
        name: stripExtension(info.displayName),
        type: info.kind,
        enabled: true,
        muted: false,
        locked: false,
        clips: [
          {
            id: clipId,
            assetId: asset.id,
            startTick: startTick.toString(),
            durationTick: durationTick.toString(),
            sourceInTick: '0',
            playbackRate: 1,
            fadeInTick: '0',
            fadeOutTick: '0',
          },
        ],
        ...(info.kind === 'audio'
          ? {
              audio: {
                gainDb: 0,
                pan: 0,
                outputChannels: [1, 2],
              },
            }
          : { video: createDefaultVideoSettings(outputTargetId) }),
      };
      return {
        ...event,
        durationTick: (endTick > BigInt(event.durationTick)
          ? endTick
          : BigInt(event.durationTick)
        ).toString(),
        tracks: [...event.tracks, track],
      };
    }),
  }));
  if (!eventFound) throw new Error(`Event ${eventId} does not exist`);
  return {
    project: {
      ...project,
      assets: existingAsset ? project.assets : [...project.assets, asset],
      eventGroups,
    },
    selection: { eventId, trackId, clipId },
  };
}

export function placeAssetOnTrack(
  project: ZhowProject,
  eventId: string,
  trackId: string,
  assetId: string,
  requestedStartTick: bigint,
  clipId: string = crypto.randomUUID(),
): { project: ZhowProject; selection: TimelineSelection } {
  const asset = project.assets.find((candidate) => candidate.id === assetId);
  if (!asset) throw new Error('Media Pool asset does not exist');
  if (!['audio', 'video'].includes(asset.kind)) {
    throw new Error('Only audio and video assets can be placed on the timeline');
  }
  const selection = { eventId, trackId, clipId };
  const nextProject = updateEvent(project, eventId, (event) => {
    const track = event.tracks.find((candidate) => candidate.id === trackId);
    if (!track || track.locked) throw new Error('Destination track is unavailable or locked');
    if (track.type !== asset.kind) {
      throw new Error(`${asset.kind} media can only be placed on a ${asset.kind} track`);
    }
    const startTick = requestedStartTick < 0n ? 0n : requestedStartTick;
    const durationTick = asset.durationTick
      ? BigInt(asset.durationTick)
      : DEFAULT_MEDIA_DURATION_TICK;
    const clip: MediaClip = {
      id: clipId,
      assetId,
      startTick: startTick.toString(),
      durationTick: durationTick.toString(),
      sourceInTick: '0',
      playbackRate: 1,
      fadeInTick: '0',
      fadeOutTick: '0',
    };
    const endTick = startTick + durationTick;
    const nextDuration =
      endTick > BigInt(event.durationTick) ? endTick : BigInt(event.durationTick);
    const clips = [...(track.clips ?? []), clip].sort((left, right) =>
      Number(BigInt(left.startTick) - BigInt(right.startTick)),
    );
    assertValidClipLayout({ ...event, durationTick: nextDuration.toString() }, clips);
    return {
      ...event,
      durationTick: nextDuration.toString(),
      tracks: event.tracks.map((candidate) =>
        candidate.id === trackId ? { ...candidate, clips } : candidate,
      ),
    };
  });
  return { project: nextProject, selection };
}

export function placeAssetOnNewTrack(
  project: ZhowProject,
  eventId: string,
  assetId: string,
  requestedStartTick: bigint,
  ids: { trackId?: string; clipId?: string } = {},
): { project: ZhowProject; selection: TimelineSelection } {
  const asset = project.assets.find((candidate) => candidate.id === assetId);
  if (!asset || (asset.kind !== 'audio' && asset.kind !== 'video')) {
    throw new Error('Only audio and video assets can create timeline tracks');
  }
  const trackId = ids.trackId ?? crypto.randomUUID();
  const withTrack = addContentTrack(
    project,
    eventId,
    asset.kind,
    trackId,
    undefined,
    stripExtension(asset.displayName),
  );
  return placeAssetOnTrack(withTrack, eventId, trackId, assetId, requestedStartTick, ids.clipId);
}

export function moveMediaClipToTrack(
  project: ZhowProject,
  selection: TimelineSelection,
  destinationTrackId: string,
  startTick: bigint,
): { project: ZhowProject; selection: TimelineSelection } {
  if (selection.trackId === destinationTrackId) {
    return {
      project: updateMediaClip(project, selection, { startTick: startTick.toString() }),
      selection,
    };
  }
  const nextProject = updateEvent(project, selection.eventId, (event) => {
    const source = event.tracks.find((track) => track.id === selection.trackId);
    const destination = event.tracks.find((track) => track.id === destinationTrackId);
    const clip = source?.clips?.find((candidate) => candidate.id === selection.clipId);
    if (!source || !destination || !clip || source.locked || destination.locked) {
      throw new Error('Source or destination track is unavailable or locked');
    }
    if (source.type !== destination.type || !['audio', 'video'].includes(destination.type)) {
      throw new Error('Clips can only move between compatible media tracks');
    }
    const moved = { ...clip, startTick: startTick.toString() };
    const destinationClips = [...(destination.clips ?? []), moved].sort((left, right) =>
      Number(BigInt(left.startTick) - BigInt(right.startTick)),
    );
    assertValidClipLayout(event, destinationClips);
    return {
      ...event,
      tracks: event.tracks.map((track) => {
        if (track.id === source.id) {
          return { ...track, clips: (track.clips ?? []).filter((item) => item.id !== clip.id) };
        }
        return track.id === destination.id ? { ...track, clips: destinationClips } : track;
      }),
    };
  });
  return {
    project: nextProject,
    selection: { ...selection, trackId: destinationTrackId },
  };
}

export function addContentTrack(
  project: ZhowProject,
  eventId: string,
  type: 'audio' | 'video' | 'dmx' | 'command',
  id: string = crypto.randomUUID(),
  outputTargetId?: string,
  name?: string,
): ZhowProject {
  return updateEvent(project, eventId, (event) => {
    const nextOutputTargetId =
      type === 'video' ? (outputTargetId ?? availableVideoOutputTargets(event)[0]?.id) : undefined;
    if (
      type === 'video' &&
      (!nextOutputTargetId ||
        !availableVideoOutputTargets(event).some((target) => target.id === nextOutputTargetId))
    ) {
      throw new Error('Video output target is already assigned or unavailable');
    }
    return {
      ...event,
      tracks: [
        ...event.tracks,
        {
          id,
          name:
            name?.trim() ||
            ({
              audio: 'Audio Track',
              video: 'Video Track',
              dmx: 'DMX Track',
              command: 'Command Track',
            }[type] ??
              'Track'),
          type,
          enabled: true,
          muted: false,
          locked: false,
          clips: [],
          ...(type === 'audio'
            ? { audio: { gainDb: 0, pan: 0, outputChannels: [1, 2] } }
            : type === 'video'
              ? { video: createDefaultVideoSettings(nextOutputTargetId) }
              : {}),
        },
      ],
    };
  });
}

export function addTempoTrack(
  project: ZhowProject,
  eventId: string,
  id = crypto.randomUUID(),
  name?: string,
): ZhowProject {
  return updateEvent(project, eventId, (event) => {
    if (event.tracks.some((track) => track.type === 'tempo')) {
      throw new Error('This event already has a Tempo Track');
    }
    return {
      ...event,
      tracks: [
        {
          id,
          name: name?.trim() || `${event.name} tempo`,
          type: 'tempo',
          locked: false,
          tempo: { clips: [] },
        },
        ...event.tracks,
      ],
    };
  });
}

export interface NewTempoClip {
  startTick: bigint;
  durationTick: bigint;
  bpm: number;
  timeSignatureNumerator: number;
  timeSignatureDenominator: TempoClip['timeSignatureDenominator'];
  firstBarNumber?: number;
  pickupOffsetTick?: bigint;
  continueGridFromPrevious?: boolean;
  id?: string;
}

export type TempoClipPatch = Partial<
  Pick<
    TempoClip,
    | 'startTick'
    | 'durationTick'
    | 'microsecondsPerQuarter'
    | 'timeSignatureNumerator'
    | 'timeSignatureDenominator'
    | 'firstBarNumber'
    | 'pickupOffsetTick'
    | 'continueGridFromPrevious'
  >
>;

export function addTempoClip(
  project: ZhowProject,
  eventId: string,
  tempoTrackId: string,
  input: NewTempoClip,
): ZhowProject {
  return updateEvent(project, eventId, (event) => {
    const track = getTempoTrack(event, tempoTrackId);
    ensureTempoTrackEditable(track);
    const eventDuration = BigInt(event.durationTick);
    const start = clampTick(input.startTick, 0n, eventDuration - 1n);
    const duration = clampTick(input.durationTick, 1n, eventDuration - start);
    const end = start + duration;
    const clip: TempoClip = {
      id: input.id ?? crypto.randomUUID(),
      startTick: start.toString(),
      durationTick: duration.toString(),
      microsecondsPerQuarter: microsecondsPerQuarter(input.bpm),
      timeSignatureNumerator: input.timeSignatureNumerator,
      timeSignatureDenominator: input.timeSignatureDenominator,
      firstBarNumber: input.firstBarNumber ?? 1,
      pickupOffsetTick: (input.pickupOffsetTick ?? 0n).toString(),
      continueGridFromPrevious: input.continueGridFromPrevious ?? false,
    };
    const clips = track.tempo!.clips.flatMap((existing) => sliceTempoClip(existing, start, end));
    clips.push(clip);
    clips.sort((left, right) => Number(BigInt(left.startTick) - BigInt(right.startTick)));
    assertValidTempoLayout(event, clips);
    return replaceTempoTrack(event, track.id, { ...track, tempo: { clips } });
  });
}

export function updateTempoClip(
  project: ZhowProject,
  eventId: string,
  tempoTrackId: string,
  clipId: string,
  patch: TempoClipPatch,
): ZhowProject {
  return updateEvent(project, eventId, (event) => {
    const track = getTempoTrack(event, tempoTrackId);
    ensureTempoTrackEditable(track);
    const clips = track.tempo!.clips.map((clip) =>
      clip.id === clipId ? { ...clip, ...patch } : clip,
    );
    clips.sort((left, right) => Number(BigInt(left.startTick) - BigInt(right.startTick)));
    assertValidTempoLayout(event, clips);
    return replaceTempoTrack(event, track.id, { ...track, tempo: { clips } });
  });
}

export function removeTempoClip(
  project: ZhowProject,
  eventId: string,
  tempoTrackId: string,
  clipId: string,
): ZhowProject {
  return updateEvent(project, eventId, (event) => {
    const track = getTempoTrack(event, tempoTrackId);
    ensureTempoTrackEditable(track);
    const clips = track.tempo!.clips.filter((clip) => clip.id !== clipId);
    return replaceTempoTrack(event, track.id, { ...track, tempo: { clips } });
  });
}

export function trimClip(
  project: ZhowProject,
  selection: TimelineSelection,
  edge: 'start' | 'end',
  playheadTick: bigint,
): ZhowProject {
  const event = findEvent(project, selection.eventId);
  const track = event?.tracks.find((candidate) => candidate.id === selection.trackId);
  const clip = track?.clips?.find((candidate) => candidate.id === selection.clipId);
  if (!event || !track || !clip) throw new Error('Selected clip does not exist');
  const start = BigInt(clip.startTick);
  const end = start + BigInt(clip.durationTick);
  const tick = clampTick(playheadTick, 0n, BigInt(event.durationTick));
  if (edge === 'start') {
    const nextStart = clampTick(tick, start, end - 1n);
    const movedBy = nextStart - start;
    return updateMediaClip(project, selection, {
      startTick: nextStart.toString(),
      durationTick: (end - nextStart).toString(),
      sourceInTick: (BigInt(clip.sourceInTick) + movedBy).toString(),
    });
  }
  const nextEnd = clampTick(tick, start + 1n, end);
  return updateMediaClip(project, selection, {
    durationTick: (nextEnd - start).toString(),
  });
}

export function setFadeIn(
  project: ZhowProject,
  selection: TimelineSelection,
  fadeInTick: bigint,
): ZhowProject {
  return updateMediaClip(project, selection, { fadeInTick: fadeInTick.toString() });
}

export function setFadeOut(
  project: ZhowProject,
  selection: TimelineSelection,
  fadeOutTick: bigint,
): ZhowProject {
  return updateMediaClip(project, selection, { fadeOutTick: fadeOutTick.toString() });
}

export function splitClipAtPlayhead(
  project: ZhowProject,
  selection: TimelineSelection,
  playheadTick: bigint,
  splitClipId = crypto.randomUUID(),
): ZhowProject {
  return updateEvent(project, selection.eventId, (event) => {
    const track = event.tracks.find((candidate) => candidate.id === selection.trackId);
    if (!track || track.locked) throw new Error('Selected track is unavailable for splitting');
    const clips = track.clips ?? [];
    const clip = clips.find((candidate) => candidate.id === selection.clipId);
    if (!clip) throw new Error('Selected clip does not exist');
    const start = BigInt(clip.startTick);
    const end = start + BigInt(clip.durationTick);
    if (playheadTick <= start || playheadTick >= end) {
      throw new Error('Split point must be inside the selected clip');
    }
    const leftDuration = playheadTick - start;
    const right = {
      ...clip,
      id: splitClipId,
      startTick: playheadTick.toString(),
      durationTick: (end - playheadTick).toString(),
      sourceInTick: (BigInt(clip.sourceInTick) + leftDuration).toString(),
      fadeInTick: '0',
    };
    const left = {
      ...clip,
      durationTick: leftDuration.toString(),
      fadeOutTick: '0',
    };
    const nextClips = clips
      .flatMap((candidate) => (candidate.id === clip.id ? [left, right] : [candidate]))
      .sort((a, b) => Number(BigInt(a.startTick) - BigInt(b.startTick)));
    assertValidClipLayout(event, nextClips);
    return {
      ...event,
      tracks: event.tracks.map((candidate) =>
        candidate.id === track.id ? { ...candidate, clips: nextClips } : candidate,
      ),
    };
  });
}

export function updateMediaClip(
  project: ZhowProject,
  selection: TimelineSelection,
  patch: Partial<Omit<MediaClip, 'id' | 'assetId'>>,
): ZhowProject {
  return updateEvent(project, selection.eventId, (event) => ({
    ...event,
    tracks: event.tracks.map((track) => {
      if (track.id !== selection.trackId || track.locked) return track;
      const clips = (track.clips ?? [])
        .map((clip) => (clip.id === selection.clipId ? { ...clip, ...patch } : clip))
        .sort((left, right) => Number(BigInt(left.startTick) - BigInt(right.startTick)));
      assertValidClipLayout(event, clips);
      return { ...track, clips };
    }),
  }));
}

export function removeMediaClip(project: ZhowProject, selection: TimelineSelection): ZhowProject {
  return updateEvent(project, selection.eventId, (event) => ({
    ...event,
    tracks: event.tracks.map((track) =>
      track.id === selection.trackId
        ? { ...track, clips: (track.clips ?? []).filter((clip) => clip.id !== selection.clipId) }
        : track,
    ),
  }));
}

export function removeMediaClips(
  project: ZhowProject,
  eventId: string,
  clipIds: ReadonlySet<string>,
): ZhowProject {
  if (clipIds.size === 0) return project;
  return updateEvent(project, eventId, (event) => ({
    ...event,
    tracks: event.tracks.map((track) =>
      track.locked
        ? track
        : { ...track, clips: (track.clips ?? []).filter((clip) => !clipIds.has(clip.id)) },
    ),
  }));
}

export function duplicateMediaClip(
  project: ZhowProject,
  selection: TimelineSelection,
  id = crypto.randomUUID(),
): { project: ZhowProject; selection: TimelineSelection } {
  let created = false;
  const nextProject = updateEvent(project, selection.eventId, (event) => ({
    ...event,
    tracks: event.tracks.map((track) => {
      if (track.id !== selection.trackId || track.locked) return track;
      const source = track.clips?.find((clip) => clip.id === selection.clipId);
      if (!source) return track;
      const startTick = BigInt(source.startTick) + BigInt(source.durationTick);
      const duplicate: MediaClip = { ...source, id, startTick: startTick.toString() };
      const clips = [...(track.clips ?? []), duplicate].sort((left, right) =>
        Number(BigInt(left.startTick) - BigInt(right.startTick)),
      );
      assertValidClipLayout(event, clips);
      created = true;
      return { ...track, clips };
    }),
  }));
  if (!created) throw new Error('Clip could not be duplicated on its locked or missing track');
  return {
    project: nextProject,
    selection: { ...selection, clipId: id },
  };
}

export function updateProjectTrack(
  project: ZhowProject,
  eventId: string,
  trackId: string,
  patch: Partial<Omit<ProjectTrack, 'id' | 'type' | 'clips' | 'tempo' | 'video'>>,
): ZhowProject {
  return updateEvent(project, eventId, (event) => ({
    ...event,
    tracks: event.tracks.map((track) => {
      if (track.id !== trackId) return track;
      if (track.locked && patch.locked !== false) {
        throw new Error(`Track "${track.name}" is locked`);
      }
      const next = { ...track, ...patch };
      if (!next.name.trim()) throw new Error('Track name cannot be empty');
      if (next.audio) {
        if (
          !Number.isFinite(next.audio.gainDb) ||
          next.audio.gainDb < -96 ||
          next.audio.gainDb > 12
        ) {
          throw new Error('Track gain must be between -96 dB and +12 dB');
        }
        if (!Number.isFinite(next.audio.pan) || next.audio.pan < -1 || next.audio.pan > 1) {
          throw new Error('Track pan must be between -1 and +1');
        }
      }
      return next;
    }),
  }));
}

export function snapTimelineTick(
  event: PlaybackEvent,
  track: ProjectTrack,
  requestedTick: bigint,
  direction: 'nearest' | 'backward' | 'forward' = 'nearest',
): bigint {
  const policy = track.gridPolicy;
  if (!policy?.editSnap) return clampTick(requestedTick, 0n, BigInt(event.durationTick));
  return snapToTempoGrid(event, requestedTick, policy.division, direction);
}

export function mediaClipDragPatch(
  event: PlaybackEvent,
  track: ProjectTrack,
  clip: MediaClip,
  mode: MediaClipDragMode,
  deltaTick: bigint,
): Partial<MediaClip> {
  const eventDuration = BigInt(event.durationTick);
  const start = BigInt(clip.startTick);
  const clipDuration = BigInt(clip.durationTick);
  const end = start + clipDuration;

  if (mode === 'move') {
    const requested = clampTick(start + deltaTick, 0n, eventDuration - clipDuration);
    return { startTick: snapTimelineTick(event, track, requested).toString() };
  }

  if (mode === 'trimEnd') {
    const requestedEnd = clampTick(end + deltaTick, start + 1n, eventDuration);
    const snappedEnd = snapTimelineTick(
      event,
      track,
      requestedEnd,
      deltaTick < 0n ? 'backward' : 'forward',
    );
    const appliedEnd = clampTick(snappedEnd, start + 1n, eventDuration);
    return { durationTick: (appliedEnd - start).toString() };
  }

  const requestedStart = clampTick(start + deltaTick, 0n, end - 1n);
  const snappedStart = snapTimelineTick(
    event,
    track,
    requestedStart,
    deltaTick < 0n ? 'backward' : 'forward',
  );
  const appliedStart = clampTick(snappedStart, 0n, end - 1n);
  const movedBy = appliedStart - start;
  return {
    startTick: appliedStart.toString(),
    durationTick: (clipDuration - movedBy).toString(),
    sourceInTick: (BigInt(clip.sourceInTick) + movedBy).toString(),
  };
}

function getTempoTrack(event: PlaybackEvent, trackId: string): ProjectTrack {
  const track = event.tracks.find((candidate) => candidate.id === trackId);
  if (!track || track.type !== 'tempo' || !track.tempo) {
    throw new Error('Tempo Track does not exist');
  }
  return track;
}

function ensureTempoTrackEditable(track: ProjectTrack): void {
  if (track.locked) throw new Error(`Tempo Track "${track.name}" is locked`);
}

function replaceTempoTrack(
  event: PlaybackEvent,
  trackId: string,
  track: ProjectTrack,
): PlaybackEvent {
  return {
    ...event,
    tracks: event.tracks.map((candidate) => (candidate.id === trackId ? track : candidate)),
  };
}

function sliceTempoClip(clip: TempoClip, start: bigint, end: bigint): TempoClip[] {
  const clipStart = BigInt(clip.startTick);
  const clipEnd = clipStart + BigInt(clip.durationTick);
  if (clipEnd <= start || clipStart >= end) return [clip];
  const pieces: TempoClip[] = [];
  if (clipStart < start) {
    pieces.push({ ...clip, durationTick: (start - clipStart).toString() });
  }
  if (clipEnd > end) {
    pieces.push({
      ...clip,
      startTick: end.toString(),
      durationTick: (clipEnd - end).toString(),
      continueGridFromPrevious: false,
    });
  }
  return pieces;
}

function microsecondsPerQuarter(bpm: number): number {
  if (!Number.isFinite(bpm) || bpm < 1 || bpm > 6000) {
    throw new Error('Tempo BPM must be between 1 and 6000');
  }
  return Math.round(60_000_000 / bpm);
}

function assertValidTempoLayout(event: PlaybackEvent, clips: TempoClip[]): void {
  let previousEnd = 0n;
  for (const clip of clips) {
    const start = BigInt(clip.startTick);
    const duration = BigInt(clip.durationTick);
    const end = start + duration;
    const pickupOffset = BigInt(clip.pickupOffsetTick);
    if (
      start < previousEnd ||
      duration <= 0n ||
      end > BigInt(event.durationTick) ||
      clip.microsecondsPerQuarter < 10_000 ||
      clip.microsecondsPerQuarter > 60_000_000 ||
      clip.timeSignatureNumerator < 1 ||
      clip.timeSignatureNumerator > 32 ||
      ![1, 2, 4, 8, 16, 32].includes(clip.timeSignatureDenominator) ||
      pickupOffset < -duration ||
      pickupOffset > duration ||
      (clip.continueGridFromPrevious && previousEnd !== start)
    ) {
      throw new Error('Tempo Clip must be bounded, ordered, and non-overlapping');
    }
    previousEnd = end;
  }
}

function assertValidClipLayout(event: PlaybackEvent, clips: MediaClip[]): void {
  let previousEnd = 0n;
  for (const clip of clips) {
    const start = BigInt(clip.startTick);
    const duration = BigInt(clip.durationTick);
    const end = start + duration;
    if (
      start < previousEnd ||
      duration <= 0n ||
      end > BigInt(event.durationTick) ||
      BigInt(clip.sourceInTick) < 0n
    ) {
      throw new Error('Clip edit would overlap another clip or leave the event boundary');
    }
    previousEnd = end;
  }
}

function updateEvent(
  project: ZhowProject,
  eventId: string,
  update: (event: PlaybackEvent) => PlaybackEvent,
): ZhowProject {
  let found = false;
  const eventGroups = project.eventGroups.map((group) => ({
    ...group,
    events: group.events.map((event) => {
      if (event.id !== eventId) return event;
      found = true;
      return update(event);
    }),
  }));
  if (!found) throw new Error(`Event ${eventId} does not exist`);
  return { ...project, eventGroups };
}

function findEvent(project: ZhowProject, eventId: string): PlaybackEvent | null {
  for (const group of project.eventGroups) {
    const event = group.events.find((candidate) => candidate.id === eventId);
    if (event) return event;
  }
  return null;
}

function clampTick(value: bigint, minimum: bigint, maximum: bigint): bigint {
  return value < minimum ? minimum : value > maximum ? maximum : value;
}

function stripExtension(name: string): string {
  return name.replace(/\.[^/.]+$/, '') || name;
}
