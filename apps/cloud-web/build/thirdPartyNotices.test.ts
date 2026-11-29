/// <reference types="node" />
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ENTRY_MARK,
  noticesFor,
  packageDirOf,
  packageDirsOf,
  renderNotices,
  sameTextAs,
} from './thirdPartyNotices';

/** An MIT licence's text, long enough to be one. */
const mitText = (holder: string) =>
  `MIT License\n\nCopyright (c) ${holder}\n\n${'Permission is hereby granted, free of charge. '.repeat(6)}`;

let root: string;
let packages: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cloud-web-notices-'));
  packages = join(root, 'packages') + sep;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A package folder under `node_modules` (or `packages/`, `workspace`) with these files. */
function aPackage(
  name: string,
  manifest: { readonly license?: string; readonly author?: { readonly name: string } },
  files: Record<string, string> = {},
  workspace = false,
): string {
  const dir = workspace
    ? join(packages, name.split('/').pop() ?? name)
    : join(root, 'node_modules', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...manifest }));
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return dir;
}

describe('the package a bundled module is in', () => {
  it('is the last node_modules folder, scoped or not, or a workspace package', () => {
    const store = join(root, 'node_modules', '.pnpm', 'react@19.2.4', 'node_modules');
    expect(packageDirOf(join(store, 'react', 'index.js'), packages)).toBe(join(store, 'react'));
    expect(packageDirOf(join(store, '@radix-ui', 'themes', 'dist', 'x.js?v=1'), packages)).toBe(
      join(store, '@radix-ui', 'themes'),
    );
    expect(packageDirOf(join(packages, 'conversation-client', 'src', 'a.ts'), packages)).toBe(
      join(packages, 'conversation-client'),
    );
  });

  it('is none for a virtual module or this app’s own source', () => {
    expect(packageDirOf('\0vite/preload-helper.js', packages)).toBeNull();
    expect(packageDirOf(join(root, 'apps', 'cloud-web', 'src', 'main.tsx'), packages)).toBeNull();
    expect(packageDirOf(join(root, 'node_modules', 'react'), packages)).toBeNull();
  });

  it('is gathered once per folder from every module', () => {
    const react = join(root, 'node_modules', 'react');
    expect(
      packageDirsOf(
        [join(react, 'index.js'), join(react, 'cjs', 'react.js'), '\0virtual'],
        packages,
      ),
    ).toEqual(new Set([react]));
  });
});

describe('the notices', () => {
  it('carry each package’s own licence files', () => {
    const dir = aPackage('react', { license: 'MIT' }, { LICENSE: mitText('Meta Platforms') });
    expect(noticesFor([dir, dir], packages)).toEqual([
      { name: 'react', version: '1.0.0', license: 'MIT', text: mitText('Meta Platforms').trim() },
    ]);
  });

  it('write the SPDX text for a package that ships none, with the copyright it names', () => {
    const fromReadme = aPackage(
      'micromark',
      { license: 'MIT' },
      {
        'readme.md': '# micromark\n\nCopyright (c) Titus Wormer\n',
      },
    );
    const fromAuthor = aPackage('parse-entities', { license: 'ISC', author: { name: 'Sprocket' } });
    const known = aPackage('@radix-ui/react-direction', { license: 'MIT' });
    const [radix, readme, author] = noticesFor([fromReadme, fromAuthor, known], packages);
    expect(readme?.text).toContain('the copyright line from its readme');
    expect(readme?.text).toContain('Copyright (c) Titus Wormer');
    expect(author?.text).toContain('ISC License\n\nCopyright (c) Sprocket');
    expect(radix?.text).toContain('Copyright (c) 2022 WorkOS');
    expect(radix?.text).toContain('radix-ui/primitives');
  });

  it('leave out Consola’s own AGPL packages, and keep a workspace fork’s notice', () => {
    const own = aPackage('@consola/conversation-ui', { license: 'AGPL-3.0-only' }, {}, true);
    const fork = aPackage(
      '@consola/conversation-client',
      { license: 'MIT' },
      { LICENSE: mitText('2026 T3 Tools Inc.') },
      true,
    );
    expect(noticesFor([own, fork], packages).map((notice) => notice.name)).toEqual([
      '@consola/conversation-client',
    ]);
  });

  it('fail the build, naming every package, for a licence unknown or with no text to carry', () => {
    const workspace = aPackage('@consola/forked', { license: 'MIT' }, {}, true);
    const unknown = aPackage('mystery', {});
    const apache = aPackage('apache-thing', { license: 'Apache-2.0' });
    const anonymous = aPackage('anonymous', { license: 'MIT' });
    const pointer = aPackage('pointer', { license: 'MIT' }, { LICENSE: 'MIT, see README.' });
    let thrown: unknown;
    try {
      noticesFor([workspace, unknown, apache, anonymous, pointer], packages);
    } catch (error) {
      thrown = error;
    }
    const message = thrown instanceof Error ? thrown.message : '';
    expect(message).toContain('@consola/forked@1.0.0 is MIT and ships no LICENSE file');
    expect(message).toContain('mystery@1.0.0 declares no known licence (none)');
    expect(message).toContain('apache-thing@1.0.0 is Apache-2.0, ships no licence text');
    expect(message).toContain(
      'anonymous@1.0.0 ships no licence text and names no copyright holder',
    );
    expect(message).toContain("pointer@1.0.0's licence text is 16 characters, too short");
  });
});

describe('the notices file', () => {
  it('names each package and its licence, and a text already written only once', () => {
    const text = mitText('Sprocket');
    const rendered = renderNotices([
      { name: 'a', version: '1.0.0', license: 'MIT', text },
      { name: 'b', version: '2.0.0', license: 'MIT', text },
    ]);
    const entries = rendered.split(ENTRY_MARK);
    expect(entries[0]).toContain("Consola Cloud's web app bundles the packages below");
    expect(entries[1]).toBe(`a@1.0.0\nLicense: MIT\n\n${text}\n`);
    expect(entries[2]).toBe(`b@2.0.0\nLicense: MIT\n\n${sameTextAs('a@1.0.0')}\n`);
  });
});
