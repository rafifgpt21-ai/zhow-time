import { describe, expect, it } from 'vitest';

import {
  createDefaultVideoSettings,
  createProject,
  type PlaybackEvent,
  type ProjectTrack,
  validateProject,
} from './project';
import { importAndPlaceMedia, snapTimelineTick, updateMediaClip } from './timeline';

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
});
