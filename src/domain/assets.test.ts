import { describe, expect, it } from 'vitest';

import { createAssetBin, deleteAssetBin, descendantBinIds, moveAssetToBin } from './assets';
import { createProject } from './project';

function project() {
  return createProject({
    title: 'Media pool',
    frameRate: { numerator: 30000, denominator: 1000, dropFrame: false },
    sampleRate: 48000,
    canvasWidth: 1920,
    canvasHeight: 1080,
  });
}

describe('asset bins', () => {
  it('creates nested bins and moves assets into them', () => {
    const root = createAssetBin(
      project(),
      'Footage',
      undefined,
      '10000000-0000-4000-8000-000000000001',
    );
    const nested = createAssetBin(
      root,
      'Day 1',
      root.assetBins?.[0]?.id,
      '10000000-0000-4000-8000-000000000002',
    );
    const withAsset = {
      ...nested,
      assets: [
        {
          id: '10000000-0000-4000-8000-000000000003',
          kind: 'video' as const,
          displayName: 'Take 1.mov',
          byteLength: '100',
        },
      ],
    };
    const moved = moveAssetToBin(withAsset, withAsset.assets[0].id, nested.assetBins?.[1]?.id);

    expect(moved.assets[0].binId).toBe('10000000-0000-4000-8000-000000000002');
    expect(descendantBinIds(moved.assetBins ?? [], moved.assetBins?.[0]?.id ?? '')).toEqual(
      new Set(['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002']),
    );
  });

  it('moves child bins and assets up when a bin is removed', () => {
    let value = createAssetBin(
      project(),
      'Footage',
      undefined,
      '10000000-0000-4000-8000-000000000011',
    );
    value = createAssetBin(
      value,
      'Day 1',
      value.assetBins?.[0]?.id,
      '10000000-0000-4000-8000-000000000012',
    );
    value = {
      ...value,
      assets: [
        {
          id: '10000000-0000-4000-8000-000000000013',
          kind: 'audio',
          displayName: 'Room.wav',
          byteLength: '50',
          binId: '10000000-0000-4000-8000-000000000011',
        },
      ],
    };

    const removed = deleteAssetBin(value, '10000000-0000-4000-8000-000000000011');
    expect(removed.assets[0].binId).toBeUndefined();
    expect(removed.assetBins?.[0].parentId).toBeUndefined();
  });
});
