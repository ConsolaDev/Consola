// @effect-diagnostics nodeBuiltinImport:off - A real checkout, made with git in a temporary folder.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { showChangesAnswer } from '../core/consolaApps.ts';
import {
  filtersOff,
  lazyFetchRefusal,
  readCheckoutChanges,
  readFolderConfig,
} from './checkoutChanges.ts';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'consola-changes-'));
  folders.push(made);
  return made;
};

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Sprocket',
      GIT_AUTHOR_EMAIL: 'dev@sprocket.example',
      GIT_COMMITTER_NAME: 'Sprocket',
      GIT_COMMITTER_EMAIL: 'dev@sprocket.example',
    },
  });

const checkout = (): string => {
  const cwd = folder();
  git(cwd, 'init', '--quiet', '--initial-branch=main');
  writeFileSync(join(cwd, 'catalog.ts'), 'export const items = [];\n');
  writeFileSync(join(cwd, 'old name.md'), 'notes\n');
  writeFileSync(join(cwd, '.gitignore'), 'dist/\n');
  git(cwd, 'add', '.');
  git(cwd, 'commit', '--quiet', '-m', 'first');
  return cwd;
};

const read = (cwd: string) => Effect.runPromise(readCheckoutChanges(cwd));

describe('readCheckoutChanges', () => {
  it('reads staged and unstaged changes against HEAD, a rename, and untracked files git does not ignore', async () => {
    const cwd = checkout();
    writeFileSync(join(cwd, 'catalog.ts'), 'export const items = ["<script>"];\n');
    renameSync(join(cwd, 'old name.md'), join(cwd, 'new name.md'));
    git(cwd, 'add', '-A', 'old name.md', 'new name.md');
    writeFileSync(join(cwd, 'draft é.txt'), 'draft\n');
    mkdirSync(join(cwd, 'dist'));
    writeFileSync(join(cwd, 'dist', 'out.js'), 'built\n');

    const result = await read(cwd);
    if (!result.ok) throw new Error(result.reason);
    expect(result.changes.base).toBe('HEAD');
    expect(result.changes.diff).toContain('+export const items = ["<script>"];');
    expect(result.changes.diff).toContain('rename to new name.md');
    const answer = showChangesAnswer(result.changes);
    if (answer.isError || 'value' in answer) throw new Error('expected text and structure');
    expect(answer.structured.files).toEqual([
      { path: 'catalog.ts', added: 1, removed: 1 },
      { path: 'new name.md', added: 0, removed: 0 },
    ]);
    // A path keeps its own characters (`core.quotePath=false`); an ignored file is not named.
    expect(answer.structured.untracked).toEqual(['draft é.txt']);
  });

  it('reads a repository with no commit against the empty tree', async () => {
    const cwd = folder();
    git(cwd, 'init', '--quiet');
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    git(cwd, 'add', 'a.txt');
    const result = await read(cwd);
    if (!result.ok) throw new Error(result.reason);
    expect(result.changes.base).toBe('no commit');
    expect(result.changes.diff).toContain('+a');
  });

  it('says so, in words, for a folder that is no checkout or not there', async () => {
    const plain = folder();
    const outside = await read(plain);
    expect(outside.ok).toBe(false);
    const gone = await read(join(plain, 'missing'));
    expect(gone.ok).toBe(false);
  });

  it('runs no program the folder names: no filesystem monitor, external diff or text conversion', async () => {
    const cwd = checkout();
    const marker = join(cwd, 'ran');
    const program = `touch ${JSON.stringify(marker)}`;
    git(cwd, 'config', 'core.fsmonitor', program);
    git(cwd, 'config', 'diff.external', program);
    git(cwd, 'config', 'diff.sprocket.textconv', program);
    writeFileSync(join(cwd, '.gitattributes'), 'catalog.ts diff=sprocket\n');
    writeFileSync(join(cwd, 'catalog.ts'), 'export const items = [1];\n');
    const result = await read(cwd);
    if (!result.ok) throw new Error(result.reason);
    expect(result.changes.diff).toContain('+export const items = [1];');
    expect(existsSync(marker)).toBe(false);
  });

  it('runs no filter the folder defines, on every read, even one it says is required', async () => {
    const cwd = checkout();
    const marker = join(cwd, 'filtered');
    // A clean and a process filter, from the folder's own config and a file it includes.
    git(cwd, 'config', 'filter.sprocket.clean', `touch ${JSON.stringify(marker)}; cat`);
    git(cwd, 'config', 'filter.sprocket.required', 'true');
    const included = join(cwd, '.git', 'more-config');
    writeFileSync(
      included,
      `[filter "catalog.portal"]\n\tprocess = touch ${JSON.stringify(marker)}\n`,
    );
    git(cwd, 'config', 'include.path', included);
    writeFileSync(join(cwd, '.gitattributes'), 'catalog.ts filter=sprocket\n');
    mkdirSync(join(cwd, '.git', 'info'), { recursive: true });
    writeFileSync(join(cwd, '.git', 'info', 'attributes'), '*.md filter=catalog.portal\n');
    writeFileSync(join(cwd, 'catalog.ts'), 'export const items = [1];\n');
    writeFileSync(join(cwd, 'old name.md'), 'notes, changed\n');
    for (const _read of [1, 2]) {
      const result = await read(cwd);
      if (!result.ok) throw new Error(result.reason);
      expect(result.changes.diff).toContain('+export const items = [1];');
      expect(result.changes.diff).toContain('+notes, changed');
      expect(existsSync(marker)).toBe(false);
    }
  });

  it('reads which filters the config defines, and whether it is a partial clone', () => {
    const config = readFolderConfig(
      [
        'filter.lfs.clean\ngit-lfs clean -- %f',
        'filter.lfs.process\ngit-lfs filter-process',
        'filter.catalog.portal.smudge\ncat',
        'remote.origin.promisor\ntrue',
        '',
      ].join('\0'),
    );
    expect(config).toEqual({ filters: ['lfs', 'catalog.portal'], partialClone: true });
    expect(filtersOff(config)).toEqual({
      ok: true,
      args: ['lfs', 'catalog.portal'].flatMap((name) =>
        ['clean=', 'smudge=', 'process=', 'required=false'].flatMap((setting) => [
          '-c',
          `filter.${name}.${setting}`,
        ]),
      ),
    });
    expect(filtersOff({ filters: ['a=b'], partialClone: false })).toEqual({ ok: false });
    expect(readFolderConfig('extensions.partialclone\norigin\0').partialClone).toBe(true);
    expect(readFolderConfig('remote.origin.promisor\nfalse\0').partialClone).toBe(false);
    expect(readFolderConfig('')).toEqual({ filters: [], partialClone: false });
  });

  it('reads a partial clone only with a git that will not fetch what it lacks', () => {
    const partial = { filters: [], partialClone: true };
    expect(lazyFetchRefusal('git version 2.39.5 (Apple Git-154)\n', partial)).toContain(
      'partial clone',
    );
    expect(lazyFetchRefusal('git version 1.9.0\n', partial)).not.toBeNull();
    expect(lazyFetchRefusal('not a version\n', partial)).not.toBeNull();
    expect(lazyFetchRefusal('git version 2.44.0\n', partial)).toBeNull();
    expect(lazyFetchRefusal('git version 3.0.1\n', partial)).toBeNull();
    expect(lazyFetchRefusal('git version 2.39.5\n', { filters: [], partialClone: false })).toBe(
      null,
    );
  });
});
