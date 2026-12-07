import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { MCP_APP_FRAME_SANDBOX } from '@consola/conversation/mcpApp';
import { memoryLog } from '@consola/logging/testing';
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startGateway } from './compose.js';
import type { RunningGateway } from './compose.js';
import { loadConfig } from './config.js';
import { GATEWAY_SECRET, startFakeApi } from './testing/fakeApi.js';
import type { FakeApi } from './testing/fakeApi.js';
import { makePassKeys, signGrant } from './testing/passes.js';
import type { PassKeys } from './testing/passes.js';

// A saved MCP app document in a real browser (Playwright's Chromium), served by the gateway as
// `main.ts` starts it, from a stand-in API: framed by a stand-in for the web app, at an origin of
// its own (`<id>-<tag>.apps.localhost`, which Chromium sends to loopback with no DNS), it reads
// none of the web app's cookies or storage, nor its own origin's; opened on its own, it is still a
// sandboxed document of an opaque origin; and a page of any other origin cannot frame it.

const SESSION = '0b6d2c1e-9d7a-4c55-8f3e-2a1b0c9d8e7f';
const ATTACHMENT = 'mcp-app-sprocket-1';
const PAGE_MARK = 'sprocket-web-app-mark';

/** The session's app origin's host, as the API makes it: its id and its address tag. */
const APP_HOST = (() => {
  const key = Buffer.from(
    hkdfSync('sha256', GATEWAY_SECRET, Buffer.alloc(0), 'consola session gateway address v1', 32),
  );
  const tag = createHmac('sha256', key).update(SESSION).digest('hex').slice(0, 20);
  return `${SESSION}-${tag}.apps.localhost`;
})();

/**
 * The saved document: an app that tries everything a hostile one would to reach what is not its
 * own, and posts what it found to the page that framed it, or keeps it for a test to read when
 * opened on its own.
 */
const PROBE = `<!doctype html><html><head><title>The sprocket catalog</title></head><body><p>The sprocket catalog</p><script>
(async () => {
  const found = {};
  const attempt = async (name, read) => {
    try { found[name] = String(await read()); } catch (error) { found[name] = 'blocked: ' + (error && error.name); }
  };
  await attempt('origin', () => self.origin);
  await attempt('cookie', () => document.cookie);
  await attempt('storage', () => localStorage.getItem('consola-mark'));
  await attempt('session storage', () => sessionStorage.getItem('consola-mark'));
  await attempt('parent cookie', () => parent.document.cookie);
  await attempt('parent storage', () => parent.localStorage.getItem('consola-mark'));
  await attempt('indexed db', () => new Promise((resolve, reject) => {
    const opened = indexedDB.open('sprocket');
    opened.onsuccess = () => resolve('opened');
    opened.onerror = () => reject(opened.error);
  }));
  // With the web app's cookies, if the browser would send them: a hostile app would ask.
  await attempt('fetch the web app', () => fetch((new URLSearchParams(location.search).get('web') || 'http://localhost') + '/probe', { credentials: 'include' }).then((r) => r.status));
  window.__found = found;
  if (parent !== window) parent.postMessage({ sprocketProbe: found }, '*');
})();
</script></body></html>`;

let keys: PassKeys;
let api: FakeApi;
let gateway: RunningGateway;
let web: Server;
let webOrigin: string;
/** What reached the web app from the probe (`/probe`), with the cookies it carried. */
let probed: Array<{ cookie: string | undefined }>;
let browser: Browser;
let context: BrowserContext;

/**
 * A stand-in for the web app: one page, which keeps a mark of its own (`PAGE_MARK`) in its cookies
 * and storage, and frames the address in its `?frame=` as conversation-ui's frame does. The page's
 * own script reads that address: the server writes nothing of the request into the page.
 */
async function startWebApp(): Promise<Server> {
  const server = createServer((request, response) => {
    const asked = new URL(request.url ?? '/', 'http://localhost');
    if (asked.pathname === '/probe') {
      probed.push({ cookie: request.headers.cookie });
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end('the web app');
      return;
    }
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      // The web app's own session cookie, which no script of any page may read.
      'set-cookie': `better-auth.session_token=${PAGE_MARK}; Path=/; HttpOnly; SameSite=Lax`,
    });
    response.end(`<!doctype html><html><body><script>
document.cookie = 'consola-page=${PAGE_MARK}; path=/';
localStorage.setItem('consola-mark', '${PAGE_MARK}');
sessionStorage.setItem('consola-mark', '${PAGE_MARK}');
window.__reports = [];
const frame = document.createElement('iframe');
frame.setAttribute('sandbox', ${JSON.stringify(MCP_APP_FRAME_SANDBOX)});
frame.setAttribute('allow', '');
window.addEventListener('message', (event) => {
  if (event.source !== frame.contentWindow || !event.data || !event.data.sprocketProbe) return;
  window.__reports.push(event.data.sprocketProbe);
});
frame.src = new URLSearchParams(location.search).get('frame') || '';
document.body.append(frame);
</script></body></html>`);
  });
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  return server;
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;

/** The document's address, with a grant for person-1, as the API hands a page one. */
async function documentUrl(): Promise<string> {
  const grant = await signGrant(keys, { sessionId: SESSION, attachmentId: ATTACHMENT });
  const url = new URL(`http://${APP_HOST}:${gateway.port}/${ATTACHMENT}`);
  url.searchParams.set('grant', grant);
  url.searchParams.set('web', webOrigin);
  return url.href;
}

/** What the framed probe reported to `page`, once it has. */
async function reportOf(page: Page): Promise<Record<string, string>> {
  await page.waitForFunction(() => (window as { __reports?: unknown[] }).__reports?.length === 1, {
    timeout: 20_000,
  });
  return page.evaluate(
    () => (window as unknown as { __reports: Array<Record<string, string>> }).__reports[0] ?? {},
  );
}

beforeAll(async () => {
  browser = await chromium.launch({ headless: true });
}, 60_000);

// A browser starts and stops slowly on a loaded machine.
afterAll(async () => {
  await browser.close();
}, 60_000);

beforeEach(async () => {
  keys = makePassKeys();
  probed = [];
  api = await startFakeApi();
  web = await startWebApp();
  webOrigin = `http://localhost:${portOf(web)}`;
  api.documents.set(
    SESSION,
    new Map([
      [
        ATTACHMENT,
        {
          attachmentId: ATTACHMENT,
          sha256: createHash('sha256').update(PROBE, 'utf8').digest('hex'),
          bytes: Buffer.byteLength(PROBE, 'utf8'),
          text: PROBE,
        },
      ],
    ]),
  );
  gateway = await startGateway(
    loadConfig({
      GATEWAY_SECRET,
      API_URL: api.apiUrl,
      SESSION_GATEWAY_URL: 'http://{session}.sessions.localhost:3200',
      APP_DOCUMENTS_URL: 'http://{session}.apps.localhost:3200',
      WEB_URL: webOrigin,
      PASS_PUBLIC_KEY: JSON.stringify(keys.publicJwk),
      PORT: '0',
    }),
    { log: memoryLog().log },
  );
  context = await browser.newContext();
});

afterEach(async () => {
  await context.close();
  await gateway.close();
  await api.stop();
  await new Promise<void>((closed) => web.close(() => closed()));
});

describe('a saved app document in a browser', () => {
  it("framed by the web app, reads none of the web app's cookies or storage, nor its own origin's", async () => {
    const page = await context.newPage();
    const asked: Array<{ url: string; cookie: string | undefined }> = [];
    page.on('request', (request) => {
      if (new URL(request.url()).hostname === APP_HOST) {
        void request
          .allHeaders()
          .then((headers) => asked.push({ url: request.url(), cookie: headers.cookie }));
      }
    });
    await page.goto(`${webOrigin}/?frame=${encodeURIComponent(await documentUrl())}`);
    const found = await reportOf(page);
    expect(found).toMatchObject({
      origin: 'null',
      // The document's own cookie reads empty (the cookie stand-in), and holds nothing.
      cookie: '',
      storage: 'blocked: SecurityError',
      'session storage': 'blocked: SecurityError',
      'parent cookie': 'blocked: SecurityError',
      'parent storage': 'blocked: SecurityError',
      'fetch the web app': 'blocked: TypeError',
    });
    expect(found['indexed db']).toMatch(/^blocked: /);
    expect(JSON.stringify(found)).not.toContain(PAGE_MARK);
    // The frame's request carried none of the web app's cookies.
    await expect.poll(() => asked.length).toBeGreaterThan(0);
    expect(asked.map((each) => each.cookie)).toEqual(asked.map(() => undefined));
    // With no connect domain declared, its fetch never left the frame.
    expect(probed).toEqual([]);
    // The page itself still holds its own.
    expect(await page.evaluate(() => localStorage.getItem('consola-mark'))).toBe(PAGE_MARK);
  });

  it("that declares the web app's origin a connect domain, reaches it with none of its cookies, and reads nothing back", async () => {
    // The tool's policy as the API keeps it: the app may connect to the web app's own origin.
    const kept = api.documents.get(SESSION)?.get(ATTACHMENT);
    if (kept === undefined) throw new Error('no document kept');
    api.documents.set(
      SESSION,
      new Map([[ATTACHMENT, { ...kept, csp: { connectDomains: [webOrigin] } }]]),
    );
    const page = await context.newPage();
    await page.goto(`${webOrigin}/?frame=${encodeURIComponent(await documentUrl())}`);
    const found = await reportOf(page);
    // Sent from an opaque origin, with no CORS answer: the app reads nothing of it.
    expect(found['fetch the web app']).toBe('blocked: TypeError');
    expect(JSON.stringify(found)).not.toContain(PAGE_MARK);
    // It reached the web app, as declared, carrying neither of the web app's cookies.
    await expect.poll(() => probed.length).toBe(1);
    expect(probed).toEqual([{ cookie: undefined }]);
    // The page holds both, so the browser had them to send.
    expect(await page.evaluate(() => document.cookie)).toContain(PAGE_MARK);
  });

  it('opened on its own, is still a sandboxed document of an opaque origin', async () => {
    const page = await context.newPage();
    const answer = await page.goto(await documentUrl());
    expect(answer?.status()).toBe(200);
    await page.waitForFunction(() => (window as { __found?: unknown }).__found !== undefined);
    const found = await page.evaluate(
      () => (window as unknown as { __found: Record<string, string> }).__found,
    );
    expect(found).toMatchObject({
      origin: 'null',
      cookie: '',
      storage: 'blocked: SecurityError',
      'fetch the web app': 'blocked: TypeError',
    });
  });

  it('cannot be framed by a page of any other origin than the web app', async () => {
    // The stand-in web app, reached by another name: another origin, the same page.
    const elsewhere = `http://127.0.0.1:${portOf(web)}`;
    const page = await context.newPage();
    const refused: string[] = [];
    page.on('console', (message) => {
      if (/frame-ancestors/.test(message.text())) refused.push(message.text());
    });
    await page.goto(`${elsewhere}/?frame=${encodeURIComponent(await documentUrl())}`);
    await expect.poll(() => refused.length, { timeout: 20_000 }).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as { __reports?: unknown[] }).__reports)).toEqual([]);
  });
});
