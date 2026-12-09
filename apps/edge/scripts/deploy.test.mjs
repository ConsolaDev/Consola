import { readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeKeyPair, settingsOf } from '../src/testing/fakes.ts';
import { deploy, planDeploy, routesOf, SECRET, VARIABLES } from './deploy.mjs';

const ROUTES = [
  { pattern: 'app.consola.dev/*', zone_id: '0123456789abcdef0123456789abcdef' },
  { pattern: 'relay.consola.dev/*', zone_id: '0123456789abcdef0123456789abcdef' },
  { pattern: '*.consola.dev/*', zone_id: '0123456789abcdef0123456789abcdef' },
  { pattern: '*.onconsola.dev/*', zone_id: 'fedcba9876543210fedcba9876543210' },
];

async function deployEnv(changes = {}) {
  const keys = await makeKeyPair();
  return {
    keys,
    env: {
      CLOUDFLARE_API_TOKEN: 'cf-token',
      CLOUDFLARE_ACCOUNT_ID: '00000000000000000000000000000000',
      ...settingsOf(keys.pem),
      EDGE_ROUTES: JSON.stringify(ROUTES),
      ...changes,
    },
  };
}

/** The key's base64, which must never be shown: the PEM's lines but the first and last. */
const keyBody = (pem) => pem.trim().split('\n').slice(1, -1).join('');

const leftovers = () => readdirSync(tmpdir()).filter((name) => name.startsWith('consola-edge-'));

describe('what the deploy uploads', () => {
  it('is wrangler.jsonc with every setting as a variable, the routes, and the key as a secret', async () => {
    const { env, keys } = await deployEnv();
    const plan = await planDeploy(env);
    expect(plan.problems).toEqual([]);
    expect(Object.keys(plan.config.vars)).toEqual(VARIABLES);
    expect(plan.config.vars.PUBLIC_URL).toBe('https://app.consola.dev');
    expect(plan.config.vars).not.toHaveProperty(SECRET);
    expect(plan.secrets).toEqual({ [SECRET]: keys.pem.trim() });
    expect(plan.config.routes).toEqual(ROUTES);
    expect(plan.config).toMatchObject({
      name: 'consola-edge',
      workers_dev: false,
      preview_urls: false,
      assets: { binding: 'ASSETS', run_worker_first: true, not_found_handling: 'none' },
      observability: { logs: { invocation_logs: false } },
      secrets: { required: [SECRET] },
    });
    // Written to a folder of its own, it names the Worker's files whole.
    expect(plan.config.main).toBe(join(import.meta.dirname, '..', 'src', 'index.ts'));
    expect(plan.config.assets.directory).toBe(
      join(import.meta.dirname, '..', '..', 'cloud-web', 'dist'),
    );
    expect(plan.config).not.toHaveProperty('$schema');
    expect(JSON.stringify(plan.config)).not.toContain(keyBody(keys.pem));
  });

  it('refuses a missing setting, credential or route list, by name', async () => {
    const { env } = await deployEnv({
      CLOUDFLARE_API_TOKEN: undefined,
      API_ORIGIN: ' ',
      EDGE_PRIVATE_KEY: undefined,
      EDGE_ROUTES: undefined,
    });
    expect((await planDeploy(env)).problems).toEqual([
      'CLOUDFLARE_API_TOKEN is not set.',
      'API_ORIGIN is not set.',
      'EDGE_PRIVATE_KEY is not set.',
      'EDGE_ROUTES is not set.',
    ]);
  });

  it('refuses what the Worker would refuse, and never says the value', async () => {
    const other = await makeKeyPair('P-384');
    const { env } = await deployEnv({ GATEWAY_ORIGIN: 'http://consola-gateway.internal' });
    const problems = (await planDeploy(env)).problems;
    expect(problems).toEqual(['GATEWAY_ORIGIN must be an https origin, with no path.']);
    const withOtherKey = await deployEnv({ EDGE_PRIVATE_KEY: other.pem });
    const keyProblems = (await planDeploy(withOtherKey.env)).problems;
    expect(keyProblems).toEqual(['EDGE_PRIVATE_KEY must be an EC P-256 private key.']);
    expect(keyProblems.join()).not.toContain(keyBody(other.pem));
  });

  it('needs no Cloudflare credential for a dry run', async () => {
    const { env } = await deployEnv({ CLOUDFLARE_API_TOKEN: undefined, CLOUDFLARE_ACCOUNT_ID: '' });
    expect((await planDeploy(env, { dryRun: true })).problems).toEqual([]);
    expect((await planDeploy(env)).problems).toHaveLength(2);
  });

  it.each([
    ['not JSON', '{'],
    ['an empty list', '[]'],
    ['an object', JSON.stringify(ROUTES[0])],
    ['a bare pattern', '["app.consola.dev/*"]'],
    ['no zone id', '[{"pattern":"app.consola.dev/*"}]'],
    ['a zone name', '[{"pattern":"app.consola.dev/*","zone_name":"consola.dev"}]'],
    ['a short zone id', '[{"pattern":"app.consola.dev/*","zone_id":"abc"}]'],
    [
      'a pattern with a scheme',
      '[{"pattern":"https://app.consola.dev/*","zone_id":"0123456789abcdef0123456789abcdef"}]',
    ],
    [
      'another key',
      '[{"pattern":"app.consola.dev/*","zone_id":"0123456789abcdef0123456789abcdef","custom_domain":true}]',
    ],
  ])('refuses EDGE_ROUTES as %s', (_, text) => {
    expect(routesOf(text)).toBeNull();
  });
});

describe('a dry run with the pinned wrangler', () => {
  it('bundles the Worker with the variables and the key, shows no key, and leaves no file', async () => {
    const { env, keys } = await deployEnv({ CLOUDFLARE_API_TOKEN: undefined });
    const before = leftovers();
    const { status, output } = await deploy(
      { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
      { dryRun: true, stdio: 'pipe' },
    );
    expect(output).toContain('--dry-run: exiting now.');
    expect(status, output).toBe(0);
    expect(output).toContain('env.ASSETS');
    expect(output).toContain('env.PUBLIC_URL ("https://app.consola.dev")');
    expect(output).toContain('env.EDGE_PRIVATE_KEY ("(hidden)")');
    expect(output).not.toContain(keyBody(keys.pem));
    expect(leftovers()).toEqual(before);
  });
});
