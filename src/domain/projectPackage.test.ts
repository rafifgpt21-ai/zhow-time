import { describe, expect, it } from 'vitest';
import { unzipSync, zipSync } from 'fflate';

import { createProject, type NewProjectInput } from './project';
import { createProjectPackage, importProjectPackage } from './projectPackage';

const input: NewProjectInput = {
  title: 'Package Test',
  frameRate: { numerator: 25000, denominator: 1000, dropFrame: false },
  sampleRate: 48000,
  canvasWidth: 1920,
  canvasHeight: 1080,
  bpm: 120,
  timeSignatureNumerator: 4,
  timeSignatureDenominator: 4,
};

describe('project packages', () => {
  it('round-trips a project and checksum-verified assets', async () => {
    const project = createProject(input, {
      id: '0198fe5b-ecb3-7d21-8db8-7ba9039d356d',
    });
    project.assets.push({
      id: '0198fe5b-ecb3-7d21-8db8-7ba9039d356e',
      kind: 'audio',
      displayName: 'Main.wav',
      relativePath: 'media/Main.wav',
      byteLength: '4',
    });

    const packaged = await createProjectPackage(
      project,
      new Map([['0198fe5b-ecb3-7d21-8db8-7ba9039d356e', new Uint8Array([1, 2, 3, 4])]]),
    );
    const imported = await importProjectPackage(packaged);

    expect(imported.project.projectId).toBe(project.projectId);
    expect(imported.assets.get(project.assets[0].id)).toEqual(new Uint8Array([1, 2, 3, 4]));
  });

  it('rejects content changed after checksums were recorded', async () => {
    const project = createProject(input, {
      id: '0198fe5b-ecb3-7d21-8db8-7ba9039d356d',
    });
    project.assets.push({
      id: '0198fe5b-ecb3-7d21-8db8-7ba9039d356e',
      kind: 'audio',
      displayName: 'Main.wav',
      byteLength: '4',
    });
    const packaged = await createProjectPackage(
      project,
      new Map([['0198fe5b-ecb3-7d21-8db8-7ba9039d356e', new Uint8Array([1, 2, 3, 4])]]),
    );
    const entries = unzipSync(packaged);
    entries['assets/0198fe5b-ecb3-7d21-8db8-7ba9039d356e/Main.wav'] = new Uint8Array([4, 3, 2, 1]);

    await expect(importProjectPackage(zipSync(entries))).rejects.toThrow(
      'failed checksum verification',
    );
  });

  it('rejects archive traversal paths', async () => {
    await expect(
      importProjectPackage(zipSync({ '../outside.txt': new Uint8Array([1]) })),
    ).rejects.toThrow('Unsafe package path');
  });
});
