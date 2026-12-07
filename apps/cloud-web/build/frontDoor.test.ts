/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FRAME_REFUSAL_HEADERS } from '../src/domain/contentSecurity';

/** The Caddyfile the app's container serves the page with (`Dockerfile`, beside it). */
const CADDYFILE = readFileSync(join(import.meta.dirname, '..', 'Caddyfile'), 'utf8');

/** Its global options, `{ … }` before the site, and the site itself, `:{$PORT:8080} { … }`. */
const [GLOBAL, SITE] = CADDYFILE.split(/\n(?=:\{\$PORT)/);

/** The API's contract (`apps/cloud-api/openapi.json`), read as a file as `api:generate` does. */
const CONTRACT = JSON.parse(
  readFileSync(join(import.meta.dirname, '..', '..', 'cloud-api', 'openapi.json'), 'utf8'),
) as {
  paths: Record<string, Record<string, { parameters?: Array<{ in: string; name: string }> }>>;
};

/** The headers the page's `header { … }` block sets, each `Name "value"` on a line of its own. */
function pageHeaders(): Record<string, string> {
  const block = /\n\t\theader \{\n([\s\S]*?)\n\t\t\}/.exec(CADDYFILE)?.[1] ?? '';
  return Object.fromEntries(
    block
      .split('\n')
      .map((line) => /^\t\t\t(\S+) "(.*)"$/.exec(line))
      .filter((match) => match !== null)
      .map((match) => [match[1], match[2]]),
  );
}

/**
 * The error log's address, as Caddy's `regexp` filter writes it: Go's pattern and replacement,
 * read in JavaScript (`(?i)` as the `i` flag, `${1}` as `$1`).
 */
function loggedAddress(uri: string): string {
  const filter = /request>uri regexp "(.+)" "(.+)"/.exec(GLOBAL ?? '');
  if (!filter) throw new Error('The Caddyfile has no filter for the logged address');
  const [, goPattern = '', goReplacement = ''] = filter;
  const pattern = new RegExp(
    goPattern.replace(/^\(\?i\)/, ''),
    goPattern.startsWith('(?i)') ? 'gi' : 'g',
  );
  return uri.replace(pattern, goReplacement.replaceAll(/\$\{(\d+)\}/g, '$$$1'));
}

/** Every route of the API that takes a token in its path, with a token put in its place. */
function tokenRoutes(): string[] {
  return Object.entries(CONTRACT.paths)
    .filter(([, operations]) =>
      Object.values(operations).some((operation) =>
        (operation.parameters ?? []).some((p) => p.in === 'path' && p.name === 'token'),
      ),
    )
    .map(([path]) => path.replaceAll(/\{(\w+)\}/g, (_, name: string) => `SECRET-${name}`));
}

describe('the page as its container serves it', () => {
  it('refuses to be framed, as Vite serves it', () => {
    const headers = pageHeaders();
    for (const [name, value] of Object.entries(FRAME_REFUSAL_HEADERS)) {
      expect(headers[name], name).toBe(value);
    }
  });

  it('hands /api, and only /api, to the API on the same origin', () => {
    expect(SITE).toContain('@api path /api /api/*');
    expect(CADDYFILE.match(/reverse_proxy/g)).toHaveLength(1);
    expect(SITE).toMatch(/handle @api \{\n\t\treverse_proxy /);
  });

  it("hands the API the client's address alone, taken from a proxy in front only if it is trusted", () => {
    // Behind Cloudflare's tunnel, say, the caller is the tunnel: the client's address is then the
    // one a trusted proxy names, and the API's peer is always this front door.
    expect(GLOBAL).toMatch(/\n\t\ttrusted_proxies static \{\$TRUSTED_PROXIES:127\.0\.0\.1\/32\}\n/);
    expect(GLOBAL).toMatch(/\n\t\ttrusted_proxies_strict\n/);
    expect(GLOBAL).toMatch(/\n\t\tclient_ip_headers \{\$CLIENT_IP_HEADERS:X-Forwarded-For\}\n/);
    expect(SITE).toMatch(
      /reverse_proxy \{\$API_UPSTREAM:[^}]+\} \{\n(?:\t\t\t#.*\n)*\t\t\theader_up X-Forwarded-For \{client_ip\}\n\t\t\}/,
    );
  });

  it('keeps no access log and falls back to no page, since its routes are in the hash', () => {
    expect(SITE).toBeDefined();
    expect(SITE).not.toMatch(/^\s*log\b/m);
    expect(CADDYFILE).not.toMatch(/try_files/);
  });

  it('keeps every token out of its error log, and every query', () => {
    const routes = tokenRoutes();
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      for (const uri of [route, `${route}/accept`, `${route}?next=1`]) {
        const logged = loggedAddress(uri);
        expect(logged, uri).not.toContain('SECRET-token');
        expect(logged, uri).toContain('REDACTED');
      }
    }
    expect(loggedAddress('/api/auth/callback/google?code=SECRET&state=SECRET')).toBe(
      '/api/auth/callback/google?REDACTED',
    );
    expect(loggedAddress('/API/Invitations/SECRET-token')).not.toContain('SECRET');
    // An address with no token keeps its path whole, so the log still says what failed.
    expect(loggedAddress('/api/me/workspace/invitations/abc')).toBe(
      '/api/me/workspace/invitations/abc',
    );
    expect(loggedAddress('/api/health')).toBe('/api/health');
  });

  it("keeps an asset for good only once it is there, so a missing one's 404 is asked about again", () => {
    expect(SITE).toMatch(/@hashed \{\n\t\t\tpath \/assets\/\*\n\t\t\tfile\n\t\t\}/);
    expect(SITE).toMatch(/header @hashed Cache-Control "public, max-age=31536000, immutable"/);
    expect(SITE).toMatch(/@named not \{\n\t\t\tpath \/assets\/\*\n\t\t\tfile\n\t\t\}/);
    expect(SITE).toMatch(/header @named Cache-Control "no-cache"/);
  });
});
