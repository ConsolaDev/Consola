import { describe, expect, it } from 'vitest';
import type { SandboxLink } from '../domain/sandboxLinks';
import { createSandboxLinksService } from './sandboxLinks';

const ACME = { id: 'ws-acme' };
const PAGE = 'http://localhost:5175';

const link: SandboxLink = {
  port: 5173,
  url: 'http://cs-1-5173.links.localhost:3200',
  scope: 'person',
  endsBy: 1_795_028_800,
  state: 'open',
  canShare: true,
};

type Answer = { status: number; body?: unknown; html?: string };
type Seen = { method: string; url: string; workspace: string | null; body: string };

const answerWith = ({ status, body, html }: Answer) =>
  html !== undefined
    ? new Response(html, { status, headers: { 'content-type': 'text/html' } })
    : new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
      });

/** The service against a stand-in for the API, which answers each route by `METHOD path`. */
function harness(routes: Record<string, Answer> = {}) {
  const seen: Seen[] = [];
  const service = createSandboxLinksService({
    baseUrl: 'http://web.test',
    fetch: async (request) => {
      const entry = {
        method: request.method,
        url: request.url,
        workspace: request.headers.get('x-consola-workspace'),
        body: await request.clone().text(),
      };
      seen.push(entry);
      const answer = routes[`${entry.method} ${new URL(entry.url).pathname}`];
      // A path the stand-in does not know is a proxy's 404, with no code of the API's.
      return answer ? answerWith(answer) : answerWith({ status: 404, html: '<h1>Not Found</h1>' });
    },
  });
  return { service, seen };
}

const LIST = 'GET /api/cloud-sessions/cs-1/links';
const SCOPE = 'PUT /api/cloud-sessions/cs-1/links/5173/scope';
const ADDRESS = 'POST /api/cloud-sessions/cs-1/links/5173/address';

/** The answers the page's workspace calls read as the caller's refusals, each with its kind. */
const REFUSALS = [
  [{ status: 401, body: { error: 'signed_out' } }, 'signed-out'],
  [{ status: 409, body: { error: 'workspace_switched' } }, 'switched'],
  [{ status: 500, body: { error: 'boom' } }, 'unavailable'],
  [{ status: 404, html: '<h1>Not Found</h1>' }, 'unavailable'],
] as const;

describe('loadLinks', () => {
  it("reads a session's links, in the page's workspace", async () => {
    const { service, seen } = harness({ [LIST]: { status: 200, body: { links: [link] } } });
    expect(await service.loadLinks(ACME, 'cs-1')).toEqual({ kind: 'listed', links: [link] });
    expect(seen.map((each) => [each.method, each.workspace])).toEqual([['GET', ACME.id]]);
  });

  it.each([
    ['a port past 65535', { ...link, port: 70_000 }],
    ['an address that is no web address', { ...link, url: 'javascript:alert(1)' }],
    ['a scope it does not know', { ...link, scope: 'everyone' }],
    ['a state it does not know', { ...link, state: 'paused' }],
    ['no end', { ...link, endsBy: 0 }],
    ['canShare as text', { ...link, canShare: 'yes' }],
  ])('reads no list with a link with %s', async (_name, odd) => {
    const { service } = harness({ [LIST]: { status: 200, body: { links: [link, odd] } } });
    expect(await service.loadLinks(ACME, 'cs-1')).toEqual({ kind: 'unavailable' });
  });

  it("says the API's refusals by their kind", async () => {
    for (const [answer, kind] of [
      [{ status: 404, body: { error: 'not_found' } }, 'not-found'],
      [{ status: 503, body: { error: 'no_link_origin' } }, 'no-link-origin'],
      ...REFUSALS,
    ] as const) {
      const { service } = harness({ [LIST]: answer });
      expect((await service.loadLinks(ACME, 'cs-1')).kind).toBe(kind);
    }
  });
});

describe('setScope', () => {
  it('sends the person’s choice and answers the link as it is now', async () => {
    const shared = { ...link, scope: 'workspace' as const };
    const { service, seen } = harness({ [SCOPE]: { status: 200, body: shared } });
    expect(await service.setScope(ACME, 'cs-1', 5173, 'workspace')).toEqual({
      kind: 'changed',
      link: shared,
    });
    expect(seen.map((each) => [each.method, each.workspace, JSON.parse(each.body)])).toEqual([
      ['PUT', ACME.id, { scope: 'workspace' }],
    ]);
  });

  it('reads no change from an answer about another port', async () => {
    const { service } = harness({ [SCOPE]: { status: 200, body: { ...link, port: 3000 } } });
    expect((await service.setScope(ACME, 'cs-1', 5173, 'workspace')).kind).toBe('unavailable');
  });

  it("says the API's refusals by their kind", async () => {
    for (const [answer, kind] of [
      [{ status: 409, body: { error: 'link_ended' } }, 'ended'],
      [{ status: 404, body: { error: 'not_found' } }, 'not-found'],
      [{ status: 503, body: { error: 'no_link_origin' } }, 'no-link-origin'],
      ...REFUSALS,
    ] as const) {
      const { service } = harness({ [SCOPE]: answer });
      expect((await service.setScope(ACME, 'cs-1', 5173, 'person')).kind).toBe(kind);
    }
  });
});

describe('linkAddress', () => {
  const url = 'http://cs-1-5173.links.localhost:3200/?consola_link_grant=a.b.c';

  it("asks anew for the link's address, in the page's workspace, and answers it", async () => {
    const { service, seen } = harness({ [ADDRESS]: { status: 200, body: { url, expiresAt: 60 } } });
    expect(await service.linkAddress(ACME, 'cs-1', 5173, PAGE)).toEqual({ kind: 'address', url });
    expect(await service.linkAddress(ACME, 'cs-1', 5173, PAGE)).toEqual({ kind: 'address', url });
    expect(seen.map((each) => [each.method, each.workspace])).toEqual([
      ['POST', ACME.id],
      ['POST', ACME.id],
    ]);
  });

  it.each([
    ['a javascript: address', 'javascript:alert(document.cookie)'],
    ['a data: address', 'data:text/html,<script>alert(1)</script>'],
    ["an address on the page's own host", 'http://localhost:5175/#/sessions'],
    ["the page's host on another port", 'http://localhost:3200/?consola_link_grant=a'],
    ['an address with credentials', 'http://ada:secret@cs-1-5173.links.localhost:3200/'],
    ['a relative address', '/links/cs-1/5173'],
    ['no address', 7420],
  ])('never goes to %s', async (_name, odd) => {
    const { service } = harness({ [ADDRESS]: { status: 200, body: { url: odd, expiresAt: 60 } } });
    expect(await service.linkAddress(ACME, 'cs-1', 5173, PAGE)).toEqual({ kind: 'unavailable' });
  });

  it("says the API's refusals by their kind, and a service that does not answer", async () => {
    for (const [answer, kind] of [
      [{ status: 404, body: { error: 'not_found' } }, 'not-found'],
      [{ status: 503, body: { error: 'no_link_origin' } }, 'no-link-origin'],
      ...REFUSALS,
    ] as const) {
      const { service } = harness({ [ADDRESS]: answer });
      expect((await service.linkAddress(ACME, 'cs-1', 5173, PAGE)).kind).toBe(kind);
    }
    const away = createSandboxLinksService({
      baseUrl: 'http://web.test',
      fetch: async () => {
        throw new TypeError('Failed to fetch');
      },
    });
    expect(await away.linkAddress(ACME, 'cs-1', 5173, PAGE)).toEqual({ kind: 'unavailable' });
  });
});
