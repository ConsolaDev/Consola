// @effect-diagnostics nodeBuiltinImport:off - A real checkout, made with git in a temporary folder.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { showChangesAnswer } from '../core/consolaApps.ts';
import { readCheckoutChanges } from './checkoutChanges.ts';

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
});
