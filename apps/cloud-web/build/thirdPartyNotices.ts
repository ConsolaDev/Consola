/// <reference types="node" />
/**
 * Writes `dist/THIRD-PARTY-NOTICES`: the licence text of every package the build bundles but
 * this app's own, from the modules the bundle actually holds. MIT, ISC and BSD require the
 * copyright and permission notice to go with every copy, Apache-2.0 a copy of the licence, and
 * the page's JavaScript and CSS are copies handed to every browser that opens it, so each package
 * the bundle holds (React, Radix, CodeMirror, Effect, the chat's Markdown, the forks of t3's code
 * under t3's notice…) gets an entry: its name and version, its licence, and its text, which is the
 * package's own `LICENSE`, `COPYING` or `NOTICE` files (and a `LICENSES/` folder), or, for a
 * package that ships none, its licence's SPDX text with the copyright its readme or `author`
 * names. Consola's own AGPL packages are this app's own code, whose source the page links to
 * (AGPL §13), and have none.
 *
 * The build fails on a package whose licence is not known and on one that has no text to carry,
 * a workspace package included, rather than shipping without it.
 *
 * Ported from `@consola/agent-ui`'s `build/bundleGuards.ts` (the chat's earlier notices), which
 * goes with that package (42.55).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import type { Plugin } from 'vite';

/** The repository's own packages (`packages/<name>`), which the bundle reads from source. */
const WORKSPACE_PACKAGES = join(import.meta.dirname, '..', '..', '..', 'packages') + sep;

/**
 * The package an absolute module id lives in: a folder in a `node_modules` (the last one, so a
 * pnpm store's `.pnpm/<x>@<v>/node_modules/<x>` is the package), or one of the repository's own
 * packages. Null for a virtual module and for this app's own sources.
 */
export function packageDirOf(id: string, workspacePackages = WORKSPACE_PACKAGES): string | null {
  const clean = id.split('?')[0] ?? id;
  if (clean.startsWith('\0')) return null;
  const marker = `${sep}node_modules${sep}`;
  const at = clean.lastIndexOf(marker);
  if (at === -1) {
    if (!clean.startsWith(workspacePackages)) return null;
    const name = clean.slice(workspacePackages.length).split(sep)[0];
    return name === undefined || name === '' ? null : join(workspacePackages, name);
  }
  const rest = clean.slice(at + marker.length).split(sep);
  const length = rest[0]?.startsWith('@') ? 2 : 1;
  if (rest.length <= length) return null;
  return clean.slice(0, at + marker.length) + rest.slice(0, length).join(sep);
}

export type Notice = {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  /** The licence text: the copyright notice and the licence's terms, as its authors wrote them. */
  readonly text: string;
};

export const titleOf = ({ name, version }: Notice): string => `${name}@${version}`;

/** Below this, a file is not a licence's text but a pointer to one ("MIT, see README"). */
export const MIN_LICENSE_TEXT = 200;

/** Starts each entry (kept plain text: a NUL would make the file binary to every tool). */
export const ENTRY_MARK = `${'='.repeat(72)}\n`;

/** What an entry says instead of a text an entry above it already carries. */
export const sameTextAs = (title: string): string =>
  `(The same licence text as for ${title}, above.)`;

const LICENSE_FILE = /^(licen[sc]e|copying|notice)([.-].*)?$/i;

/** The licence texts a package ships: its own `LICENSE*` files, and a `LICENSES/` folder. */
function licenseTexts(dir: string): string[] {
  const texts: string[] = [];
  for (const entry of readdirSync(dir).sort()) {
    if (LICENSE_FILE.test(entry)) texts.push(readFileSync(join(dir, entry), 'utf8').trim());
  }
  const folder = join(dir, 'LICENSES');
  if (existsSync(folder)) {
    for (const entry of readdirSync(folder).sort()) {
      texts.push(readFileSync(join(folder, entry), 'utf8').trim());
    }
  }
  return texts.filter((text) => text !== '');
}

type Manifest = {
  name?: string;
  version?: string;
  license?: unknown;
  licenses?: unknown;
  author?: unknown;
};

function licenseOf(manifest: Manifest): string | undefined {
  if (typeof manifest.license === 'string') return manifest.license;
  if (Array.isArray(manifest.licenses)) {
    const types = manifest.licenses
      .map((entry: { type?: unknown }) => entry.type)
      .filter((type): type is string => typeof type === 'string');
    if (types.length > 0) return `(${types.join(' OR ')})`;
  }
  return undefined;
}

/**
 * Packages that ship no licence file and name no copyright holder, whose holder their
 * repository's licence names: each with that line and where it is from. Radix's primitives are
 * published from one repository (radix-ui/primitives), whose MIT `LICENSE` only some of them ship
 * (`@radix-ui/primitive` does: "Copyright (c) 2022 WorkOS").
 */
export const KNOWN_COPYRIGHTS: ReadonlyArray<{
  readonly name: RegExp;
  readonly copyright: string;
  readonly from: string;
}> = [
  {
    name: /^@radix-ui\/(react-[a-z-]+|number)$/,
    copyright: 'Copyright (c) 2022 WorkOS',
    from: "the radix-ui/primitives repository's LICENSE, which @radix-ui/primitive ships",
  },
];

/** A copyright line the package's readme starts, else one naming its `author`, and where from. */
const COPYRIGHT_LINE = /^[ \t]*Copyright[ \t]+(\(c\)|©)[ \t]+\S.*$/im;
function copyrightOf(
  dir: string,
  name: string,
  manifest: Manifest,
): { readonly line: string; readonly from: string } | undefined {
  for (const entry of readdirSync(dir).sort()) {
    if (!/^readme(\..*)?$/i.test(entry)) continue;
    const line = COPYRIGHT_LINE.exec(readFileSync(join(dir, entry), 'utf8'))?.[0];
    if (line !== undefined) return { line: line.trim(), from: 'its readme' };
  }
  const { author } = manifest;
  const holder =
    typeof author === 'string'
      ? author
      : typeof author === 'object' && author !== null && 'name' in author
        ? String(author.name)
        : undefined;
  if (holder !== undefined && holder.trim() !== '') {
    return { line: `Copyright (c) ${holder.trim()}`, from: "its package.json's author" };
  }
  const known = KNOWN_COPYRIGHTS.find((entry) => entry.name.test(name));
  return known && { line: known.copyright, from: known.from };
}

/**
 * The SPDX texts of the permissive licences a bundled package can name without shipping a
 * licence file: only licences whose whole text is the permission notice and the copyright line.
 * A package under any other licence that ships no text fails the build, to be looked at by hand.
 */
const SPDX_TEXTS: Readonly<Record<string, (copyright: string) => string>> = {
  MIT: (copyright) => `MIT License

${copyright}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`,
  ISC: (copyright) => `ISC License

${copyright}

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.`,
};

/** Consola's own code: a workspace package under the app's own licence, AGPL. */
const isOwnCode = (license: string, workspace: boolean) => workspace && license.startsWith('AGPL');

/**
 * The notice of one package folder; undefined for Consola's own AGPL code, which needs none. A
 * reason it cannot be written goes in `problems`.
 */
function packageNotice(dir: string, workspace: boolean, problems: string[]): Notice | undefined {
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Manifest;
  const name = manifest.name ?? dir;
  const version = manifest.version ?? '0.0.0';
  const id = `${name}@${version}`;
  const license = licenseOf(manifest);
  if (license === undefined || /^(unknown|unlicensed|see license)/i.test(license)) {
    problems.push(`${id} declares no known licence (${license ?? 'none'}).`);
    return undefined;
  }
  if (isOwnCode(license, workspace)) return undefined;
  const texts = licenseTexts(dir);
  if (texts.length > 0) return { name, version, license, text: texts.join('\n\n') };
  const spdx = SPDX_TEXTS[license];
  const copyright = copyrightOf(dir, name, manifest);
  if (workspace || spdx === undefined) {
    problems.push(
      workspace
        ? `${id} is ${license} and ships no LICENSE file: add its licence text to the package.`
        : `${id} is ${license}, ships no licence text, and there is no SPDX ${license} text ` +
            'to write instead.',
    );
    return undefined;
  }
  if (copyright === undefined) {
    problems.push(
      `${id} ships no licence text and names no copyright holder (no copyright line in its ` +
        'readme, no author, none in KNOWN_COPYRIGHTS).',
    );
    return undefined;
  }
  const text =
    `(${name} ships no licence file: the SPDX ${license} text, with the copyright line from ` +
    `${copyright.from}.)\n\n${spdx(copyright.line)}`;
  return { name, version, license, text };
}

/**
 * One notice per bundled package (a folder twice, or two of one version, gives one), sorted;
 * throws, naming every problem, when a licence is unknown or has no text to carry.
 */
export function noticesFor(
  packageDirs: Iterable<string>,
  workspacePackages = WORKSPACE_PACKAGES,
): Notice[] {
  const problems: string[] = [];
  const notices = new Map<string, Notice>();
  for (const dir of packageDirs) {
    const workspace = dir.startsWith(workspacePackages);
    const notice = packageNotice(dir, workspace, problems);
    if (notice !== undefined) notices.set(titleOf(notice), notice);
  }
  for (const notice of notices.values()) {
    if (notice.text.length < MIN_LICENSE_TEXT) {
      problems.push(
        `${titleOf(notice)}'s licence text is ${notice.text.length} characters, too short to be ` +
          'one: look at what it ships by hand.',
      );
    } else if (notice.text.includes(ENTRY_MARK)) {
      problems.push(`${titleOf(notice)}'s licence text holds the notices' entry mark.`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Third-party notices cannot be written:\n${problems.join('\n')}`);
  }
  return [...notices.values()].sort((a, b) => titleOf(a).localeCompare(titleOf(b)));
}

/** The notices file: a header, then one entry per notice, a text already written not repeated. */
export function renderNotices(notices: readonly Notice[]): string {
  const header =
    'THIRD-PARTY NOTICES\n\n' +
    "Consola Cloud's web app bundles the packages below, each under the licence named, with its " +
    'licence text: the copyright notice and the terms its authors ship. A text an entry above ' +
    "already carries is not repeated. The app's own code is AGPL-3.0-only, and the page links to " +
    'its source.\n';
  const written = new Map<string, string>();
  const entries = notices.map((notice) => {
    const title = titleOf(notice);
    const lines = [ENTRY_MARK.trimEnd(), title, `License: ${notice.license}`, ''];
    const first = written.get(notice.text);
    if (first === undefined) {
      written.set(notice.text, title);
      lines.push(notice.text);
    } else lines.push(sameTextAs(first));
    return lines.join('\n');
  });
  return `${[header, ...entries].join('\n')}\n`;
}

/** Every package folder the bundle's modules come from. */
export function packageDirsOf(
  moduleIds: Iterable<string>,
  workspacePackages = WORKSPACE_PACKAGES,
): Set<string> {
  const dirs = new Set<string>();
  for (const id of moduleIds) {
    const dir = packageDirOf(id, workspacePackages);
    if (dir !== null) dirs.add(dir);
  }
  return dirs;
}

/** The build's plugin: writes `THIRD-PARTY-NOTICES` beside the page, or fails the build. */
export function thirdPartyNotices(): Plugin {
  return {
    name: 'consola:third-party-notices',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'THIRD-PARTY-NOTICES',
        source: renderNotices(noticesFor(packageDirsOf(this.getModuleIds()))),
      });
    },
  };
}
