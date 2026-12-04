import { describe, expect, it } from 'vite-plus/test';

import {
  commandSummary,
  shortPath,
  withoutLeadingFolderChange,
  withShortPaths,
} from './commandSummary.ts';

const ROOT = '/Users/ada/code/sprocket/catalog-portal';

describe('withoutLeadingFolderChange', () => {
  it.each([
    ['cd /tmp/refs && grep -rn auth src', 'grep -rn auth src'],
    ['cd /tmp/refs; ls', 'ls'],
    ['cd /tmp/refs\nls -la', 'ls -la'],
    ['cd "/tmp/with space/refs" && ls', 'ls'],
    ["cd '/tmp/with space' && ls", 'ls'],
    [String.raw`cd /tmp/with\ space && ls`, 'ls'],
    ['cd "$(git rev-parse --show-toplevel)" && pnpm test', 'pnpm test'],
    ['cd $HOME/code && ls', 'ls'],
    ['cd -- /tmp && ls', 'ls'],
    ['cd - && ls', 'ls'],
    ['  cd a && cd b && ls', 'ls'],
  ])('%j leaves %j', (command, rest) => {
    expect(withoutLeadingFolderChange(command)).toBe(rest);
  });

  it.each([
    'cd /tmp/refs',
    'cd /tmp/refs &&',
    'cd && ls',
    'cd $(pick-a-folder) && ls',
    'cd `pick-a-folder` && ls',
    'cd /tmp || exit 1',
    'cdk deploy && ls',
    'ls && cd /tmp',
    '(cd /tmp && ls)',
    'pnpm test',
  ])('keeps %j', (command) => {
    expect(withoutLeadingFolderChange(command)).toBe(command);
  });
});

describe('a command written to be slow to read', () => {
  it('is read at once', () => {
    const command = `cd ${'a'.repeat(50_000)}(`;
    expect(withoutLeadingFolderChange(command)).toBe(command);
  });
});

describe('shortPath', () => {
  it('starts at the workspace when the path is inside it', () => {
    expect(shortPath(`${ROOT}/src/search.ts`, ROOT)).toBe('src/search.ts');
    expect(shortPath(`${ROOT}/src/search.ts`, `${ROOT}/`)).toBe('src/search.ts');
    expect(shortPath(ROOT, ROOT)).toBe('catalog-portal');
    expect(shortPath('./src/search.ts', ROOT)).toBe('src/search.ts');
    expect(shortPath('src/search.ts', ROOT)).toBe('src/search.ts');
  });

  it('keeps the end of a long path outside it, and a short one whole', () => {
    expect(shortPath('/private/tmp/claude/scratchpad/refs/orca', ROOT)).toBe(
      '…/scratchpad/refs/orca',
    );
    expect(shortPath(`${ROOT}-old/src/search.ts`, ROOT)).toBe('…/catalog-portal-old/src/search.ts');
    expect(shortPath('/etc/hosts', ROOT)).toBe('/etc/hosts');
    expect(shortPath('~/code/sprocket/a/b.ts', undefined)).toBe('…/sprocket/a/b.ts');
  });
});

describe('commandSummary', () => {
  it('is one line: no shell around it, no folder change, short paths', () => {
    expect(
      commandSummary(`bash -lc 'cd ${ROOT} && pnpm vitest run ${ROOT}/src/search.test.ts'`, ROOT),
    ).toBe('pnpm vitest run src/search.test.ts');
    expect(commandSummary('git commit -m "one\n\ntwo"', ROOT)).toBe('git commit -m "one two"');
    expect(commandSummary('sed -n 1,20p "/a/b/c/d/e.ts"', ROOT)).toBe('sed -n 1,20p "…/c/d/e.ts"');
  });

  it('keeps a command that only changes folder', () => {
    expect(commandSummary('cd /a/b/c/d/e', undefined)).toBe('cd …/c/d/e');
  });
});

describe('withShortPaths', () => {
  it('leaves addresses, flags and relative paths alone', () => {
    const text = 'curl https://docs.sprocket.test/a/b/c/d --out=build/a/b/c/d.html';
    expect(withShortPaths(text, ROOT)).toBe(text);
    expect(withShortPaths('Read /a/b/c/d/e.ts', ROOT)).toBe('Read …/c/d/e.ts');
  });
});
