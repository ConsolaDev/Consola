/**
 * The edge serves the web app's page by the rules its container's Caddy does
 * (`apps/cloud-web/Caddyfile`, held to them by cloud-web's `build/frontDoor.test.ts`): the same
 * headers on every page and asset, and an asset kept for good only once it is there.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FRAME_REFUSAL_HEADERS } from '../../cloud-web/src/domain/contentSecurity.ts';
import { ASKED_AGAIN, createEdge, KEPT_FOR_GOOD } from './edge.ts';
import {
  clock,
  fakeAssets,
  fakeContext,
  fakeGoogle,
  fakeOrigins,
  incoming,
  makeKeyPair,
  memoryLog,
  settingsOf,
  worldFetch,
} from './testing/fakes.ts';

const CADDYFILE = readFileSync(
  join(import.meta.dirname, '..', '..', 'cloud-web', 'Caddyfile'),
  'utf8',
);

/** The headers the Caddyfile's page block sets, each `Name "value"` on a line of its own. */
function caddyPageHeaders(): Record<string, string> {
  const block = /\n\t\theader \{\n([\s\S]*?)\n\t\t\}/.exec(CADDYFILE)?.[1] ?? '';
  return Object.fromEntries(
    block
      .split('\n')
      .map((line) => /^\t\t\t(\S+) "(.*)"$/.exec(line))
      .filter((match) => match !== null)
      .map((match) => [match[1], match[2]]),
  );
}

/** The Cache-Control the Caddyfile gives a matcher (`header @hashed Cache-Control "…"`). */
const caddyCacheControl = (matcher: string) =>
  new RegExp(`header @${matcher} Cache-Control "([^"]+)"`).exec(CADDYFILE)?.[1];

async function page() {
  const keys = await makeKeyPair();
  const time = clock();
  const assets = fakeAssets({
    '/index.html': '<!doctype html><title>Consola Cloud</title>',
    '/assets/index-C0ffee12.js': 'export {}',
    '/favicon.svg': '<svg/>',
  });
  const origins = fakeOrigins();
  const edge = createEdge({
    fetch: worldFetch(fakeGoogle(time.now).answer, origins.answer),
    now: time.now,
    log: memoryLog(),
  });
  const env = { ...settingsOf(keys.pem), ASSETS: assets };
  const get = (path: string, headers: Record<string, string> = {}) =>
    edge.fetch(incoming(`https://app.consola.dev${path}`, { headers }), env, fakeContext());
  return { get, origins };
}

describe('the page as the edge serves it', () => {
  it("sends the Caddyfile's page headers, cloud-web's refusal to be framed among them", async () => {
    const caddy = caddyPageHeaders();
    expect(Object.keys(caddy).length).toBeGreaterThan(0);
    for (const [name, value] of Object.entries(FRAME_REFUSAL_HEADERS)) {
      expect(caddy[name], name).toBe(value);
    }
    const { get } = await page();
    for (const path of [
      '/',
      '/index.html',
      '/assets/index-C0ffee12.js',
      '/assets/gone.js',
      '/nope',
    ]) {
      const response = await get(path);
      for (const [name, value] of Object.entries(caddy)) {
        expect(response.headers.get(name), `${path} ${name}`).toBe(value);
      }
    }
  });

  it('keeps an asset for good only once it is there', async () => {
    expect(caddyCacheControl('hashed')).toBe(KEPT_FOR_GOOD);
    expect(caddyCacheControl('named')).toBe(ASKED_AGAIN);
    const { get } = await page();

    const asset = await get('/assets/index-C0ffee12.js');
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe('export {}');
    expect(asset.headers.get('cache-control')).toBe(KEPT_FOR_GOOD);

    const revalidated = await get('/assets/index-C0ffee12.js', {
      'if-none-match': '"/assets/index-C0ffee12.js"',
    });
    expect(revalidated.status).toBe(304);
    expect(revalidated.headers.get('cache-control')).toBe(KEPT_FOR_GOOD);

    // A missing asset's 404 is asked about again, so a deploy that serves it later is seen.
    const missing = await get('/assets/index-NotYet00.js');
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe(ASKED_AGAIN);

    for (const path of ['/', '/index.html', '/favicon.svg']) {
      expect((await get(path)).headers.get('cache-control'), path).toBe(ASKED_AGAIN);
    }
  });

  it("falls back to no page, since the app's routes are in the hash", async () => {
    const { get } = await page();
    const response = await get('/runs/abc');
    expect(response.status).toBe(404);
    expect(await response.text()).toBe('');
  });

  it('keeps the page and the API apart: only /api reaches a service', async () => {
    const { get, origins } = await page();
    await get('/');
    await get('/assets/index-C0ffee12.js');
    expect(origins.received).toHaveLength(0);
    await get('/api/health');
    expect(origins.received).toHaveLength(1);
  });
});
