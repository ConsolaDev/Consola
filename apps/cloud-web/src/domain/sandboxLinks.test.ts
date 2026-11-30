import { describe, expect, it } from 'vitest';
import {
  hashOfLink,
  LINK_NOT_OPEN_WORDS,
  LINKS_NOT_SET_UP_WORDS,
  LINKS_POLL_MS,
  linkAddressOf,
  linkPageView,
  linkRouteOfHash,
  nextLinksRead,
  scopeRefusalWords,
} from './sandboxLinks';
import type { ScopeAnswer } from './sandboxLinks';

const SESSION = '0f6c2b1e-8d4a-4c11-9b3e-2a7d5e6f8a90';
const PAGE = 'https://app.consola.test';

describe("a link's page address", () => {
  it('names the session and the port, and reads back what it wrote', () => {
    const hash = hashOfLink({ sessionId: SESSION, port: 5173 });
    expect(hash).toBe(`#/links/${SESSION}/5173`);
    expect(linkRouteOfHash(hash)).toEqual({ sessionId: SESSION, port: 5173 });
    expect(linkRouteOfHash(`${hash}/`)).toEqual({ sessionId: SESSION, port: 5173 });
    // An id's own slashes are escaped, so one segment is always one id.
    const odd = hashOfLink({ sessionId: 'a/b', port: 80 });
    expect(linkRouteOfHash(odd)).toEqual({ sessionId: 'a/b', port: 80 });
  });

  it.each([
    ['another page', '#/sessions/cs-1'],
    ['no port', `#/links/${SESSION}`],
    ['port 0', `#/links/${SESSION}/0`],
    ['a leading zero', `#/links/${SESSION}/080`],
    ['a port past 65535', `#/links/${SESSION}/65536`],
    ['a path after the port', `#/links/${SESSION}/80/x`],
    ['a malformed escape', '#/links/%E0%A4%A/80'],
    ['nothing', ''],
  ])('names no link for %s', (_name, hash) => {
    expect(linkRouteOfHash(hash)).toBeNull();
  });
});

describe('linkAddressOf', () => {
  it("takes the gateway's address, on a host that is not the page's", () => {
    const url = 'https://cs-1-5173.links.consola.test/?consola_link_grant=a.b.c';
    expect(linkAddressOf(url, PAGE)).toBe(url);
    expect(linkAddressOf('http://cs-1-5173.links.localhost:3200/', 'http://localhost:5175')).toBe(
      'http://cs-1-5173.links.localhost:3200/',
    );
  });

  it.each([
    ['javascript:', 'javascript:alert(1)'],
    ['data:', 'data:text/html,x'],
    ["the page's own host", 'https://app.consola.test/#/x'],
    ["the page's host on another port", 'https://app.consola.test:8443/'],
    ['credentials', 'https://ada:secret@cs-1-5173.links.consola.test/'],
    ['a relative address', '/x'],
    ['no text', null],
  ])('refuses %s', (_name, url) => {
    expect(linkAddressOf(url, PAGE)).toBeNull();
  });
});

describe('nextLinksRead', () => {
  it('reads every few seconds while the session runs, once more as it ends, then no more', () => {
    expect(nextLinksRead({ ended: false, readSinceEnd: false })).toBe(LINKS_POLL_MS);
    expect(nextLinksRead({ ended: false, readSinceEnd: true })).toBe(LINKS_POLL_MS);
    expect(nextLinksRead({ ended: true, readSinceEnd: false })).toBe(0);
    expect(nextLinksRead({ ended: true, readSinceEnd: true })).toBeNull();
  });
});

describe('scopeRefusalWords', () => {
  it('says every refusal in words, never a code', () => {
    const refusals: Array<Exclude<ScopeAnswer, { kind: 'changed' }>> = [
      { kind: 'ended' },
      { kind: 'not-found' },
      { kind: 'no-link-origin' },
      { kind: 'switched' },
      { kind: 'signed-out' },
      { kind: 'unavailable' },
    ];
    const words = refusals.map(scopeRefusalWords);
    expect(new Set(words).size).toBe(refusals.length);
    for (const each of words) expect(each).not.toMatch(/_|not-found|no-link-origin/);
  });
});

describe('linkPageView', () => {
  const signedIn = { signedIn: 'signed-in' as const, workspaceId: 'ws-acme' };

  it('shows nothing of the link before the API answers', () => {
    expect(linkPageView({ signedIn: 'loading', workspaceId: null, answer: null })).toEqual({
      kind: 'loading',
    });
    expect(linkPageView({ ...signedIn, answer: null })).toEqual({ kind: 'loading' });
  });

  it('goes to the address the API gave, and only that', () => {
    expect(
      linkPageView({ ...signedIn, answer: { kind: 'address', url: 'https://x.test/' } }),
    ).toEqual({
      kind: 'opening',
      url: 'https://x.test/',
    });
  });

  it('signs in, signed out, before or after asking', () => {
    expect(linkPageView({ signedIn: 'signed-out', workspaceId: null, answer: null }).kind).toBe(
      'signed-out',
    );
    expect(linkPageView({ ...signedIn, answer: { kind: 'signed-out' } }).kind).toBe('signed-out');
  });

  it('says why it cannot open the link', () => {
    expect(linkPageView({ signedIn: 'signed-in', workspaceId: null, answer: null }).kind).toBe(
      'no-workspace',
    );
    expect(linkPageView({ ...signedIn, answer: { kind: 'not-found' } })).toEqual({
      kind: 'words',
      words: LINK_NOT_OPEN_WORDS,
      retry: false,
    });
    expect(linkPageView({ ...signedIn, answer: { kind: 'no-link-origin' } })).toEqual({
      kind: 'words',
      words: LINKS_NOT_SET_UP_WORDS,
      retry: false,
    });
    expect(linkPageView({ ...signedIn, answer: { kind: 'switched' } })).toMatchObject({
      kind: 'words',
      words: expect.stringMatching(/another tab/),
      retry: false,
    });
    expect(linkPageView({ ...signedIn, answer: { kind: 'unavailable' } })).toMatchObject({
      kind: 'words',
      retry: true,
    });
    expect(
      linkPageView({ signedIn: 'unavailable', workspaceId: null, answer: null }),
    ).toMatchObject({ kind: 'words', retry: true });
  });
});
