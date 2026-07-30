import { describe, expect, it } from 'vitest';

import duplicateIdSource from '../../schemas/golden/v1/invalid/duplicate-id.zhow?raw';
import unsupportedFrameRateSource from '../../schemas/golden/v1/invalid/unsupported-frame-rate.zhow?raw';
import legacyMinimalSource from '../../schemas/golden/v1/valid/minimal.zhow?raw';
import minimalSource from '../../schemas/golden/v2/valid/minimal.zhow?raw';
import tempoRegionsSource from '../../schemas/golden/v2/valid/multiple-tempo-regions.zhow?raw';
import { parseProject } from './project';

describe('project golden corpus', () => {
  it('accepts canonical v2 projects with and without Tempo Clips', () => {
    expect(parseProject(minimalSource).schemaVersion).toBe(2);
    expect(parseProject(tempoRegionsSource).eventGroups[0]?.events[0]?.tracks[0]?.type).toBe(
      'tempo',
    );
  });

  it('migrates v1 project tempo into schema v2', () => {
    const legacy = JSON.parse(legacyMinimalSource) as Record<string, unknown>;
    legacy.eventGroups = [
      {
        id: '0198fe5b-ecb3-7d21-8db8-7ba9039d3570',
        name: 'Show',
        color: '#42c9bb',
        events: [
          {
            id: '0198fe5b-ecb3-7d21-8db8-7ba9039d3571',
            name: 'Opening',
            durationTick: '705600000',
            nextAction: 'stop',
            tracks: [],
          },
        ],
      },
    ];
    const source = JSON.stringify(legacy);
    const migrated = parseProject(source);
    const migratedAgain = parseProject(source);
    const tempoTrack = migrated.eventGroups[0]?.events[0]?.tracks[0];

    expect(migrated.schemaVersion).toBe(2);
    expect('tempoMap' in migrated).toBe(false);
    expect(tempoTrack?.type).toBe('tempo');
    expect(tempoTrack?.tempo?.clips).toHaveLength(1);
    expect(tempoTrack?.id).toBe(migratedAgain.eventGroups[0]?.events[0]?.tracks[0]?.id);
  });

  it.each([
    ['unsupported frame rate', unsupportedFrameRateSource],
    ['duplicate identifier', duplicateIdSource],
  ])('rejects %s', (_name, source) => {
    expect(() => parseProject(source)).toThrow();
  });
});
