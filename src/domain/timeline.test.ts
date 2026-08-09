import { describe, expect, it } from 'vitest';

import {
  createDefaultVideoSettings,
  createProject,
  type PlaybackEvent,
  type MediaClip,
  type ProjectTrack,
  validateProject,
} from './project';
import {
  addMarker,
  addContentTrack,
  addTempoClip,
  addTempoTrack,
  clearLoopRange,
  duplicateMediaClip,
  importAndPlaceMedia,
  moveMediaClipToTrack,
  placeAssetOnNewTrack,
  placeAssetOnTrack,
  mediaClipDragPatch,
  removeMediaClips,
  removeTempoClip,
  snapTimelineTick,
  setFadeIn,
  setFadeOut,
  setLoopRange,
  splitClipAtPlayhead,
  trimClip,
  updateMediaClip,
  updateProjectTrack,
  updateTempoClip,
} from './timeline';
import { buildTempoGridLines, snapToTempoGrid } from './tempoGrid';

const ids = {
  project: '10000000-0000-4000-8000-000000000001',
  group: '10000000-0000-4000-8000-000000000002',
  event: '10000000-0000-4000-8000-000000000003',
  tempoTrack: '10000000-0000-4000-8000-000000000004',
  tempoClip: '10000000-0000-4000-8000-000000000005',
  audioTrack: '10000000-0000-4000-8000-000000000006',
};

function projectWithEvent() {
  const project = createProject(
    {
      title: 'Timeline',
      frameRate: { numerator: 30000, denominator: 1000, dropFrame: false },
      sampleRate: 48000,
      canvasWidth: 1920,
      canvasHeight: 1080,
    },
    { id: ids.project, now: new Date('2026-01-01T00:00:00Z') },
  );
  const tempoTrack: ProjectTrack = {
    id: ids.tempoTrack,
    name: 'Tempo',
    type: 'tempo',
    locked: false,
    tempo: {
      clips: [
        {
          id: ids.tempoClip,
          startTick: '0',
          durationTick: '282240000',
          microsecondsPerQuarter: 500000,
          timeSignatureNumerator: 4,
          timeSignatureDenominator: 4,
          firstBarNumber: 1,
          pickupOffsetTick: '0',
          continueGridFromPrevious: false,
        },
      ],
    },
  };
  const audioTrack: ProjectTrack = {
    id: ids.audioTrack,
    name: 'Audio',
    type: 'audio',
    enabled: true,
    muted: false,
    locked: false,
    audio: { gainDb: 0, pan: 0, outputChannels: [1, 2] },
    gridPolicy: {
      division: 'beat',
      editSnap: true,
      runtimeQuantize: false,
      musicalLockDefault: false,
    },
  };
  const event: PlaybackEvent = {
    id: ids.event,
    name: 'Event',
    durationTick: '705600000',
    nextAction: 'stop',
    tracks: [tempoTrack, audioTrack],
  };
  return {
    ...project,
    eventGroups: [{ id: ids.group, name: 'Group', color: '#123456', events: [event] }],
  };
}

describe('event timeline editing', () => {
  it('places Media Pool assets on compatible tracks and creates tracks from empty-space drops', () => {
    const base = projectWithEvent();
    const asset = {
      id: '10000000-0000-4000-8000-000000000071',
      kind: 'audio' as const,
      displayName: 'Sting.wav',
      byteLength: '2048',
      durationTick: '10000000',
    };
    const withAsset = { ...base, assets: [asset] };
    const event = withAsset.eventGroups[0]?.events[0];
    const audio = event?.tracks.find((track) => track.type === 'audio');
    if (!event || !audio) throw new Error('test fixture is missing its audio track');

    const placed = placeAssetOnTrack(
      withAsset,
      event.id,
      audio.id,
      asset.id,
      100_000_000n,
      '10000000-0000-4000-8000-000000000072',
    );
    expect(
      placed.project.eventGroups[0]?.events[0]?.tracks
        .find((track) => track.id === audio.id)
        ?.clips?.at(-1),
    ).toMatchObject({ assetId: asset.id, startTick: '100000000', durationTick: '10000000' });

    const created = placeAssetOnNewTrack(placed.project, event.id, asset.id, 200_000_000n, {
      trackId: '10000000-0000-4000-8000-000000000073',
      clipId: '10000000-0000-4000-8000-000000000074',
    });
    expect(created.selection.trackId).toBe('10000000-0000-4000-8000-000000000073');
    expect(created.project.eventGroups[0]?.events[0]?.tracks.at(-1)?.clips).toHaveLength(1);
  });

  it('moves clips between compatible tracks as one timeline operation', () => {
    const base = projectWithEvent();
    const asset = {
      id: '10000000-0000-4000-8000-000000000081',
      kind: 'audio' as const,
      displayName: 'Move.wav',
      byteLength: '1024',
      durationTick: '10000000',
    };
    const withAsset = { ...base, assets: [asset] };
    const event = withAsset.eventGroups[0]?.events[0];
    const source = event?.tracks.find((track) => track.type === 'audio');
    if (!event || !source) throw new Error('test fixture is missing its audio track');
    const first = placeAssetOnTrack(
      withAsset,
      event.id,
      source.id,
      asset.id,
      100_000_000n,
      '10000000-0000-4000-8000-000000000082',
    );
    const second = placeAssetOnNewTrack(first.project, event.id, asset.id, 200_000_000n, {
      trackId: '10000000-0000-4000-8000-000000000083',
      clipId: '10000000-0000-4000-8000-000000000084',
    });
    const moved = moveMediaClipToTrack(
      second.project,
      first.selection,
      second.selection.trackId,
      300_000_000n,
    );
    const tracks = moved.project.eventGroups[0]?.events[0]?.tracks ?? [];
    expect(tracks.find((track) => track.id === source.id)?.clips).toHaveLength(0);
    expect(tracks.find((track) => track.id === second.selection.trackId)?.clips).toHaveLength(2);
  });
  it('imports media, creates a typed track and extends the event when necessary', () => {
    const result = importAndPlaceMedia(
      projectWithEvent(),
      ids.event,
      {
        canonicalPath: 'C:\\show\\opening.mov',
        displayName: 'opening.mov',
        kind: 'video',
        byteLength: '1000',
        durationTick: '705600000',
        detail: '1920×1080',
      },
      352800000n,
      {
        assetId: '10000000-0000-4000-8000-000000000010',
        trackId: '10000000-0000-4000-8000-000000000011',
        clipId: '10000000-0000-4000-8000-000000000012',
      },
    );
    const event = result.project.eventGroups[0]?.events[0];
    const video = event?.tracks.at(-1);
    expect(result.project.assets).toHaveLength(1);
    expect(event?.durationTick).toBe('1058400000');
    expect(video?.type).toBe('video');
    expect(video?.video).toEqual(createDefaultVideoSettings());
    expect(video?.clips?.[0]?.startTick).toBe('352800000');
    expect(validateProject(result.project)).toEqual([]);
  });

  it('snaps inside a tempo region and remains time-based in a tempo gap', () => {
    const project = projectWithEvent();
    const event = project.eventGroups.at(0)?.events.at(0);
    const audio = event?.tracks.at(1);
    if (!event || !audio) throw new Error('test event is incomplete');
    expect(snapTimelineTick(event, audio, 40_000_000n)).toBe(35_280_000n);
    expect(snapTimelineTick(event, audio, 300_000_000n)).toBe(300_000_000n);
  });

  it('keeps moves duration-stable and makes trims monotonic around grid snaps', () => {
    const project = projectWithEvent();
    const event = project.eventGroups[0]?.events[0];
    const track = event?.tracks.find((candidate) => candidate.id === ids.audioTrack);
    if (!event || !track) throw new Error('test event is incomplete');
    const clip: MediaClip = {
      id: '10000000-0000-4000-8000-000000000040',
      assetId: '10000000-0000-4000-8000-000000000041',
      startTick: '70560000',
      durationTick: '141120000',
      sourceInTick: '0',
      playbackRate: 1,
      fadeInTick: '0',
      fadeOutTick: '0',
    };

    expect(mediaClipDragPatch(event, track, clip, 'move', 20_000_000n)).toEqual({
      startTick: '105840000',
    });
    expect(mediaClipDragPatch(event, track, clip, 'trimEnd', -20_000_000n).durationTick).toBe(
      '105840000',
    );
    expect(mediaClipDragPatch(event, track, clip, 'trimEnd', 20_000_000n).durationTick).toBe(
      '176400000',
    );
    expect(mediaClipDragPatch(event, track, clip, 'trimStart', -20_000_000n).durationTick).toBe(
      '176400000',
    );
    expect(mediaClipDragPatch(event, track, clip, 'trimStart', 20_000_000n).durationTick).toBe(
      '105840000',
    );
  });

  it('creates a tempo track, slices tempo regions, and projects changing grid islands', () => {
    const withoutTempo = {
      ...projectWithEvent(),
      eventGroups: projectWithEvent().eventGroups.map((group) => ({
        ...group,
        events: group.events.map((event) => ({
          ...event,
          tracks: event.tracks.filter((track) => track.type !== 'tempo'),
        })),
      })),
    };
    const tempoTrackId = '10000000-0000-4000-8000-000000000013';
    const addedTrack = addTempoTrack(withoutTempo, ids.event, tempoTrackId);
    const addedEvent = addedTrack.eventGroups[0]?.events[0];
    expect(addedEvent?.tracks[0]).toMatchObject({ id: tempoTrackId, type: 'tempo' });

    const inserted = addTempoClip(addedTrack, ids.event, tempoTrackId, {
      id: '10000000-0000-4000-8000-000000000014',
      startTick: 141_120_000n,
      durationTick: 141_120_000n,
      bpm: 150,
      timeSignatureNumerator: 3,
      timeSignatureDenominator: 4,
    });
    const event = inserted.eventGroups[0]?.events[0];
    const clips = event?.tracks[0]?.tempo?.clips ?? [];
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({
      startTick: '141120000',
      durationTick: '141120000',
      timeSignatureNumerator: 3,
    });

    const withExisting = addTempoClip(projectWithEvent(), ids.event, ids.tempoTrack, {
      id: '10000000-0000-4000-8000-000000000015',
      startTick: 141_120_000n,
      durationTick: 141_120_000n,
      bpm: 150,
      timeSignatureNumerator: 3,
      timeSignatureDenominator: 4,
    });
    const existingEvent = withExisting.eventGroups[0]?.events[0];
    if (!existingEvent) throw new Error('tempo test event is incomplete');
    const existingClips = existingEvent?.tracks[0]?.tempo?.clips ?? [];
    expect(existingClips).toHaveLength(2);
    expect(existingClips[0]?.durationTick).toBe('141120000');
    expect(
      buildTempoGridLines(existingEvent, 'beat').some(
        (line) => line.tick === 141_120_000n && line.kind === 'bar',
      ),
    ).toBe(true);
    expect(
      buildTempoGridLines(existingEvent, 'beat').some(
        (line) => line.tick === 169_344_000n && line.kind === 'beat',
      ),
    ).toBe(true);
    expect(snapToTempoGrid(existingEvent, 155_000_000n, 'beat')).toBe(141_120_000n);

    const renamed = updateTempoClip(withExisting, ids.event, ids.tempoTrack, ids.tempoClip, {
      firstBarNumber: 8,
    });
    expect(renamed.eventGroups[0]?.events[0]?.tracks[0]?.tempo?.clips[0]?.firstBarNumber).toBe(8);
    expect(
      removeTempoClip(renamed, ids.event, ids.tempoTrack, ids.tempoClip).eventGroups[0]?.events[0]
        ?.tracks[0]?.tempo?.clips,
    ).toHaveLength(1);
    expect(validateProject(inserted)).toEqual([]);
  });

  it('rejects an edit that overlaps another media clip', () => {
    const imported = importAndPlaceMedia(
      projectWithEvent(),
      ids.event,
      {
        canonicalPath: 'C:\\show\\music.wav',
        displayName: 'music.wav',
        kind: 'audio',
        byteLength: '1000',
        durationTick: '70560000',
        detail: '48 kHz',
      },
      0n,
      {
        assetId: '10000000-0000-4000-8000-000000000020',
        trackId: '10000000-0000-4000-8000-000000000021',
        clipId: '10000000-0000-4000-8000-000000000022',
      },
    );
    const track = imported.project.eventGroups.at(0)?.events.at(0)?.tracks.at(-1);
    const firstClip = track?.clips?.at(0);
    if (!track?.clips || !firstClip) throw new Error('import did not create a clip');
    track.clips.push({
      ...firstClip,
      id: '10000000-0000-4000-8000-000000000023',
      startTick: '105840000',
    });
    expect(() =>
      updateMediaClip(imported.project, imported.selection, { durationTick: '141120000' }),
    ).toThrow(/overlap/);
  });

  it('rejects a second video track bound to the same physical output', () => {
    const project = importAndPlaceMedia(
      projectWithEvent(),
      ids.event,
      {
        canonicalPath: 'C:\\show\\opening.mov',
        displayName: 'opening.mov',
        kind: 'video',
        byteLength: '1000',
        durationTick: '70560000',
        detail: '1920x1080',
      },
      0n,
      {
        assetId: '10000000-0000-4000-8000-000000000030',
        trackId: '10000000-0000-4000-8000-000000000031',
        clipId: '10000000-0000-4000-8000-000000000032',
      },
    ).project;

    expect(() => addContentTrack(project, ids.event, 'video', undefined, 'display-1')).toThrow(
      /already assigned|unavailable/,
    );
  });

  it('reports duplicate video targets during project validation', () => {
    const imported = importAndPlaceMedia(
      projectWithEvent(),
      ids.event,
      {
        canonicalPath: 'C:\\show\\main.mov',
        displayName: 'main.mov',
        kind: 'video',
        byteLength: '1000',
        durationTick: '70560000',
        detail: '1920x1080',
      },
      0n,
      {
        assetId: '10000000-0000-4000-8000-000000000040',
        trackId: '10000000-0000-4000-8000-000000000041',
        clipId: '10000000-0000-4000-8000-000000000042',
      },
    ).project;
    const event = imported.eventGroups[0]?.events[0];
    const video = event?.tracks.find((track) => track.type === 'video');
    const group = imported.eventGroups[0];
    if (!event || !video || !group) throw new Error('video track was not imported');
    const duplicate = { ...video, id: '10000000-0000-4000-8000-000000000043', clips: [] };
    const invalid = {
      ...imported,
      eventGroups: [
        {
          ...group,
          events: [{ ...event, tracks: [...event.tracks, duplicate] }],
        },
      ],
    };
    expect(
      validateProject(invalid).some((issue) => issue.message.includes('already assigned')),
    ).toBe(true);
  });

  it('supports bounded trim, split, and fade editing actions', () => {
    const imported = importAndPlaceMedia(
      projectWithEvent(),
      ids.event,
      {
        canonicalPath: 'C:\\show\\music.wav',
        displayName: 'music.wav',
        kind: 'audio',
        byteLength: '1000',
        durationTick: '70560000',
        detail: '48 kHz',
      },
      0n,
      {
        assetId: '10000000-0000-4000-8000-000000000050',
        trackId: '10000000-0000-4000-8000-000000000051',
        clipId: '10000000-0000-4000-8000-000000000052',
      },
    );
    const trimmed = trimClip(imported.project, imported.selection, 'end', 50_000_000n);
    const fadedIn = setFadeIn(trimmed, imported.selection, 10_000_000n);
    const faded = setFadeOut(fadedIn, imported.selection, 5_000_000n);
    const split = splitClipAtPlayhead(
      faded,
      imported.selection,
      25_000_000n,
      '10000000-0000-4000-8000-000000000053',
    );
    const clips = split.eventGroups[0]?.events[0]?.tracks.at(-1)?.clips ?? [];
    expect(clips).toHaveLength(2);
    expect(clips[0]?.durationTick).toBe('25000000');
    expect(clips[1]?.sourceInTick).toBe('25000000');
    expect(validateProject(split)).toEqual([]);
  });

  it('duplicates a media clip after its source and can remove the duplicate', () => {
    const imported = importAndPlaceMedia(
      projectWithEvent(),
      ids.event,
      {
        canonicalPath: 'C:\\show\\sting.wav',
        displayName: 'sting.wav',
        kind: 'audio',
        byteLength: '1000',
        durationTick: '35280000',
        detail: '48 kHz',
      },
      0n,
      {
        assetId: '10000000-0000-4000-8000-000000000070',
        trackId: '10000000-0000-4000-8000-000000000071',
        clipId: '10000000-0000-4000-8000-000000000072',
      },
    );
    const duplicateId = '10000000-0000-4000-8000-000000000073';
    const duplicated = duplicateMediaClip(imported.project, imported.selection, duplicateId);
    const clips = duplicated.project.eventGroups[0]?.events[0]?.tracks.at(-1)?.clips ?? [];
    expect(clips.map((clip) => [clip.id, clip.startTick])).toEqual([
      ['10000000-0000-4000-8000-000000000072', '0'],
      [duplicateId, '35280000'],
    ]);
    const removed = removeMediaClips(duplicated.project, ids.event, new Set([duplicateId]));
    expect(removed.eventGroups[0]?.events[0]?.tracks.at(-1)?.clips).toHaveLength(1);
    expect(validateProject(removed)).toEqual([]);
  });

  it('updates event-scoped mixer values while respecting locked tracks', () => {
    const mixed = updateProjectTrack(projectWithEvent(), ids.event, ids.audioTrack, {
      muted: true,
      audio: { gainDb: -12, pan: 0.35, outputChannels: [1, 2] },
    });
    const audio = mixed.eventGroups[0]?.events[0]?.tracks.find(
      (track) => track.id === ids.audioTrack,
    );
    expect(audio).toMatchObject({ muted: true, audio: { gainDb: -12, pan: 0.35 } });

    const locked = updateProjectTrack(mixed, ids.event, ids.audioTrack, { locked: true });
    expect(() => updateProjectTrack(locked, ids.event, ids.audioTrack, { muted: false })).toThrow(
      /locked/,
    );
    expect(
      updateProjectTrack(locked, ids.event, ids.audioTrack, {
        locked: false,
      }).eventGroups[0]?.events[0]?.tracks.find((track) => track.id === ids.audioTrack)?.locked,
    ).toBe(false);
  });

  it('persists bounded event markers and loop ranges', () => {
    const marked = addMarker(
      projectWithEvent(),
      ids.event,
      100_000_000n,
      'Blackout',
      '#FFB83D',
      '10000000-0000-4000-8000-000000000060',
    );
    const looped = setLoopRange(marked, ids.event, 200_000_000n, 400_000_000n, 'bar');
    const event = looped.eventGroups[0]?.events[0];
    expect(event?.markers?.[0]).toMatchObject({ name: 'Blackout', tick: '100000000' });
    expect(event?.loop).toMatchObject({
      startTick: '200000000',
      endTick: '400000000',
      exitQuantization: 'bar',
    });
    expect(validateProject(looped)).toEqual([]);
    expect(validateProject(clearLoopRange(looped, ids.event))).toEqual([]);
    expect(clearLoopRange(looped, ids.event).eventGroups[0]?.events[0]?.loop).toBeUndefined();
  });

  it('reports markers and loops that exceed the event bounds', () => {
    const project = projectWithEvent();
    const group = project.eventGroups[0];
    const event = group?.events[0];
    if (!group || !event) throw new Error('test event is incomplete');
    const invalid = {
      ...project,
      eventGroups: [
        {
          ...group,
          events: [
            {
              ...event,
              markers: [
                {
                  id: '10000000-0000-4000-8000-000000000061',
                  name: 'Late',
                  tick: '705600001',
                  color: '#00D2FF',
                },
              ],
              loop: {
                startTick: '500000000',
                endTick: '500000000',
                enabledByDefault: true,
                exitQuantization: 'immediate' as const,
              },
            },
          ],
        },
      ],
    };
    const issues = validateProject(invalid);
    expect(issues.some((issue) => issue.path.endsWith('/markers/0'))).toBe(true);
    expect(issues.some((issue) => issue.path.endsWith('/loop'))).toBe(true);
  });
});
