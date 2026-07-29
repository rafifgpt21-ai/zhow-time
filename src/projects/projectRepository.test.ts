import { beforeEach, describe, expect, it } from 'vitest';

import { type NewProjectInput } from '../domain/project';
import { BrowserProjectRepository } from './projectRepository';

const input: NewProjectInput = {
  title: 'Concert 2027',
  frameRate: { numerator: 60000, denominator: 1000, dropFrame: false },
  sampleRate: 48000,
  canvasWidth: 1920,
  canvasHeight: 1080,
  bpm: 120,
  timeSignatureNumerator: 4,
  timeSignatureDenominator: 4,
};

describe('BrowserProjectRepository', () => {
  let repository: BrowserProjectRepository;

  beforeEach(() => {
    localStorage.clear();
    repository = new BrowserProjectRepository(localStorage);
  });

  it('creates, lists, reopens, pins, and removes a recent project', async () => {
    const created = await repository.create('shows/concert', input);
    expect(created.path).toBe('shows/concert.zhow');

    expect(await repository.listRecent()).toMatchObject([
      {
        path: 'shows/concert.zhow',
        title: 'Concert 2027',
        pinned: false,
        available: true,
      },
    ]);

    await repository.togglePinned(created.path);
    expect((await repository.listRecent())[0]?.pinned).toBe(true);

    const opened = await repository.open(created.path);
    expect(opened.project.projectId).toBe(created.project.projectId);

    await repository.removeRecent(created.path);
    expect(await repository.listRecent()).toEqual([]);
  });

  it('keeps autosave recovery separate from the saved project', async () => {
    const created = await repository.create('shows/concert.zhow', input);
    const dirty = {
      ...created,
      dirty: true,
      project: {
        ...created.project,
        meta: { ...created.project.meta, title: 'Recovered title' },
      },
    };

    await repository.autosave(dirty);
    const candidates = await repository.listRecoveries();
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.title).toBe('Recovered title');

    const recovered = await repository.recover(created.path);
    expect(recovered.recovered).toBe(true);
    expect(recovered.dirty).toBe(true);

    const saved = await repository.open(created.path);
    expect(saved.project.meta.title).toBe('Concert 2027');
  });
});
