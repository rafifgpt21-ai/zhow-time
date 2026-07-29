import { describe, expect, it } from 'vitest';

import duplicateIdSource from '../../schemas/golden/v1/invalid/duplicate-id.zhow?raw';
import unsupportedFrameRateSource from '../../schemas/golden/v1/invalid/unsupported-frame-rate.zhow?raw';
import minimalSource from '../../schemas/golden/v1/valid/minimal.zhow?raw';
import { parseProject } from './project';

describe('project v1 golden corpus', () => {
  it('accepts the canonical minimal project', () => {
    expect(parseProject(minimalSource).meta.title).toBe('Phase One');
  });

  it.each([
    ['unsupported frame rate', unsupportedFrameRateSource],
    ['duplicate identifier', duplicateIdSource],
  ])('rejects %s', (_name, source) => {
    expect(() => parseProject(source)).toThrow();
  });
});
