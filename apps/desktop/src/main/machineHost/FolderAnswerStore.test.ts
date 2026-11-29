import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { JsonStateFile } from '../state/JsonStateFile';
import { FolderAnswerStore } from './FolderAnswerStore';
import type { FolderAnswersStateFile } from './FolderAnswerStore';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const fileIn = () => {
  const dir = mkdtempSync(join(tmpdir(), 'consola-answers-'));
  made.push(dir);
  return join(dir, 'folder-answers.json');
};

describe('FolderAnswerStore', () => {
  it("keeps each folder's answer by its real path, on disk, and reads it back", () => {
    const path = fileIn();
    const store = new FolderAnswerStore(new JsonStateFile<FolderAnswersStateFile>(path));
    store.load();
    expect(store.get('/Users/sprocket/catalog-portal')).toBeUndefined();
    store.set('/Users/sprocket/catalog-portal', 'no');
    store.set('/Users/sprocket/other', 'yes');
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      version: 1,
      folders: { '/Users/sprocket/catalog-portal': 'no', '/Users/sprocket/other': 'yes' },
    });
    const again = new FolderAnswerStore(new JsonStateFile<FolderAnswersStateFile>(path));
    again.load();
    expect(again.get('/Users/sprocket/catalog-portal')).toBe('no');
    expect(again.get('/Users/sprocket/other')).toBe('yes');
  });

  it('skips what it cannot read, and starts empty on a file that is not JSON', () => {
    const path = fileIn();
    writeFileSync(
      path,
      JSON.stringify({ version: 1, folders: { relative: 'yes', '/ok': 'maybe', '/good': 'no' } }),
    );
    const store = new FolderAnswerStore(new JsonStateFile<FolderAnswersStateFile>(path));
    store.load();
    expect([store.get('relative'), store.get('/ok'), store.get('/good')]).toEqual([
      undefined,
      undefined,
      'no',
    ]);
    const broken = fileIn();
    writeFileSync(broken, '{');
    const empty = new FolderAnswerStore(new JsonStateFile<FolderAnswersStateFile>(broken));
    expect(() => empty.load()).not.toThrow();
    expect(empty.get('/good')).toBeUndefined();
  });
});
