/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FRAME_REFUSAL_HEADERS } from '../src/domain/contentSecurity';

/** The Caddyfile the app's container serves the page with (`Dockerfile`, beside it). */
const CADDYFILE = readFileSync(join(import.meta.dirname, '..', 'Caddyfile'), 'utf8');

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

describe('the page as its container serves it', () => {
  it('refuses to be framed, as Vite serves it', () => {
    const headers = pageHeaders();
    for (const [name, value] of Object.entries(FRAME_REFUSAL_HEADERS)) {
      expect(headers[name], name).toBe(value);
    }
  });

  it('hands /api, and only /api, to the API on the same origin', () => {
    expect(CADDYFILE).toContain('@api path /api /api/*');
    expect(CADDYFILE.match(/reverse_proxy/g)).toHaveLength(1);
    expect(CADDYFILE).toMatch(/handle @api \{\n\t\treverse_proxy /);
  });

  it('keeps no access log and falls back to no page, since its routes are in the hash', () => {
    expect(CADDYFILE).not.toMatch(/^\s*log\b/m);
    expect(CADDYFILE).not.toMatch(/try_files/);
  });
});
