import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KEPT_LISTS, keptListOf } from './pluginLists.js';

describe('the lists Consola keeps', () => {
  it('are each one repository and one source', () => {
    const distinct = (of: ReadonlyArray<string | number>) => new Set(of).size;
    expect(distinct(KEPT_LISTS.map((each) => each.sourceId))).toBe(KEPT_LISTS.length);
    expect(distinct(KEPT_LISTS.map((each) => each.repositoryId))).toBe(KEPT_LISTS.length);
    expect(distinct(KEPT_LISTS.map((each) => each.repository.toLowerCase()))).toBe(
      KEPT_LISTS.length,
    );
  });

  it('have the ids the migration that made them gave their sources', () => {
    const migration = readFileSync(
      new URL('../../drizzle/0020_single_plugins.sql', import.meta.url),
      'utf8',
    );
    const [consola, claude] = KEPT_LISTS;
    expect([consola?.sourceId, claude?.sourceId]).toEqual(['consola', 'claude']);
    expect(migration).toContain(`WHEN ${consola?.repositoryId} THEN 'consola' ELSE 'claude'`);
    expect(migration).toContain(`IN (${consola?.repositoryId}, ${claude?.repositoryId})`);
  });

  it('are known by their repository’s id, at its default branch and whole, and by nothing else', () => {
    for (const list of KEPT_LISTS) {
      const key = { repositoryId: list.repositoryId, ref: null, path: '' };
      expect(keptListOf(key)).toBe(list);
      expect(keptListOf({ ...key, ref: 'next' })).toBeNull();
      expect(keptListOf({ ...key, path: 'plugins/notes' })).toBeNull();
    }
    expect(keptListOf({ repositoryId: 7, ref: null, path: '' })).toBeNull();
  });
});
