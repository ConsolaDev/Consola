import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { showBrowser, sidePanelToggle } from './helpers/browserTab';
import { launchElectron, removeProfile } from './helpers/electron';
import { startFixtureServer } from './helpers/fixtureServer';
import type { FixtureServer } from './helpers/fixtureServer';

/**
 * How an agent's call reaches a page (`AgentPages`, `PageDriver`), driven
 * through main's test hook (`exposeToTests('browserAgent', …)`), since the
 * MCP tools come later. A page is a `<webview>` guest that Playwright's `page`
 * cannot see: the host document shows how a page is mounted, and main shows
 * the guest itself.
 */

let fixtures: FixtureServer;

test.beforeAll(async () => {
  fixtures = await startFixtureServer();
});

test.afterAll(async () => {
  await fixtures.close();
});

interface Seeded {
  alpha: string;
  alphaSecond: string;
}

/** Two sessions in Alpha and one in Beta, on a stub harness that never prompts. */
async function seed(page: Page, root: string): Promise<Seeded> {
  const stub = path.join(root, 'agent.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf "Agent ready\\n"\nexec sleep 300\n', { mode: 0o755 });
  return page.evaluate(
    async ({ root, stub }) => {
      await window.harnessStateAPI.addHarness({
        id: 'driver-test',
        driverId: 'claude',
        name: 'Stub',
        binaryPath: stub,
        accentColor: '#555555',
      });
      const addSession = async (
        workspace: { id: string; scopes: Array<{ id: string }> },
        name: string,
        instanceId: string,
      ) => {
        const session = await window.workspaceAPI.createSession(workspace.id, {
          name,
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId,
          harnessId: 'driver-test',
          scopeId: workspace.scopes[0].id,
        });
        return session!.id;
      };
      const alpha = await window.workspaceAPI.createWorkspace('Alpha', root, false, 'driver-test');
      const beta = await window.workspaceAPI.createWorkspace('Beta', root, false, 'driver-test');
      await addSession(beta, 'Beta session', 'driver-beta');
      return {
        alpha: await addSession(alpha, 'Alpha session', 'driver-alpha'),
        alphaSecond: await addSession(alpha, 'Alpha second', 'driver-alpha-2'),
      };
    },
    { root, stub },
  );
}

async function openSession(page: Page, workspace: string, sessionName: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Workspaces', exact: true })
    .getByRole('button', { name: new RegExp(workspace) })
    .click();
  await page.locator('.session-nav-item').filter({ hasText: sessionName }).click();
}

const panel = (page: Page) => page.getByTestId('browser-panel');
const pageElement = (page: Page, tabId: string) =>
  page.locator(`.browser-page[data-tab-id="${tabId}"]`);

/** The fixture's tab in a session the person is not looking at: an address, no page. */
async function unseenTab(page: Page, seeded: Seeded): Promise<string> {
  await openSession(page, 'Alpha', 'Alpha second');
  const tab = await page.evaluate(({ sessionId, url }) => window.browserAPI.open(sessionId, url), {
    sessionId: seeded.alpha,
    url: fixtures.url('/agent.html'),
  });
  expect(tab).not.toBeNull();
  return tab!.id;
}

/** The part of Playwright's page in main these tests use. */
interface DriverPage {
  locator(selector: string): {
    evaluate(pageFunction: (element: unknown) => unknown): Promise<unknown>;
  };
  waitForFunction(
    expression: string,
    arg?: unknown,
    options?: { timeout?: number },
  ): Promise<unknown>;
}

/** Main's globals as these tests use them: the test hook, and calls a test holds open. */
interface MainGlobals {
  __consolaTest: {
    browserAgent: {
      calls: { beginToolCall(tabId: string): Promise<{ end(): void }> };
      driver: {
        withPage(tabId: string, use: (page: DriverPage) => Promise<unknown>): Promise<unknown>;
        snapshot(
          tabId: string,
          options: { screenshot?: boolean },
        ): Promise<{
          outline: string;
          title: string;
          consoleErrors: Array<{ text: string }>;
          failedRequests: Array<{ url: string; reason: string }>;
          png?: Buffer;
          screenshotError?: string;
        }>;
        isConnected(guest: unknown): boolean;
      };
    };
  };
  __heldCall?: { end(): void };
  __waiting?: { started: boolean; outcome?: string };
}

/** Starts an agent call on the tab and leaves it open, as a slow tool would. */
function beginCall(app: ElectronApplication, tabId: string): Promise<void> {
  return app.evaluate(async (_electron, id) => {
    const main = globalThis as unknown as MainGlobals;
    main.__heldCall = await main.__consolaTest.browserAgent.calls.beginToolCall(id);
  }, tabId);
}

function endCall(app: ElectronApplication): Promise<void> {
  return app.evaluate(() => {
    (globalThis as unknown as MainGlobals).__heldCall?.end();
  });
}

interface SnapshotSeen {
  error?: string;
  outline?: string;
  title?: string;
  consoleErrors?: string[];
  failedRequests?: Array<{ url: string; reason: string }>;
  image?: { width: number; height: number; centre: number[] };
  screenshotError?: string;
  ms?: number;
}

/**
 * What the driver's snapshot of a tab says, or the error it gave. The image
 * is read in main: its size and the colour at its centre, in whatever order
 * the bitmap keeps its channels.
 */
function snapshotOf(
  app: ElectronApplication,
  tabId: string,
  screenshot = false,
): Promise<SnapshotSeen> {
  return app.evaluate(
    async ({ nativeImage }, args) => {
      const { driver } = (globalThis as unknown as MainGlobals).__consolaTest.browserAgent;
      const started = Date.now();
      try {
        const snapshot = await driver.snapshot(args.tabId, { screenshot: args.screenshot });
        let image: { width: number; height: number; centre: number[] } | undefined;
        if (snapshot.png) {
          const decoded = nativeImage.createFromBuffer(snapshot.png);
          const { width, height } = decoded.getSize();
          const bitmap = decoded.toBitmap();
          const at = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
          image = { width, height, centre: [...bitmap.subarray(at, at + 3)] };
        }
        return {
          outline: snapshot.outline,
          title: snapshot.title,
          consoleErrors: snapshot.consoleErrors.map((entry) => entry.text),
          failedRequests: snapshot.failedRequests.map(({ url, reason }) => ({ url, reason })),
          image,
          screenshotError: snapshot.screenshotError,
          ms: Date.now() - started,
        };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    },
    { tabId, screenshot },
  );
}

/**
 * What main sees of the page at `urlPrefix`. Its debugger is main's, attached
 * for as long as the page lives (`PageDebuggers`); the agent's connection is
 * a session of its own through it (`agentConnected`).
 */
function guestFacts(app: ElectronApplication, urlPrefix: string) {
  return app.evaluate(({ BrowserWindow, webContents }, prefix) => {
    const guest = webContents
      .getAllWebContents()
      .find((c) => c.getType() === 'webview' && c.getURL().startsWith(prefix));
    const { driver } = (globalThis as unknown as MainGlobals).__consolaTest.browserAgent;
    return {
      exists: !!guest,
      title: guest?.getTitle() ?? '',
      focused: guest?.isFocused() ?? false,
      debuggerAttached: guest?.debugger.isAttached() ?? false,
      agentConnected: guest ? driver.isConnected(guest) : false,
      devToolsOpen: guest?.isDevToolsOpened() ?? false,
      windowFocused: BrowserWindow.getAllWindows().some((window) => window.isFocused()),
    };
  }, urlPrefix);
}

/** `document.hasFocus()` in the page, asked by main rather than over the debugger. */
function pageHasFocus(app: ElectronApplication, urlPrefix: string): Promise<boolean> {
  return app.evaluate(({ webContents }, prefix) => {
    const guest = webContents
      .getAllWebContents()
      .find((c) => c.getType() === 'webview' && c.getURL().startsWith(prefix));
    if (!guest) throw new Error(`no guest at ${prefix}`);
    return guest.executeJavaScript('document.hasFocus()');
  }, urlPrefix);
}

/**
 * Clicks the element an outline's ref names, through the driver, as an
 * agent's act does: inside the page, with the act's own function from main's
 * build (the relay refuses a press through the browser). The error, if any.
 */
function clickRef(app: ElectronApplication, tabId: string, ref: string): Promise<string | null> {
  return app.evaluate(
    async (_electron, args) => {
      const { driver } = (globalThis as unknown as MainGlobals).__consolaTest.browserAgent;
      const mainModule = process.mainModule;
      if (!mainModule) throw new Error('main has no module to load the act from');
      const { clickInPage } = mainModule.require(args.pageInput) as {
        clickInPage: (element: unknown) => unknown;
      };
      try {
        await driver.withPage(args.tabId, (page) =>
          page.locator(`aria-ref=${args.ref}`).evaluate(clickInPage),
        );
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    { tabId, ref, pageInput: path.join(__dirname, '../../dist/main/main/browser/pageInput.js') },
  );
}

/**
 * Starts a call whose step waits on the page, as a slow tool's would, and
 * leaves it running; `waitingOutcome` reads how it ended.
 */
async function startWaitingCall(app: ElectronApplication, tabId: string): Promise<void> {
  await app.evaluate((_electron, id) => {
    const main = globalThis as unknown as MainGlobals;
    const waiting: { started: boolean; outcome?: string } = { started: false };
    main.__waiting = waiting;
    void main.__consolaTest.browserAgent.driver
      .withPage(id, (page) => {
        waiting.started = true;
        return page.waitForFunction('false', undefined, { timeout: 9000 });
      })
      .then(
        () => {
          waiting.outcome = 'finished';
        },
        (error: unknown) => {
          waiting.outcome = error instanceof Error ? error.message : String(error);
        },
      );
  }, tabId);
  await expect
    .poll(() => app.evaluate(() => (globalThis as unknown as MainGlobals).__waiting?.started))
    .toBe(true);
}

function waitingOutcome(app: ElectronApplication): Promise<string | undefined> {
  return app.evaluate(() => (globalThis as unknown as MainGlobals).__waiting?.outcome);
}

/**
 * The person opens or closes DevTools on the page, as main sees it. A real
 * DevTools window would appear on screen in a run that must stay hidden
 * (Electron has no way to open one unseen, and DevTools drawn into a hidden
 * window of our own never counts as open), so the page says what Electron 43
 * says when the person opens it: `isDevToolsOpened()` answers true, and the
 * guest emits `devtools-opened`. That is all main reads; the debugger, the
 * relay and the driver underneath are the real ones.
 */
function setDevToolsOpen(app: ElectronApplication, urlPrefix: string, open: boolean) {
  return app.evaluate(
    ({ webContents }, args) => {
      const guest = webContents
        .getAllWebContents()
        .find((c) => c.getType() === 'webview' && c.getURL().startsWith(args.prefix));
      if (!guest) throw new Error(`no guest at ${args.prefix}`);
      const asked = guest as unknown as { isDevToolsOpened?: () => boolean };
      if (args.open) {
        // Its own property, over the prototype's, on the one object main holds for this page.
        asked.isDevToolsOpened = () => true;
        guest.emit('devtools-opened');
      } else {
        delete asked.isDevToolsOpened;
        guest.emit('devtools-closed');
      }
    },
    { prefix: urlPrefix, open },
  );
}

/** What has the keyboard in the host document, as a short description. */
function hostFocus(page: Page): Promise<string> {
  return page.evaluate(() => {
    const active = document.activeElement;
    return active ? `${active.tagName}.${active.className}` : 'none';
  });
}

test.describe('an agent call on a page', () => {
  let app: ElectronApplication;
  let page: Page;
  let root: string;
  let userDataDir: string;

  test.beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-driver-'));
    ({ app, page, userDataDir } = await launchElectron());
  });

  test.afterEach(async () => {
    await app.close();
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('mounts a page nobody is looking at, keeps it painting unseen and unfocused, and reads it', async () => {
    const seeded = await seed(page, root);
    const tabId = await unseenTab(page, seeded);
    const url = fixtures.url('/agent.html');

    // Never shown: the tab has an address and no page.
    expect(
      (await page.evaluate((id) => window.browserAPI.get(id), seeded.alpha)).tabs[0],
    ).toMatchObject({ id: tabId, live: false, agentActive: false });
    expect((await guestFacts(app, url)).exists).toBe(false);
    const focusBefore = await hostFocus(page);
    // The fixture server outlives a test, so a test before this one may have loaded the page.
    const missingBefore = fixtures.hits('/agent-missing.png');

    await beginCall(app, tabId);
    // The window mounted it for the call: painting but unseen, and the panel
    // stays shut. Out of the person's reach: it covers the window, invisibly.
    await expect(pageElement(page, tabId)).toHaveAttribute('data-presence', 'painting');
    await expect(pageElement(page, tabId)).toHaveAttribute('inert', '');
    await expect(panel(page)).toBeHidden();
    await expect.poll(async () => (await guestFacts(app, url)).title).toBe('Agent fixture');
    // Everything the page does as it loads happens before the agent connects.
    await expect.poll(() => fixtures.hits('/agent-missing.png')).toBe(missingBefore + 1);
    await page.waitForTimeout(300);
    // Main holds the page's debugger from its start; no agent is on it yet.
    expect((await guestFacts(app, url)).debuggerAttached).toBe(true);
    expect((await guestFacts(app, url)).agentConnected).toBe(false);

    const pageFocusBefore = await pageHasFocus(app, url);
    const seen = await snapshotOf(app, tabId, true);
    expect(seen.error).toBeUndefined();
    // Reading the page leaves its own sense of focus as it found it.
    expect(await pageHasFocus(app, url)).toBe(pageFocusBefore);
    expect(seen.title).toBe('Agent fixture');
    expect(seen.outline).toMatch(/heading "Agent fixture" \[level=1\] \[ref=e\d+\]/);
    expect(seen.outline).toMatch(/textbox "Name" \[ref=e\d+\]/);
    expect(seen.outline).toMatch(/button "Greet" \[ref=e\d+\]/);
    expect(seen.consoleErrors).toEqual(
      expect.arrayContaining([
        'fixture: something broke',
        expect.stringMatching(/^Uncaught Error: fixture: uncaught/),
      ]),
    );
    expect(seen.failedRequests).toEqual(
      expect.arrayContaining([
        { url: fixtures.url('/agent-missing.png'), reason: expect.stringContaining('404') },
        {
          url: 'http://127.0.0.1:9/unreachable',
          reason: expect.stringContaining('net::ERR_'),
        },
      ]),
    );
    // The page painted, though nobody could see it: the screenshot is the
    // fixture's red, not the app's near-black. In the display's colour
    // profile (sRGB red is about 234, 51, 35 in Display P3), so one strong
    // channel and two weak ones, green among them.
    expect(seen.screenshotError).toBeUndefined();
    expect(seen.image?.width).toBeGreaterThan(100);
    expect(seen.image?.height).toBeGreaterThan(100);
    const centre = seen.image?.centre ?? [];
    expect(Math.max(...centre)).toBeGreaterThan(200);
    expect(centre.filter((channel) => channel < 80)).toHaveLength(2);
    expect(centre[1]).toBeLessThan(80);
    // Well inside its bound: the page had loaded, so nothing waited out a timeout.
    expect(seen.ms).toBeLessThan(5000);

    // Nothing took focus, and the agent is marked on the tab while it works.
    expect(await hostFocus(page)).toBe(focusBefore);
    const facts = await guestFacts(app, url);
    expect(facts.focused).toBe(false);
    expect(facts.windowFocused).toBe(false);
    expect(facts.agentConnected).toBe(true);
    expect(
      (await page.evaluate((id) => window.browserAPI.get(id), seeded.alpha)).tabs[0],
    ).toMatchObject({ live: true, agentActive: true });

    // Since the last snapshot: nothing new.
    const again = await snapshotOf(app, tabId);
    expect(again.consoleErrors).toEqual([]);
    expect(again.failedRequests).toEqual([]);

    // Inert keeps the person out, not the agent: its act still reaches the page.
    const greet = seen.outline?.match(/button "Greet" \[ref=(e\d+)\]/)?.[1] ?? '';
    expect(await clickRef(app, tabId, greet)).toBeNull();
    // "Hi, " with an empty name, which Chromium trims.
    await expect.poll(async () => (await guestFacts(app, url)).title).toBe('Hi,');
    await expect(pageElement(page, tabId)).toHaveAttribute('inert', '');

    // The call ends: the page stays live but stops painting, and the agent's mark goes.
    await endCall(app);
    await expect(pageElement(page, tabId)).toHaveAttribute('data-presence', 'hidden');
    await expect(pageElement(page, tabId)).not.toHaveAttribute('inert');
    expect(
      (await page.evaluate((id) => window.browserAPI.get(id), seeded.alpha)).tabs[0],
    ).toMatchObject({ live: true, agentActive: false });
    await expect(panel(page)).toBeHidden();

    // A live page that is hidden (`display: none`) is read at once: the call
    // starts before the window has it painting again, and still gets refs
    // and a painted image, since a hidden guest keeps its size.
    const hiddenRead = await snapshotOf(app, tabId, true);
    expect(hiddenRead.error).toBeUndefined();
    // `[active]` since the click: the button has the page's own focus.
    expect(hiddenRead.outline).toMatch(/button "Greet" \[active\] \[ref=e\d+\]/);
    expect(hiddenRead.screenshotError).toBeUndefined();
    expect(Math.max(...(hiddenRead.image?.centre ?? [0]))).toBeGreaterThan(200);
    await expect(pageElement(page, tabId)).toHaveAttribute('data-presence', 'hidden');

    // A workspace no window holds has no page to give.
    await openSession(page, 'Beta', 'Beta session');
    const refused = await app.evaluate(async (_electron, id) => {
      const { calls } = (globalThis as unknown as MainGlobals).__consolaTest.browserAgent;
      try {
        (await calls.beginToolCall(id)).end();
        return 'began';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, tabId);
    expect(refused).toBe('Open this workspace in a window to use its browser.');
    // Its page went with the window, and the agent's connection with it.
    await expect.poll(async () => (await guestFacts(app, url)).exists).toBe(false);
  });

  test("dots the side panel toggle while the browser is not on screen, and marks the tab the agent's call is on", async () => {
    const seeded = await seed(page, root);
    await openSession(page, 'Alpha', 'Alpha session');
    const tab = await page.evaluate(
      ({ sessionId, url }) => window.browserAPI.open(sessionId, url),
      {
        sessionId: seeded.alpha,
        url: fixtures.url('/agent.html'),
      },
    );
    const toggle = sidePanelToggle(page);
    // The person's own tab is no news.
    await expect(toggle).toBeVisible();
    await expect(toggle).not.toHaveAttribute('data-agent-dot');

    await beginCall(app, tab!.id);
    await expect(toggle).toHaveAttribute('data-agent-dot', 'true');
    await expect(toggle).toHaveAccessibleName('Show side panel, where the agent used the browser');
    await expect(panel(page)).toBeHidden();

    // Showing the session's browser is seeing it: the dot goes, the mark stays for the call.
    await showBrowser(page);
    const marker = panel(page)
      .locator(`.browser-tab[data-tab-id="${tab!.id}"]`)
      .getByRole('img', { name: 'An agent is using this tab' });
    await expect(marker).toBeVisible();
    await expect(page.getByRole('button', { name: /^Hide side panel/ })).not.toHaveAttribute(
      'data-agent-dot',
    );
    await endCall(app);
    await expect(marker).toBeHidden();
  });

  test('dots the Browser tab while another tab is in front of it, and not the toggle', async () => {
    const seeded = await seed(page, root);
    await openSession(page, 'Alpha', 'Alpha session');
    const tab = await page.evaluate(
      ({ sessionId, url }) => window.browserAPI.open(sessionId, url),
      { sessionId: seeded.alpha, url: fixtures.url('/agent.html') },
    );
    await showBrowser(page);
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const browserTab = page
      .getByRole('tablist', { name: 'Side panel tabs' })
      .getByRole('tab', { name: /^Browser/ });
    await expect(browserTab).not.toHaveAttribute('data-agent-dot');

    await beginCall(app, tab!.id);
    await expect(browserTab).toHaveAttribute('data-agent-dot', 'true');
    await expect(browserTab).toHaveAccessibleName('Browser, which the agent used');
    await expect(sidePanelToggle(page)).not.toHaveAttribute('data-agent-dot');

    await browserTab.click();
    await expect(panel(page)).toBeVisible();
    await expect(browserTab).not.toHaveAttribute('data-agent-dot');
    // Seen is seen: behind again, the tab carries no dot for the call it showed.
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(browserTab).not.toHaveAttribute('data-agent-dot');
    await endCall(app);
  });

  test('dots the Browser shortcut while Browser is one of the header’s kinds, and not the toggle', async () => {
    const seeded = await seed(page, root);
    // Browser opened five times today: at the next launch it is one of the
    // header's three shortcuts.
    await page.evaluate((key) => {
      const now = Date.now();
      localStorage.setItem(
        key,
        JSON.stringify({
          state: { uses: { browser: [now, now, now, now, now] }, rememberLayout: true },
          version: 0,
        }),
      );
    }, 'consola-side-panel');
    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    await openSession(page, 'Alpha', 'Alpha session');
    const tab = await page.evaluate(
      ({ sessionId, url }) => window.browserAPI.open(sessionId, url),
      { sessionId: seeded.alpha, url: fixtures.url('/agent.html') },
    );
    const shortcut = page.locator('.side-panel-controls').getByRole('button', { name: /^Browser/ });
    await expect(shortcut).toHaveAccessibleName('Browser');
    await expect(shortcut).toHaveAttribute(
      'aria-keyshortcuts',
      process.platform === 'darwin' ? 'Meta+Shift+L' : 'Control+Shift+L',
    );
    await expect(shortcut).not.toHaveAttribute('data-agent-dot');

    await beginCall(app, tab!.id);
    await expect(shortcut).toHaveAttribute('data-agent-dot', 'true');
    await expect(shortcut).toHaveAccessibleName('Browser, which the agent used');
    await expect(sidePanelToggle(page)).toHaveAccessibleName('Show side panel');
    await expect(sidePanelToggle(page)).not.toHaveAttribute('data-agent-dot');

    // Pressing it shows the page, and seen is seen.
    await shortcut.click();
    await expect(panel(page)).toBeVisible();
    await expect(shortcut).toHaveAttribute('aria-pressed', 'true');
    await expect(shortcut).toHaveAccessibleName('Browser');
    await expect(shortcut).not.toHaveAttribute('data-agent-dot');
    await endCall(app);
  });

  test('DevTools on the page refuses the agent, and opening it detaches the agent', async () => {
    const seeded = await seed(page, root);
    const tabId = await unseenTab(page, seeded);
    const url = fixtures.url('/agent.html');

    const devToolsOpen = 'DevTools is open on this tab; close it to let the agent use the page.';

    const first = await snapshotOf(app, tabId);
    expect(first.error).toBeUndefined();
    expect(first.consoleErrors).toContain('fixture: something broke');
    expect((await guestFacts(app, url)).agentConnected).toBe(true);

    // The person opens DevTools on the page while a call is waiting on it.
    await startWaitingCall(app, tabId);
    await setDevToolsOpen(app, url, true);
    expect((await guestFacts(app, url)).devToolsOpen).toBe(true);
    // The person wins: the agent's connection is gone, and its waiting step
    // is cut off with the reason rather than Playwright's "Target closed".
    // Main's own attachment stays, as it does for as long as the page lives.
    await expect.poll(async () => (await guestFacts(app, url)).agentConnected).toBe(false);
    await expect.poll(() => waitingOutcome(app)).toBe(devToolsOpen);
    expect((await guestFacts(app, url)).debuggerAttached).toBe(true);

    // While it stays open, every call is refused, and none connects.
    const refused = await snapshotOf(app, tabId);
    expect(refused.error).toBe(devToolsOpen);
    expect((await guestFacts(app, url)).agentConnected).toBe(false);

    // Closed again, the agent can connect, and is not told twice what it was told.
    await setDevToolsOpen(app, url, false);
    expect((await guestFacts(app, url)).devToolsOpen).toBe(false);
    const after = await snapshotOf(app, tabId);
    expect(after.error).toBeUndefined();
    expect(after.outline).toMatch(/button "Greet" \[ref=e\d+\]/);
    expect(after.consoleErrors).toEqual([]);
    expect(after.failedRequests).toEqual([]);
  });
});
