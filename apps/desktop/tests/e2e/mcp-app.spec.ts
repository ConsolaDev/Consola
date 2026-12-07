import { expect, test } from '@playwright/test';
import type { Frame, Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createProfileDir, launchElectron, removeProfile } from './helpers/electron';

/**
 * An MCP app drawn in a conversation, in the real app (42.43, CON-211): main starts the real
 * machine host over a replay of t3's `claude_mcp_tool_presentation` fixture
 * (`tests/fixtures/machine-host-replay.cjs`), whose Claude calls a stand-in MCP server's scrape;
 * its `ui://` document is a probe of the test's (`CONSOLA_TEST_MCP_APP`), which the orchestration
 * saves for the session's thread. The pane draws it from the address main made for the window,
 * on main's own scheme, and the probe reports what it can reach from its frame: no origin of its
 * own, no cookie, no storage, no page, no bridge to main, no popup and no move of the window. Main
 * serves it with the policy its tool declared, and the in-app browser's pages cannot load the
 * scheme at all. A link the app asks its host to open (`ui/open-link`) opens in the person's own
 * browser once they let it, and not before. A link that takes the app off its document is blocked
 * by the page's own `frame-src consola-app:`, before any request reaches the web page it names;
 * the view stops the app, and nothing more opens.
 */

const REPLAY = path.resolve(__dirname, '../fixtures/machine-host-replay.cjs');
const FIXTURE = 'claude_mcp_tool_presentation';
/** The fixture's message (t3's `CLAUDE_MCP_TOOL_PRESENTATION_PROMPT`) and its last answer. */
const MESSAGE = [
  'Do exactly this, one tool call at a time, with no other tool calls:',
  '1) Call the Firecrawl firecrawl_scrape tool on https://example.com with formats ["markdown"].',
  '2) Call the Firecrawl firecrawl_map tool on https://example.com with limit 1.',
  '3) Reply with exactly: mcp presentation fixture complete',
].join('\n');
const ANSWER = 'mcp presentation fixture complete';
const SCHEME = 'consola-app';
const ELSEWHERE = 'https://catalog-portal.sprocket.example/';
/** The link the app asks its host to open, as an issue tracker's app opens its ticket. */
const TICKET = 'https://tickets.sprocket.example/browse/CAT-57';

/**
 * What the app's document reports of where it runs, once, as it loads, with a link to `away`, a
 * web page of the test's own, which counts the requests it gets, and a button that asks its host
 * to open `TICKET` (`ui/open-link`, over the bridge, as a real app asks), saying how it was
 * answered.
 */
const probe = (
  away: string,
) => `<!doctype html><html><body><pre id="probe">probing</pre><a id="away" href="${away}">Away</a>
<button id="ticket">Open the ticket</button><pre id="ticket-answer"></pre><script>
(function () {
  var pending = {};
  var next = 1;
  function send(method, params) {
    return new Promise(function (resolve, reject) {
      var id = next++;
      pending[id] = { resolve: resolve, reject: reject };
      parent.postMessage({ jsonrpc: '2.0', id: id, method: method, params: params }, '*');
    });
  }
  addEventListener('message', function (event) {
    var message = event.data;
    if (!message || message.jsonrpc !== '2.0' || message.method !== undefined) return;
    var waiting = pending[message.id];
    if (!waiting) return;
    delete pending[message.id];
    if (message.error) waiting.reject(message.error);
    else waiting.resolve(message.result);
  });
  var answer = document.getElementById('ticket-answer');
  send('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'probe', version: '1.0.0' },
    appCapabilities: {},
  }).then(function () {
    parent.postMessage({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} }, '*');
    document.getElementById('ticket').addEventListener('click', function () {
      send('ui/open-link', { url: ${JSON.stringify(TICKET)} }).then(
        function () { answer.textContent = 'opened'; },
        function (error) { answer.textContent = 'refused: ' + (error && error.message); },
      );
    });
    answer.textContent = 'ready';
  });
})();
(function () {
  var report = {};
  function attempt(name, run) {
    try { report[name] = run(); } catch (error) { report[name] = 'threw ' + (error && error.name); }
  }
  attempt('origin', function () { return self.origin; });
  attempt('protocol', function () { return location.protocol; });
  attempt('cookie', function () { return document.cookie; });
  attempt('localStorage', function () { return String(localStorage.length); });
  attempt('parentDocument', function () { return parent.document.title; });
  attempt('bridges', function () {
    return [typeof window.conversationAPI, typeof window.workspaceAPI, typeof require, typeof process].join(',');
  });
  attempt('popup', function () { return String(window.open(${JSON.stringify(ELSEWHERE)}, '_blank')); });
  attempt('top', function () { top.location.href = ${JSON.stringify(ELSEWHERE)}; return 'moved?'; });
  document.getElementById('probe').textContent = JSON.stringify(report);
})();
</script></body></html>`;

/** The stand-in MCP server (`@consola/host`'s `ReplayMcpApp`): its scrape draws the probe. */
const appServer = (away: string) => ({
  server: 'claude.ai Firecrawl',
  tools: [
    { name: 'firecrawl_scrape', _meta: { ui: { resourceUri: 'ui://firecrawl/scrape.html' } } },
    { name: 'firecrawl_map', annotations: { readOnly: true } },
  ],
  documents: { 'ui://firecrawl/scrape.html': probe(away) },
  policies: { 'ui://firecrawl/scrape.html': { connectDomains: [ELSEWHERE.slice(0, -1)] } },
  results: { firecrawl_map: { content: [{ type: 'text', text: 'mapped' }] } },
});

/** A `claude` that says its version, as the host's probes ask, and fails anything else. */
const FAKE_CLAUDE = [
  '#!/bin/sh',
  '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
  'exit 1',
  '',
].join('\n');

const pane = (page: Page) => page.locator('[data-conversation-pane]');
/** An answer's own text (its Markdown), without the copy button and the time under it. */
const answerText = (page: Page) => pane(page).locator('.cui-assistant-message > .cui-markdown');

/** The app's frame, once it has loaded its document from main's scheme. */
async function appFrame(page: Page): Promise<Frame> {
  await expect
    .poll(() => page.frames().some((frame) => frame.url().startsWith(`${SCHEME}://`)), {
      timeout: 60_000,
    })
    .toBe(true);
  const frame = page.frames().find((candidate) => candidate.url().startsWith(`${SCHEME}://`));
  if (!frame) throw new Error('no app frame');
  return frame;
}

test("an MCP app's saved document is drawn in its tool's place, served by main to the window", async () => {
  test.setTimeout(240_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-mcp-app-'));
  const folder = path.join(root, 'catalog-portal');
  fs.mkdirSync(folder);
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });
  // A web page of the test's own, the probe's link out: nothing may ever ask it for anything.
  const reached: string[] = [];
  const web = http.createServer((request, response) => {
    reached.push(request.url ?? '');
    response.end('<!doctype html><p>A web page</p>');
  });
  await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve));
  const away = `http://127.0.0.1:${(web.address() as AddressInfo).port}/away`;
  const server = path.join(root, 'app-server.json');
  fs.writeFileSync(server, JSON.stringify(appServer(away)));
  const userDataDir = createProfileDir();
  const { app, page } = await launchElectron({
    userDataDir,
    env: {
      CONSOLA_TEST_MACHINE_HOST: REPLAY,
      CONSOLA_E2E_NODE: process.execPath,
      CONSOLA_E2E_REPLAY: FIXTURE,
      CONSOLA_TEST_MCP_APP: server,
    },
  });
  try {
    // Only a link the person lets the app open may open outside the app: record any that does.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __openedExternally?: string[] }).__openedExternally = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    const pageUrl = page.url();
    const made = await page.evaluate(
      async ({ folder, stub }) => {
        await window.harnessStateAPI.addHarness({
          id: 'sprocket',
          driverId: 'claude',
          name: 'Sprocket',
          binaryPath: stub,
          configDir: `${folder}-claude-config`,
          accentColor: '#555555',
        });
        const workspace = await window.workspaceAPI.createWorkspace(
          'Sprocket',
          folder,
          false,
          'sprocket',
        );
        const session = await window.workspaceAPI.createSession(workspace.id, {
          name: 'Catalog scrape',
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: 'conversation-app',
          harnessId: 'sprocket',
          // The model the fixture was recorded on (t3's `CLAUDE_MODEL_SELECTION`).
          model: 'claude-sonnet-4-6',
          scopeId: workspace.scopes[0].id,
        });
        return { sessionId: session!.id, onMachineHost: session!.onMachineHost };
      },
      { folder, stub },
    );
    expect(made.onMachineHost).toBe(true);
    // Before the window has the conversation open, main gives it no address for anything.
    await expect(
      page.evaluate(
        ({ sessionId }) => window.conversationAPI.appDocumentAddress(sessionId, 'any-html'),
        made,
      ),
    ).resolves.toBeNull();

    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await page.locator('.session-nav-item').filter({ hasText: 'Catalog scrape' }).click();
    const question = pane(page).getByRole('region', { name: /Load this folder/ });
    await expect(question).toBeVisible({ timeout: 90_000 });
    await question.getByRole('button', { name: /Load the folder/ }).click();

    const composer = pane(page).locator('.cui-composer textarea');
    await expect(composer).toBeVisible({ timeout: 90_000 });
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
    await composer.fill(MESSAGE);
    await composer.press('Enter');
    await expect(answerText(page).last()).toHaveText(ANSWER, { timeout: 90_000 });

    // The scrape is drawn as its app, from main's scheme, in a sandboxed frame.
    const appRow = pane(page).locator('[data-mcp-app="claude.ai Firecrawl.firecrawl_scrape"]');
    await expect(appRow).toBeVisible({ timeout: 60_000 });
    const iframe = appRow.locator('iframe.cui-app-frame');
    await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
    const src = (await iframe.getAttribute('src')) ?? '';
    expect(src.startsWith(`${SCHEME}://`)).toBe(true);

    // What the document can reach from its frame: nothing of the page's, nothing of main's.
    const frame = await appFrame(page);
    const probe = frame.locator('#probe');
    await expect(probe).not.toHaveText('probing', { timeout: 30_000 });
    const report = JSON.parse((await probe.textContent()) ?? '{}') as Record<string, string>;
    expect(report).toMatchObject({
      origin: 'null',
      protocol: `${SCHEME}:`,
      cookie: '',
      localStorage: 'threw SecurityError',
      parentDocument: 'threw SecurityError',
      bridges: 'undefined,undefined,undefined,undefined',
      popup: 'null',
    });
    // Its try at moving the window went nowhere, and nothing opened outside the app.
    expect(page.url()).toBe(pageUrl);
    expect(app.windows()).toHaveLength(1);
    expect(
      await app.evaluate(
        () => (globalThis as { __openedExternally?: string[] }).__openedExternally,
      ),
    ).toEqual([]);

    // Main's side: the frame runs at an opaque origin, the scheme is the windows' session's
    // alone, and main serves exactly the host's answer: the frame's sandbox and the tool's policy.
    const seen = await app.evaluate(async ({ BrowserWindow, net, protocol, session }, src) => {
      const window = BrowserWindow.getAllWindows()[0];
      const frames = window.webContents.mainFrame.framesInSubtree
        .filter((candidate) => candidate.url.startsWith('consola-app://'))
        .map((candidate) => ({ origin: candidate.origin }));
      const served = await net.fetch(src);
      const elsewhere = new URL(src);
      elsewhere.pathname = '/another-html';
      return {
        frames,
        windows: protocol.isProtocolHandled('consola-app'),
        browser: session
          .fromPartition('persist:consola-browser-sprocket')
          .protocol.isProtocolHandled('consola-app'),
        status: served.status,
        headers: Object.fromEntries(served.headers),
        body: await served.text(),
        another: (await net.fetch(elsewhere.href)).status,
      };
    }, src);
    expect(seen.frames).toEqual([{ origin: 'null' }]);
    expect(seen.windows).toBe(true);
    expect(seen.browser).toBe(false);
    expect(seen.status).toBe(200);
    expect(seen.body).toContain('id="probe"');
    expect(seen.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(seen.headers['x-content-type-options']).toBe('nosniff');
    expect(seen.headers['cache-control']).toBe('no-store');
    const policy = seen.headers['content-security-policy'] ?? '';
    expect(policy.startsWith('sandbox allow-scripts allow-forms; ')).toBe(true);
    expect(policy).toContain('connect-src https://catalog-portal.sprocket.example');
    expect(policy).toContain("form-action 'none'");
    expect(policy).not.toContain('frame-ancestors');
    expect(seen.headers['access-control-allow-origin']).toBeUndefined();
    expect(seen.another).toBe(404);

    // A link the app asks its host to open is put to the person first, over the frame; once they
    // let it, it opens in their own browser (`shell.openExternal`), never in a window of the app's.
    const answer = frame.locator('#ticket-answer');
    await expect(answer).toHaveText('ready', { timeout: 30_000 });
    await frame.locator('#ticket').click();
    const ask = pane(page).getByRole('alertdialog', {
      name: `Open ${new URL(TICKET).host} for the claude.ai Firecrawl app?`,
    });
    await expect(ask).toBeVisible();
    await expect(ask).toContainText(TICKET);
    expect(
      await app.evaluate(
        () => (globalThis as { __openedExternally?: string[] }).__openedExternally,
      ),
    ).toEqual([]);
    const open = ask.getByRole('button', { name: 'Open', exact: true });
    await expect(open).toHaveAttribute('data-armed', '');
    await open.click();
    await expect(answer).toHaveText('opened');
    await expect
      .poll(() =>
        app.evaluate(() => (globalThis as { __openedExternally?: string[] }).__openedExternally),
      )
      .toEqual([TICKET]);
    expect(page.url()).toBe(pageUrl);
    expect(app.windows()).toHaveLength(1);

    // A link that takes the app off its document is blocked by the page's `frame-src
    // consola-app:` (`appDocuments.ts`), which Chromium checks on every navigation of the frame,
    // its own included: the page hears its policy refuse the web page, and the web page gets no
    // request. The view stops the app and takes its frame away. Nothing more opens outside the app.
    await page.evaluate(() => {
      const refused: Array<{ directive: string; blocked: string }> = [];
      (window as unknown as { __framesRefused?: typeof refused }).__framesRefused = refused;
      document.addEventListener('securitypolicyviolation', (event) => {
        refused.push({ directive: event.effectiveDirective, blocked: event.blockedURI });
      });
    });
    await frame.locator('#away').click();
    await expect(appRow).toHaveCount(0, { timeout: 30_000 });
    await expect(pane(page)).toContainText('Its app left its page and was stopped.');
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __framesRefused?: Array<{ directive: string; blocked: string }>;
              }
            ).__framesRefused,
        ),
      )
      .toContainEqual({ directive: 'frame-src', blocked: `${new URL(away).origin}/` });
    expect(reached).toEqual([]);
    expect(page.url()).toBe(pageUrl);
    expect(app.windows()).toHaveLength(1);
    expect(
      await app.evaluate(
        () => (globalThis as { __openedExternally?: string[] }).__openedExternally,
      ),
    ).toEqual([TICKET]);
  } finally {
    web.close();
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
