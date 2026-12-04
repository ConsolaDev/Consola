import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { passes, RemovalsWanted } from './RemovalsWanted';
import type { RemovalsWantedStateFile } from './RemovalsWanted';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consola-wanted-')));
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

describe('RemovalsWanted', () => {
  it('keeps each folder a delete wanted gone by its real path, written as it changes', () => {
    let written: RemovalsWantedStateFile | null = null;
    const file = {
      read: () => written,
      write: (value: RemovalsWantedStateFile) => (written = value),
    };
    const wanted = new RemovalsWanted(file);
    const root = path.join(base, 'worktrees');
    fs.mkdirSync(root);
    fs.symlinkSync(root, path.join(base, 'linked'));
    const tree = path.join(root, 'catalog-portal-1a2b3c4d');
    wanted.add(path.join(base, 'linked', 'catalog-portal-1a2b3c4d'), 'Fix search', 1000);
    expect(written).toEqual({
      version: 1,
      removals: [{ path: tree, sessionName: 'Fix search', wantedAt: 1000 }],
    });
    expect(wanted.has(tree)).toBe(true);

    // Read back by the next launch, anything malformed skipped.
    written = {
      version: 1,
      removals: [
        ...written!.removals,
        { path: 'relative', sessionName: 'x', wantedAt: 1 },
        { path: '/no-name', wantedAt: 1 },
      ] as RemovalsWantedStateFile['removals'],
    };
    const next = new RemovalsWanted(file);
    next.load();
    expect(next.list()).toEqual([{ path: tree, sessionName: 'Fix search', wantedAt: 1000 }]);
    next.drop(tree);
    expect(written).toEqual({ version: 1, removals: [] });
    expect(next.size).toBe(0);
  });

  it('tries again only for what keeps a tree for a while, never for work in it', () => {
    for (const kind of [
      'busy',
      'held',
      'process',
      'recently-prepared',
      'unknown',
      'open-on-host',
    ] as const) {
      expect(passes({ kind, detail: '' })).toBe(true);
    }
    for (const kind of [
      'dirty',
      'unpublished',
      'shared',
      'opted-out',
      'locked',
      'nested-repo',
    ] as const) {
      expect(passes({ kind, detail: '' })).toBe(false);
    }
    expect(passes(undefined)).toBe(false);
  });
});
