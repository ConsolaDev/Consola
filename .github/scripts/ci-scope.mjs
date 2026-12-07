// Decides what CI checks: which packages a pull request can break, and so
// which of ci.yml's jobs run. Writes the answer to the step's outputs and to
// the run's summary.
//
// Turborepo answers most of it. `turbo ls --affected` lists the packages a
// change touches and every package that depends on them, read from the
// workspace graph and, for dependency changes, the lockfile. The rules below
// cover what that graph cannot see.

import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Files every package's install or checks depend on. A change to one checks
 * everything. An entry ending in `/` is a folder.
 */
export const CHECKS_EVERYTHING = [
  '.github/workflows/ci.yml',
  '.github/actions/',
  '.github/scripts/',
  'package.json',
  'pnpm-workspace.yaml',
  'patches/',
  // The compiler options and Effect rules every effect-tsgo package extends.
  'tsconfig.base.json',
  'turbo.json',
];

const DESKTOP = 'consola';
const WEBSITE = '@consola/website';
const CLOUD_API = '@consola/cloud-api';
const CLOUD_WEB = '@consola/cloud-web';
const SESSION_GATEWAY = '@consola/session-gateway';
const RELAY = '@consola/relay';
const RUNNER = '@consola/runner';
const CONVERSATION_UI = '@consola/conversation-ui';

/**
 * Where the closed-source agent SDKs may go (tools/closed-source-sdks.mjs),
 * with its types, which belongs to no package: every browser build reads it
 * by path, for the guard it runs and the check of what it wrote. A change to
 * it checks each of those builds (the website's through the desktop's rule).
 * ci-scope.test.mjs checks no other package reads it.
 */
export const SDK_RULES = ['tools/closed-source-sdks.mjs', 'tools/closed-source-sdks.d.mts'];
export const SDK_RULES_READERS = [CLOUD_WEB, DESKTOP, WEBSITE, CONVERSATION_UI];

/**
 * Files only the website's deploy reads (vercel-prune.mjs is the first half of
 * its install), and the Website job's copy of what it uploads, which belong to
 * no package.
 */
const WEBSITE_DEPLOY = new Set([
  'vercel.json',
  '.vercelignore',
  'tools/vercel-prune.mjs',
  'tools/vercel-upload.mjs',
]);

/**
 * Files outside every package that every image's build reads: `.dockerignore` says what each
 * Dockerfile's build may read, and `tools/image-tools/` holds the tools each one installs (turbo
 * and pnpm, checked against their lockfile). A change to one builds every package's image again
 * (`images`). A package's own Dockerfile is in its folder, so the graph counts it as the package's.
 */
export const IMAGE_INPUTS = [
  '.dockerignore',
  'tools/image-tools/package.json',
  'tools/image-tools/package-lock.json',
];

const matches = (file, pattern) =>
  pattern.endsWith('/') ? file.startsWith(pattern) : file === pattern;

/**
 * @param {{ event: string, changedFiles: string[], affected: string[], all: string[], images?: string[] }} change
 *   `affected` is what `turbo ls --affected` reported, `all` every package,
 *   `images` the packages with a Dockerfile in their folder.
 * @returns {{ reason: string, desktop: boolean, website: boolean, packages: string[] }}
 *   `packages` holds every package to check other than the desktop and the
 *   website, which have jobs of their own.
 */
export function scope({ event, changedFiles, affected, all, images = [] }) {
  if (event !== 'pull_request') {
    return plan(all, `A ${event} event checks everything.`);
  }
  const trigger = changedFiles.find((file) => CHECKS_EVERYTHING.some((p) => matches(file, p)));
  if (trigger) {
    return plan(all, `\`${trigger}\` changed, and every package's checks depend on it.`);
  }
  const packages = new Set(affected);
  if (changedFiles.some((file) => SDK_RULES.includes(file))) {
    for (const reader of SDK_RULES_READERS) packages.add(reader);
  }
  // What every image's build reads, outside every package: each package that builds an image is
  // checked, and so builds it again.
  if (changedFiles.some((file) => IMAGE_INPUTS.includes(file))) {
    for (const name of images) packages.add(name);
  }
  // The website's demo is the desktop's renderer, imported by path, which its
  // package.json does not declare. A change to a package the renderer bundles
  // affects the desktop, so it checks the website too.
  if (packages.has(DESKTOP)) packages.add(WEBSITE);
  // The web app's, the session gateway's, the relay's and the runner's API types are generated
  // from cloud-api's openapi.json, read as a file: no app imports another, so the graph cannot
  // say they depend on the API.
  if (packages.has(CLOUD_API)) {
    packages.add(CLOUD_WEB);
    packages.add(SESSION_GATEWAY);
    packages.add(RELAY);
    packages.add(RUNNER);
  }
  if (changedFiles.some((file) => WEBSITE_DEPLOY.has(file))) packages.add(WEBSITE);
  return plan(
    [...packages],
    packages.size > 0
      ? 'These are the packages this change affects, and the packages that depend on them.'
      : 'This change affects no package.',
  );
}

function plan(packages, reason) {
  const set = new Set(packages);
  const ownJob = new Set([DESKTOP, WEBSITE]);
  return {
    reason,
    desktop: set.has(DESKTOP),
    website: set.has(WEBSITE),
    packages: [...set].filter((name) => !ownJob.has(name)).sort(),
  };
}

const run = (command, args, env = {}) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'inherit'],
  });

const packageNames = (turboJson) => JSON.parse(turboJson).packages.items.map((item) => item.name);

function main() {
  const event = process.env.GITHUB_EVENT_NAME ?? 'local';
  const listed = run('pnpm', ['exec', 'turbo', 'ls', '--output=json']);
  const all = packageNames(listed);
  const images = JSON.parse(listed)
    .packages.items.filter((item) => existsSync(join(item.path, 'Dockerfile')))
    .map((item) => item.name);
  let changedFiles = [];
  let affected = [];
  if (event === 'pull_request') {
    // actions/checkout puts a pull request on its merge commit, whose first
    // parent is the commit of the base branch it merges into.
    const base = run('git', ['rev-parse', 'HEAD^1']).trim();
    changedFiles = run('git', ['diff', '--name-only', base, 'HEAD']).split('\n').filter(Boolean);
    affected = packageNames(
      run('pnpm', ['exec', 'turbo', 'ls', '--affected', '--output=json'], {
        TURBO_SCM_BASE: base,
        TURBO_SCM_HEAD: 'HEAD',
      }),
    );
  }

  const result = scope({ event, changedFiles, affected, all, images });
  const lines = [
    `desktop=${result.desktop}`,
    `website=${result.website}`,
    `packages=${JSON.stringify(result.packages)}`,
  ];
  console.log(result.reason);
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const yesNo = (value) => (value ? 'runs' : 'skipped');
    const list = result.packages.map((name) => `\`${name}\``).join(', ') || 'none';
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        '### What this run checks',
        '',
        result.reason,
        '',
        '| Job | |',
        '| --- | --- |',
        `| Desktop | ${yesNo(result.desktop)} |`,
        `| Website | ${yesNo(result.website)} |`,
        `| Packages | ${list} |`,
        '',
      ].join('\n'),
    );
  }
}

if (import.meta.main) main();
