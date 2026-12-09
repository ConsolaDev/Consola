// Deploys the edge: `pnpm --filter @consola/edge run deploy`, after the build
// (`turbo run build --filter=@consola/edge...`), which writes the web app's page the Worker serves.
//
// Everything production's comes from the environment, and nothing else: Cloudflare's account and
// token (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, which wrangler reads itself), every setting
// of the Worker by its own name (src/settings.ts), its key (EDGE_PRIVATE_KEY) and its routes
// (EDGE_ROUTES, a JSON array of `{ "pattern", "zone_id" }`). A setting missing or malformed stops
// the deploy before anything is uploaded, named and never shown.
//
// One version carries it all: wrangler.jsonc with the variables and routes, written to a
// configuration of its own, and the key in a secrets file beside it (`--secrets-file`), both in a
// private temporary folder that is removed however the deploy ends. The key is never on a command
// line, in wrangler's environment or in a log.
//
// `--dry-run` checks and bundles it all and uploads nothing, with no Cloudflare credential.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { importSigningKey } from '../src/googleToken.ts';
import { readSettings, SETTING_NAMES } from '../src/settings.ts';

const APP = resolve(import.meta.dirname, '..');

/** The Worker's key, uploaded as a secret. Every other setting is a plain variable. */
export const SECRET = 'EDGE_PRIVATE_KEY';
export const VARIABLES = SETTING_NAMES.filter((name) => name !== SECRET);
export const CLOUDFLARE = ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'];
export const ROUTES = 'EDGE_ROUTES';

/** The routes as wrangler takes them, or null: a non-empty array of `{ pattern, zone_id }`. */
export function routesOf(text) {
  let routes;
  try {
    routes = JSON.parse(text);
  } catch {
    return null;
  }
  const isRoute = (route) =>
    typeof route === 'object' &&
    route !== null &&
    !Array.isArray(route) &&
    Object.keys(route).sort().join() === 'pattern,zone_id' &&
    typeof route.pattern === 'string' &&
    /^[a-z0-9*][a-z0-9.*-]*\/\S*$/.test(route.pattern) &&
    typeof route.zone_id === 'string' &&
    /^[0-9a-f]{32}$/.test(route.zone_id);
  return Array.isArray(routes) && routes.length > 0 && routes.every(isRoute) ? routes : null;
}

/**
 * What the deploy uploads, or every reason it must not: the configuration and the secrets file's
 * contents. Reads `env` and the Worker's own files, and writes nothing.
 */
export async function planDeploy(env, { dryRun = false } = {}) {
  const problems = [];
  const given = (name) => typeof env[name] === 'string' && env[name].trim() !== '';
  for (const name of dryRun ? [] : CLOUDFLARE) {
    if (!given(name)) problems.push(`${name} is not set.`);
  }
  // The Worker's own rules (src/settings.ts), so nothing it would refuse is deployed.
  const read = readSettings(Object.fromEntries(SETTING_NAMES.map((name) => [name, env[name]])));
  if (!read.ok) {
    for (const { setting, problem } of read.problems) {
      problems.push(problem === 'missing' ? `${setting} is not set.` : `${setting} ${problem}.`);
    }
  } else {
    try {
      await importSigningKey(read.settings.privateKeyPem);
    } catch {
      problems.push(`${SECRET} must be an EC P-256 private key.`);
    }
  }
  const routes = given(ROUTES) ? routesOf(env[ROUTES]) : null;
  if (!given(ROUTES)) problems.push(`${ROUTES} is not set.`);
  else if (routes === null) {
    problems.push(
      `${ROUTES} must be a JSON array of routes, each {"pattern": "host/path", "zone_id": "<32 hex>"}.`,
    );
  }
  if (problems.length > 0 || routes === null) return { problems };

  const file = join(APP, 'wrangler.jsonc');
  const parsed = ts.parseConfigFileTextToJson(file, readFileSync(file, 'utf8'));
  if (parsed.error !== undefined) return { problems: ['wrangler.jsonc does not parse.'] };
  const { $schema: _schema, ...base } = parsed.config;
  const config = {
    ...base,
    // The configuration is written elsewhere, so what it names in this folder is named whole.
    main: resolve(APP, base.main),
    assets: { ...base.assets, directory: resolve(APP, base.assets.directory) },
    vars: Object.fromEntries(VARIABLES.map((name) => [name, env[name].trim()])),
    routes,
  };
  return { problems: [], config, secrets: { [SECRET]: env[SECRET].trim() } };
}

/** wrangler's own entry (its package's `bin`), run with this Node, with no shell between. */
const WRANGLER = (() => {
  const manifest = createRequire(import.meta.url).resolve('wrangler/package.json');
  const { bin } = JSON.parse(readFileSync(manifest, 'utf8'));
  return join(dirname(manifest), bin.wrangler);
})();

/**
 * Deploys, or with `dryRun` checks and bundles. Resolves to wrangler's exit status, and with
 * `stdio: 'pipe'` to what it printed.
 */
export async function deploy(env, { dryRun = false, stdio = 'inherit' } = {}) {
  const plan = await planDeploy(env, { dryRun });
  if (plan.problems.length > 0) {
    process.stderr.write(
      `The edge was not deployed:\n${plan.problems.map((problem) => `  - ${problem}\n`).join('')}`,
    );
    return { status: 1, output: '' };
  }
  // mkdtemp makes the folder for this user alone (0700); the secrets file is the user's alone too.
  const folder = mkdtempSync(join(tmpdir(), 'consola-edge-'));
  try {
    const configPath = join(folder, 'wrangler.json');
    const secretsPath = join(folder, 'secrets.json');
    writeFileSync(configPath, `${JSON.stringify(plan.config, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(secretsPath, JSON.stringify(plan.secrets), { mode: 0o600 });
    // wrangler lets its environment override a secrets file's values, so the key stays out of
    // its environment.
    const { [SECRET]: _key, ...childEnv } = env;
    const result = spawnSync(
      process.execPath,
      [
        WRANGLER,
        'deploy',
        '--config',
        configPath,
        '--secrets-file',
        secretsPath,
        ...(dryRun ? ['--dry-run'] : []),
      ],
      {
        cwd: APP,
        env: { ...childEnv, WRANGLER_SEND_METRICS: 'false' },
        stdio,
        encoding: 'utf8',
      },
    );
    if (result.error !== undefined) {
      process.stderr.write(
        `The edge was not deployed: wrangler did not start (${result.error.code}).\n`,
      );
      return { status: 1, output: '' };
    }
    return {
      status: result.status ?? 1,
      output: stdio === 'pipe' ? `${result.stdout}${result.stderr}` : '',
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { status } = await deploy(process.env, { dryRun: process.argv.includes('--dry-run') });
  process.exitCode = status;
}
