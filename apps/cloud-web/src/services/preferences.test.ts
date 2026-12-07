import { describe, expect, it } from 'vitest';
import { createApi } from './api';
import { loadPreferences, saveTheme } from './preferences';

const ORIGIN = 'http://cloud.test';

/** The API answering every call with one status and body, keeping what it was asked. */
function reply(status: number, body: unknown) {
  const calls: Array<{ method: string; url: string; workspace: string | null; body: string }> = [];
  const client = createApi({
    baseUrl: ORIGIN,
    fetch: async (request) => {
      calls.push({
        method: request.method,
        url: request.url,
        workspace: request.headers.get('x-consola-workspace'),
        body: await request.text(),
      });
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
    },
  });
  return Object.assign(client, { calls });
}

const rejects = createApi({
  baseUrl: ORIGIN,
  fetch: async () => {
    throw new TypeError('Failed to fetch');
  },
});

describe('loadPreferences', () => {
  it('reads the person’s theme, naming no workspace', async () => {
    const api = reply(200, { theme: 'dark' });
    expect(await loadPreferences(api)).toEqual({ kind: 'loaded', theme: 'dark' });
    expect(api.calls).toEqual([
      { method: 'GET', url: `${ORIGIN}/api/me/preferences`, workspace: null, body: '' },
    ]);
  });

  it('is signed out on 401 alone, and unavailable for anything it does not expect', async () => {
    expect(await loadPreferences(reply(401, { error: 'signed_out' }))).toEqual({
      kind: 'signed-out',
    });
    for (const answer of [
      reply(200, { theme: 'sepia' }),
      reply(200, {}),
      reply(502, '<html>Bad gateway</html>'),
      rejects,
    ]) {
      expect(await loadPreferences(answer)).toEqual({ kind: 'unavailable' });
    }
  });
});

describe('saveTheme', () => {
  it('puts the theme as JSON, and answers what the account now holds', async () => {
    const api = reply(200, { theme: 'light' });
    expect(await saveTheme('light', api)).toEqual({ kind: 'saved', theme: 'light' });
    expect(api.calls).toEqual([
      {
        method: 'PUT',
        url: `${ORIGIN}/api/me/preferences/theme`,
        workspace: null,
        body: JSON.stringify({ theme: 'light' }),
      },
    ]);
  });

  it('is signed out on 401 alone, and unavailable for anything else', async () => {
    expect(await saveTheme('dark', reply(401, { error: 'signed_out' }))).toEqual({
      kind: 'signed-out',
    });
    for (const answer of [
      reply(400, { error: 'theme_unknown' }),
      reply(403, { error: 'bad_origin' }),
      reply(200, { theme: 'auto' }),
      rejects,
    ]) {
      expect(await saveTheme('dark', answer)).toEqual({ kind: 'unavailable' });
    }
  });
});
