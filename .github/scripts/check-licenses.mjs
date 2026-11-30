// Checks that every installed dependency, in every workspace package and
// development ones included, declares a licence Consola can ship under
// AGPL-3.0-only (AGENTS.md, Licensing). Development dependencies count too:
// the web apps bundle some of theirs.
//
// It reads each package's own `license` field, through
// `pnpm licenses list`. An expression such as `(MIT OR CC0-1.0)` passes when
// one alternative passes; `(Apache-2.0 AND MIT)` needs every part to.

import { execFileSync } from 'node:child_process';

/** SPDX identifiers compatible with AGPL-3.0-only. */
export const ALLOWED = new Set([
  // Permissive.
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MIT-0',
  'Python-2.0',
  'Unlicense',
  'WTFPL',
  'Zlib',
  // Weak copyleft.
  'LGPL-2.1',
  'LGPL-2.1-only',
  'LGPL-2.1-or-later',
  'LGPL-3.0',
  'LGPL-3.0-only',
  'LGPL-3.0-or-later',
  'MPL-2.0',
  // Copyleft that GPL-3.0 can take in. GPL-2.0-only cannot.
  'AGPL-3.0',
  'AGPL-3.0-only',
  'AGPL-3.0-or-later',
  'GPL-2.0-or-later',
  'GPL-3.0',
  'GPL-3.0-only',
  'GPL-3.0-or-later',
  // Not code: data (caniuse-lite) and fonts, shipped as they are.
  'CC-BY-4.0',
  'OFL-1.1',
]);

/**
 * Packages whose declared licence this check cannot read but a person has
 * reviewed, keyed by name, with why each is allowed.
 */
export const REVIEWED = {};

const CURSOR_PLATFORM_BINARY =
  "The Cursor SDK's binary for one platform, installed with `@cursor/sdk` (above), under the same licence and going where it goes.";

/**
 * The closed-source agent SDKs, and their platform packages, that Consola
 * uses as ordinary npm dependencies of their harness packages (root
 * `AGENTS.md`, "Licensing"; `LICENSE-EXCEPTION` names each one). Their
 * licence blocks nothing: the desktop installer carries the JavaScript of
 * each SDK the machine host loads, beside its bundle, as t3code's and Orca's
 * desktop apps carry theirs. Three things never ship: the Claude Agent SDK's
 * own Claude Code executables, an SDK in a browser bundle, and a copy inlined
 * in a published package. Keyed by name, with what installs each and where it
 * goes. Each SDK here (beside its platform packages) is in `SDK_HARNESSES`
 * (`tools/closed-source-sdks.mjs`, where every place one may go is listed with
 * its check) and in `LICENSE-EXCEPTION`'s list, which
 * `check-closed-source-sdks.test.mjs` holds together.
 */
export const CLOSED_SOURCE_SDKS = {
  '@anthropic-ai/claude-agent-sdk':
    "Anthropic's own terms (SEE LICENSE IN README.md): a closed-source SDK, an ordinary dependency of `@consola/harness-claude` (Claude as a harness), which `@consola/host` runs (see `LICENSE-EXCEPTION`). The desktop installer carries its JavaScript beside the machine host's bundle (`Contents/Resources/machine-host/node_modules`, staged by `packages/host/scripts/stage-machine.ts`), and the session host's bundle (`packages/host/dist/session/consola-host.mjs`) holds it inside the `consola-session` sandbox template on Consola's own E2B account. Its own Claude Code executables (`@anthropic-ai/claude-agent-sdk-<platform>`) never ship: `pnpm-workspace.yaml`'s overrides never install them, the harness always hands the SDK the person's own `claude`, and the desktop build fails on one in the app (`apps/desktop/scripts/machine-host-pack.mjs`). No browser bundle holds it, and no package but its harness depends on it (`tools/closed-source-sdks.mjs` lists every place it may go, and what checks each).",
  '@cursor/sdk':
    "Cursor's own licence (SEE LICENSE IN LICENSE.md): a closed-source SDK, an ordinary dependency of `@consola/harness-cursor` (Cursor's harness, forked out of t3's provider-cursor; see `LICENSE-EXCEPTION`). No host registers that harness, so nothing Consola builds loads the SDK or carries it: the host's bundles refuse `@consola/harness-cursor`, and no browser bundle holds it (`tools/closed-source-sdks.mjs`). It joins the desktop installer, as the Claude Agent SDK's JavaScript is carried, its platform binaries as real files, only when a host registers that harness: the host depends on it, its bundles stop refusing it (`refuseCursor` and the check after the build), and the SDK joins `MACHINE_RUN_TIME_PACKAGES` (`packages/host/scripts/stage-machine.ts`).",
  '@cursor/sdk-darwin-arm64': CURSOR_PLATFORM_BINARY,
  '@cursor/sdk-darwin-x64': CURSOR_PLATFORM_BINARY,
  '@cursor/sdk-linux-arm64': CURSOR_PLATFORM_BINARY,
  '@cursor/sdk-linux-x64': CURSOR_PLATFORM_BINARY,
  '@cursor/sdk-win32-x64': CURSOR_PLATFORM_BINARY,
};

// SPDX matches identifiers without regard to case: `apache-2.0` is `Apache-2.0`.
const ALLOWED_IDS = new Set([...ALLOWED].map((id) => id.toLowerCase()));

/** Whether an SPDX expression lets Consola ship the package. */
export function allows(expression) {
  const alternatives = expression
    .replaceAll(/[()]/g, ' ')
    .split(/\s+OR\s+/i)
    .map((alternative) => alternative.trim());
  return alternatives.some((alternative) =>
    alternative
      .split(/\s+AND\s+/i)
      .map((id) => id.trim().replace(/\+$/, '-or-later').toLowerCase())
      .every((id) => ALLOWED_IDS.has(id)),
  );
}

/**
 * The packages `pnpm licenses list --json` reports whose licence is not
 * allowed, one entry per name and version.
 */
export function refusals(report) {
  const refused = [];
  for (const [license, packages] of Object.entries(report)) {
    if (allows(license)) continue;
    for (const pkg of packages) {
      if (pkg.name in REVIEWED || pkg.name in CLOSED_SOURCE_SDKS) continue;
      refused.push({ name: pkg.name, versions: pkg.versions, license });
    }
  }
  return refused.sort((a, b) => a.name.localeCompare(b.name));
}

function main() {
  const report = JSON.parse(
    execFileSync('pnpm', ['licenses', 'list', '--recursive', '--json'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    }),
  );
  const count = Object.values(report).reduce((sum, packages) => sum + packages.length, 0);
  const refused = refusals(report);
  if (refused.length === 0) {
    const closedSource = Object.entries(report)
      .filter(([license]) => !allows(license))
      .flatMap(([, packages]) => packages)
      .filter((pkg) => pkg.name in CLOSED_SOURCE_SDKS).length;
    console.log(
      closedSource === 0
        ? `All ${count} dependencies declare an AGPL-3.0-compatible licence.`
        : `All ${count} dependencies declare an AGPL-3.0-compatible licence, but ${closedSource} that are closed-source agent SDKs, which go only where CLOSED_SOURCE_SDKS says.`,
    );
    return;
  }
  for (const { name, versions, license } of refused) {
    console.log(
      `::error title=Licence not allowed::${name}@${versions.join(', ')} is licensed ${license}`,
    );
  }
  console.log(
    [
      '',
      `${refused.length} of ${count} dependencies declare a licence Consola cannot ship under`,
      'AGPL-3.0-only. Replace them, or, if the licence is compatible and only unreadable here,',
      'add the SPDX identifier to ALLOWED or the package to REVIEWED in',
      '.github/scripts/check-licenses.mjs with the reason.',
    ].join('\n'),
  );
  process.exitCode = 1;
}

if (import.meta.main) main();
