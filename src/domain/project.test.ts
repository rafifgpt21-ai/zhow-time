import { describe, expect, it } from 'vitest';

import {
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
  bpm: 96,
  timeSignatureNumerator: 4,
  timeSignatureDenominator: 4,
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
    expect(parsed.tempoMap[0]?.startTick).toBe('0');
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
});
