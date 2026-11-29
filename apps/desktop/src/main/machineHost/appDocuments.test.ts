import { describe, expect, it, vi } from 'vitest';
import { MCP_APP_DOCUMENT_SCHEME } from '../../shared/machineConversation';
import {
  APP_DOCUMENT_GRANT_MS,
  APP_DOCUMENT_GRANT_PARAM,
  APP_DOCUMENT_GRANTS_MAX,
  AppDocuments,
  appDocumentLabel,
} from './appDocuments';
import type { ConversationWindow } from './ConversationService';
import { APP_DOCUMENT_HEADERS } from './machineHostClient';
import type { MachineAppDocument } from './machineHostClient';

const SESSION = 'kq3v9x0m2b7ztlm4w8y';
const OTHER_SESSION = 'p2c8r5n1d6ftlm4w8z';
const ATTACHMENT = 'kq3v9x0m2b7ztlm4w8y-0f9e8d7c-6b5a-4f3e-8d2c-1b0a9f8e7d6c-html';
const POLICY =
  "sandbox allow-scripts allow-forms; default-src 'none'; connect-src https://catalog-portal.sprocket.example";
const DOCUMENT = '<!doctype html><p>Sprocket scrape</p>';

const windowOf = (id: number): ConversationWindow => ({
  id,
  workspaceId: () => 'ws-sprocket',
  deliver: () => undefined,
});

function setUp() {
  let now = 1000;
  let grants = 0;
  /** Which window has which session open. */
  const open = new Set<string>([`7:${SESSION}`]);
  const documents = new Map<string, MachineAppDocument>([
    [
      `${SESSION}/${ATTACHMENT}`,
      { status: 'document', body: Buffer.from(DOCUMENT), policy: POLICY },
    ],
  ]);
  const read = vi.fn(async (sessionId: string, attachmentId: string) => {
    const found = documents.get(`${sessionId}/${attachmentId}`);
    return found ?? ({ status: 'none', reason: 'No such document.' } as const);
  });
  const service = new AppDocuments({
    isOpenIn: (window, sessionId) => open.has(`${window.id}:${sessionId}`),
    read,
    now: () => now,
    grant: () => (0xab_c0 + grants++).toString(16).padStart(64, '0'),
    log: () => undefined,
  });
  return {
    service,
    open,
    read,
    documents,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

const get = (service: AppDocuments, url: string) => service.serve({ url, method: 'GET' });

describe("an MCP app's saved document, served by main to a window", () => {
  it("is addressed on main's scheme, at the session's own origin, with a grant for that window", async () => {
    const { service } = setUp();
    const address = await service.address(windowOf(7), SESSION, ATTACHMENT);
    expect(address).not.toBeNull();
    const url = new URL(address ?? '');
    expect(url.protocol).toBe(`${MCP_APP_DOCUMENT_SCHEME}:`);
    expect(url.hostname).toBe(appDocumentLabel(SESSION));
    expect(url.pathname).toBe(`/${ATTACHMENT}`);
    expect(url.searchParams.get(APP_DOCUMENT_GRANT_PARAM)).toMatch(/^[0-9a-f]{64}$/);
    expect(appDocumentLabel(SESSION)).toMatch(/^[0-9a-f]{32}$/);
    expect(appDocumentLabel(OTHER_SESSION)).not.toBe(appDocumentLabel(SESSION));
  });

  it("answers the host's document with the host's policy and the fixed headers, nothing else", async () => {
    const { service } = setUp();
    const address = await service.address(windowOf(7), SESSION, ATTACHMENT);
    // The frame adds its colour scheme to the address it is given.
    const response = await get(service, `${address}&t3-color-scheme=dark`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(DOCUMENT);
    expect(Object.fromEntries(response.headers)).toEqual(
      Object.fromEntries(
        new Headers({ ...APP_DOCUMENT_HEADERS, 'Content-Security-Policy': POLICY }),
      ),
    );
    // A reload within the grant's minute is served again.
    expect((await get(service, address ?? '')).status).toBe(200);
  });

  it('gives no address to a window without the session open, or for a document the host has not', async () => {
    const { service, read } = setUp();
    expect(await service.address(windowOf(8), SESSION, ATTACHMENT)).toBeNull();
    expect(await service.address(windowOf(7), OTHER_SESSION, ATTACHMENT)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    expect(await service.address(windowOf(7), SESSION, `${ATTACHMENT}x`)).toBeNull();
    // An id that is no attachment id (a path, say) is never asked of the host.
    for (const named of ['../settings.json', 'a/b', '', 'a.html', 42, null]) {
      expect(await service.address(windowOf(7), SESSION, named)).toBeNull();
    }
    expect(await service.address(windowOf(7), 42, ATTACHMENT)).toBeNull();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('gives none when the host cannot be read, or the window let the session go meanwhile', async () => {
    const { service, read, open } = setUp();
    read.mockRejectedValueOnce(new Error('The machine host is restarting.'));
    expect(await service.address(windowOf(7), SESSION, ATTACHMENT)).toBeNull();
    read.mockImplementationOnce(async () => {
      open.clear();
      return { status: 'document', body: Buffer.from(DOCUMENT), policy: POLICY };
    });
    expect(await service.address(windowOf(7), SESSION, ATTACHMENT)).toBeNull();
  });

  it('refuses another path, origin, session or grant, and anything but a read', async () => {
    const { service, documents } = setUp();
    documents.set(`${SESSION}/other-html`, {
      status: 'document',
      body: Buffer.from('<p>Another app</p>'),
      policy: POLICY,
    });
    const address = new URL((await service.address(windowOf(7), SESSION, ATTACHMENT)) ?? '');
    const grant = address.searchParams.get(APP_DOCUMENT_GRANT_PARAM) ?? '';
    const at = (origin: string, path: string, token = grant) =>
      `${origin}${path}?${APP_DOCUMENT_GRANT_PARAM}=${token}`;
    const ownOrigin = `${MCP_APP_DOCUMENT_SCHEME}://${appDocumentLabel(SESSION)}`;
    for (const url of [
      at(ownOrigin, '/other-html'),
      at(ownOrigin, `/${ATTACHMENT}/more`),
      at(ownOrigin, '/../other-html'),
      at(`${MCP_APP_DOCUMENT_SCHEME}://${appDocumentLabel(OTHER_SESSION)}`, `/${ATTACHMENT}`),
      at(`${MCP_APP_DOCUMENT_SCHEME}://user@${appDocumentLabel(SESSION)}`, `/${ATTACHMENT}`),
      at(`${MCP_APP_DOCUMENT_SCHEME}://${appDocumentLabel(SESSION)}:8443`, `/${ATTACHMENT}`),
      at(`https://${appDocumentLabel(SESSION)}`, `/${ATTACHMENT}`),
      at(ownOrigin, `/${ATTACHMENT}`, 'f'.repeat(64)),
      at(ownOrigin, `/${ATTACHMENT}`, grant.toUpperCase()),
      `${ownOrigin}/${ATTACHMENT}`,
      'not a url',
    ]) {
      const response = await get(service, url);
      expect(response.status, url).toBe(404);
      const text = await response.text();
      expect(text).not.toContain('Sprocket');
      expect(text).not.toContain('Another app');
      expect(response.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'");
    }
    const posted = await service.serve({ url: address.href, method: 'POST' });
    expect(posted.status).toBe(405);
    expect(posted.headers.get('allow')).toBe('GET');
    // The address itself still works: none of the above used it up.
    expect((await get(service, address.href)).status).toBe(200);
  });

  it('loads nothing once its window has the session no longer open, or has gone', async () => {
    const { service, open } = setUp();
    const first = (await service.address(windowOf(7), SESSION, ATTACHMENT)) ?? '';
    open.delete(`7:${SESSION}`);
    expect((await get(service, first)).status).toBe(404);
    open.add(`7:${SESSION}`);
    // The grant went with it.
    expect((await get(service, first)).status).toBe(404);
    const second = (await service.address(windowOf(7), SESSION, ATTACHMENT)) ?? '';
    service.forgetWindow(8);
    expect((await get(service, second)).status).toBe(200);
    service.forgetWindow(7);
    expect((await get(service, second)).status).toBe(404);
  });

  it('loads nothing past its minute, and keeps no more than its cap of addresses', async () => {
    const { service, tick } = setUp();
    const address = (await service.address(windowOf(7), SESSION, ATTACHMENT)) ?? '';
    tick(APP_DOCUMENT_GRANT_MS - 1);
    expect((await get(service, address)).status).toBe(200);
    tick(1);
    expect((await get(service, address)).status).toBe(404);

    const first = (await service.address(windowOf(7), SESSION, ATTACHMENT)) ?? '';
    for (let made = 0; made < APP_DOCUMENT_GRANTS_MAX; made += 1) {
      await service.address(windowOf(7), SESSION, ATTACHMENT);
    }
    expect((await get(service, first)).status).toBe(404);
  });

  it('says the host did not answer when it cannot be read, and none when it has no document now', async () => {
    const { service, read, documents } = setUp();
    const address = (await service.address(windowOf(7), SESSION, ATTACHMENT)) ?? '';
    read.mockRejectedValueOnce(new Error('The machine host did not answer in time.'));
    expect((await get(service, address)).status).toBe(502);
    documents.clear();
    expect((await get(service, address)).status).toBe(404);
  });
});
