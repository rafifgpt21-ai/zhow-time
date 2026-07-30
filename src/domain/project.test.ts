import { describe, expect, it } from 'vitest';

import {
  PROJECT_TICKS_PER_SECOND,
  createPhaseTwoDemoShow,
  createProject,
  parseProject,
  serializeProject,
  validateProject,
  type NewProjectInput,
} from './project';

const input: NewProjectInput = {
  title: 'Theater',
  frameRate: { numerator: 30000, denominator: 1001, dropFrame: true },
  sampleRate: 48000,
  canvasWidth: 3840,
  canvasHeight: 2160,
};

describe('project domain', () => {
  it('creates a schema-valid project and preserves tick strings', () => {
    const project = createProject(input, {
      id: '0198fe5b-ecb3-7d21-8db8-7ba9039d356d',
      now: new Date('2026-07-29T00:00:00Z'),
    });
    const serialized = serializeProject(project);
    const parsed = parseProject(serialized);

    expect(validateProject(parsed)).toEqual([]);
    expect(parsed.schemaVersion).toBe(2);
    expect('tempoMap' in parsed).toBe(false);
    expect(parsed.meta.title).toBe('Theater');
  });

  it('rejects unsupported frame-rate combinations', () => {
    const project = createProject(input);
    project.meta.frameRate = {
      numerator: 24000,
      denominator: 1001,
      dropFrame: false,
    };

    expect(validateProject(project)).toContainEqual({
      path: '/meta/frameRate',
      message: 'Unsupported frame-rate combination',
    });
  });

  it('rejects an audio track bound to a missing media asset', () => {
    const project = createPhaseTwoDemoShow(createProject(input));
    const track = project.eventGroups[0]?.events[0]?.tracks.find(
      (candidate) => candidate.type === 'audio',
    );
    if (!track?.audio) throw new Error('demo audio track is missing');
    track.audio.assetId = '0198fe5b-ecb3-7d21-8db8-7ba9039d3999';

    expect(validateProject(project)).toContainEqual({
      path: '/eventGroups/0/events/0/tracks/1/audio/assetId',
      message: 'Audio track must reference an audio asset in this project',
    });
  });

  it('supports multiple Tempo Clips with a free-time gap in one event', () => {
    const project = createPhaseTwoDemoShow(createProject(input));
    const event = project.eventGroups[1]?.events[0];
    const tempo = event?.tracks[0]?.tempo;

    expect(validateProject(project)).toEqual([]);
    expect(event?.tracks[0]?.type).toBe('tempo');
    expect(tempo?.clips).toHaveLength(2);
    expect(tempo?.clips[0]?.startTick).toBe('0');
    expect(tempo?.clips[1]?.startTick).toBe((PROJECT_TICKS_PER_SECOND * 6n).toString());
  });
});
