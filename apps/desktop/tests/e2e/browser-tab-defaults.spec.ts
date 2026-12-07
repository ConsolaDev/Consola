import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { showBrowser } from './helpers/browserTab';
import { launchElectron, removeProfile, settingsChord } from './helpers/electron';
import { startFixtureServer } from './helpers/fixtureServer';
import type { FixtureServer } from './helpers/fixtureServer';

/**
 * What a new browser tab starts with, from Settings › Browser: the zoom it
 * opens at, which each tab then keeps on its own, and the colour scheme its
 * pages are told to prefer. A page is a `<webview>` guest Playwright cannot
 * see, so what a page has is read from main: its zoom from its web contents,
 * and what it renders with and prefers from the page itself.
 *
 * Playwright's own connection tells every page a colour scheme too (light
 * unless the launch says otherwise), before the page runs. So each colour
 * scheme test launches with the opposite of what it expects: only the scheme
 * main keeps for the tab can make it pass. For the same reason none reads what
 * a page's first script was told, which Playwright's comes before.
 */

let fixtures: FixtureServer;

test.beforeAll(async () => {
  fixtures = await startFixtureServer();
});

test.afterAll(async () => {
  await fixtures.close();
});

interface MainGlobals {
  __consolaTest: {
    browserAgent: {
      driver: {
        snapshot(tabId: string, options: { screenshot?: boolean }): Promise<{ title: string }>;
        disconnect(tabId: string, reason: string): void;
        isConnected(guest: unknown): boolean;
      };
    };
  };
}

/** One workspace with one session, on a stub harness that never prompts. */
async function seed(page: Page, root: string): Promise<string> {
  const stub = path.join(root, 'agent.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf "Agent ready\\n"\nexec sleep 300\n', { mode: 0o755 });
  const sessionId = await page.evaluate(
    async ({ root, stub }) => {
      await window.harnessStateAPI.addHarness({
        id: 'defaults-test',
        driverId: 'claude',
        name: 'Stub',
        binaryPath: stub,
        accentColor: '#555555',
      });
      const workspace = await window.workspaceAPI.createWorkspace(
        'Defaults',
        root,
        false,
        'defaults-test',
      );
      const session = await window.workspaceAPI.createSession(workspace.id, {
        name: 'Defaults session',
        nameIsUserSet: true,
        workspaceId: workspace.id,
        instanceId: 'browser-defaults',
        harnessId: 'defaults-test',
        scopeId: workspace.scopes[0].id,
      });
      return session!.id;
    },
    { root, stub },
  );
  await page
    .getByRole('navigation', { name: 'Workspaces', exact: true })
    .getByRole('button', { name: /Defaults/ })
    .click();
  await page.locator('.session-nav-item').filter({ hasText: 'Defaults session' }).click();
  return sessionId;
}

const panel = (page: Page) => page.getByTestId('browser-panel');
const address = (page: Page) => page.getByRole('textbox', { name: 'Address' });

async function typeAddress(page: Page, text: string): Promise<void> {
  await address(page).click();
  await address(page).fill(text);
  await address(page).press('Enter');
}

async function newTab(page: Page, url: string): Promise<void> {
  await panel(page).getByRole('button', { name: 'New tab', exact: true }).click();
  await typeAddress(page, url);
}

/** Picks `label` in a list of Settings › Browser, as the person does, and closes Settings. */
async function chooseInSettings(page: Page, list: string, label: string): Promise<void> {
  await page.keyboard.press(settingsChord());
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
  await modal
    .getByRole('group', { name: 'App', exact: true })
    .getByRole('button', { name: 'Browser', exact: true })
    .click();
  // What a new tab starts with is folded under Advanced.
  await modal.getByRole('button', { name: 'Advanced', exact: true }).click();
  const select = modal.getByRole('combobox', { name: list });
  await select.selectOption({ label });
  await expect(select.locator('option:checked')).toHaveText(label);
  await modal.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(modal).toBeHidden();
}

/** The session's tabs as main holds them: id, address and the tab's own zoom. */
async function tabsOf(page: Page, sessionId: string) {
  const { tabs } = await page.evaluate((id) => window.browserAPI.get(id), sessionId);
  return tabs.map(({ id, url, zoom, appearance }) => ({ id, url, zoom, appearance }));
}

/**
 * The page at `url`, from main: the zoom factor its web contents has, and the
 * device pixel ratio it renders with (the display's scale times its zoom).
 */
function zoomAt(app: ElectronApplication, url: string) {
  return app.evaluate(async ({ webContents }, address) => {
    const guest = webContents
      .getAllWebContents()
      .find((c) => c.getType() === 'webview' && c.getURL() === address);
    if (!guest) return null;
    const ratio = (await guest.executeJavaScript('devicePixelRatio')) as number;
    return { factor: Math.round(guest.getZoomFactor() * 1000) / 1000, ratio };
  }, url);
}

/** Whether the page at `url` prefers dark now; null when no page is there. */
function prefersDarkAt(app: ElectronApplication, url: string): Promise<boolean | null> {
  return app.evaluate(async ({ webContents }, address) => {
    const guest = webContents
      .getAllWebContents()
      .find((c) => c.getType() === 'webview' && c.getURL() === address);
    if (!guest) return null;
    return (await guest.executeJavaScript(
      "matchMedia('(prefers-color-scheme: dark)').matches",
    )) as boolean;
  }, url);
}

/** How often the page at `url` has seen the colour scheme it prefers change. */
function schemeChangesAt(app: ElectronApplication, url: string): Promise<number | null> {
  return app.evaluate(async ({ webContents }, address) => {
    const guest = webContents
      .getAllWebContents()
      .find((c) => c.getType() === 'webview' && c.getURL() === address);
    return guest ? ((await guest.executeJavaScript('window.__schemeChanges')) as number) : null;
  }, url);
}

function agentConnectedAt(app: ElectronApplication, url: string): Promise<boolean> {
  return app.evaluate(({ webContents }, address) => {
    const guest = webContents
      .getAllWebContents()
      .find((c) => c.getType() === 'webview' && c.getURL() === address);
    const { driver } = (globalThis as unknown as MainGlobals).__consolaTest.browserAgent;
    return !!guest && driver.isConnected(guest);
  }, url);
}

/**
 * An agent connects to the tab's page and reads it, then lets go of it, as its
 * browser tools do: its connection is a session of its own on the page,
 * through main's attachment, which outlives it. The page's colour scheme never
 * changes meanwhile, not even for a moment: the agent's session sets none, and
 * its end lifts nothing of main's.
 */
async function agentReadsAndLetsGo(app: ElectronApplication, tabId: string, url: string) {
  const changes = await schemeChangesAt(app, url);
  const title = await app.evaluate(async (_electron, id) => {
    const { driver } = (globalThis as unknown as MainGlobals).__consolaTest.browserAgent;
    return (await driver.snapshot(id, {})).title;
  }, tabId);
  expect(title).toBe('Scheme');
  expect(await agentConnectedAt(app, url)).toBe(true);
  await app.evaluate((_electron, id) => {
    const { driver } = (globalThis as unknown as MainGlobals).__consolaTest.browserAgent;
    driver.disconnect(id, 'The test let go of the page.');
  }, tabId);
  await expect.poll(() => agentConnectedAt(app, url)).toBe(false);
  expect(
    await app.evaluate(({ webContents }, address) => {
      const guest = webContents
        .getAllWebContents()
        .find((c) => c.getType() === 'webview' && c.getURL() === address);
      return guest?.debugger.isAttached();
    }, url),
  ).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(await schemeChangesAt(app, url)).toBe(changes);
}

test.describe('a new browser tab’s defaults', () => {
  let app: ElectronApplication;
  let page: Page;
  let root: string;
  let userDataDir: string | undefined;
  let sessionId: string;

  /** Launches the app, Playwright telling pages `colorScheme`, with one session. */
  async function start(colorScheme?: 'light' | 'dark'): Promise<void> {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-browser-defaults-'));
    ({ app, page, userDataDir } = await launchElectron({ colorScheme }));
    sessionId = await seed(page, root);
  }

  test.afterEach(async () => {
    if (!userDataDir) return;
    await app.close();
    removeProfile(userDataDir);
    userDataDir = undefined;
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('a new tab opens at the default zoom, and two tabs on one site keep their own', async () => {
    await start();
    await chooseInSettings(page, 'Default browser zoom', '150%');
    await showBrowser(page);
    const a = fixtures.url('/a.html');
    await typeAddress(page, `${fixtures.host}/a.html`);
    await expect.poll(async () => (await zoomAt(app, a))?.factor).toBe(1.5);
    const first = await zoomAt(app, a);

    // A second tab on the same site opens at the default too.
    const b = fixtures.url('/b.html');
    await newTab(page, `${fixtures.host}/b.html`);
    await expect.poll(async () => (await zoomAt(app, b))?.factor).toBe(1.5);

    // Zooming it changes it alone: the first tab, hidden behind it, keeps its zoom.
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Zoom out' }).click();
    await expect(page.getByTestId('browser-zoom-level')).toHaveText('125%');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await zoomAt(app, b))?.factor).toBe(1.25);
    expect((await zoomAt(app, a))?.factor).toBe(1.5);
    // What each page renders with says the same: its ratio follows its own zoom.
    const second = await zoomAt(app, b);
    expect(first && second && second.ratio / first.ratio).toBeCloseTo(1.25 / 1.5, 2);

    // A navigation on the site keeps the tab's zoom, and the other's.
    const c = fixtures.url('/c.html');
    await typeAddress(page, `${fixtures.host}/c.html`);
    await expect.poll(async () => (await zoomAt(app, c))?.factor).toBe(1.25);
    expect((await zoomAt(app, a))?.factor).toBe(1.5);
    expect((await tabsOf(page, sessionId)).map((tab) => tab.zoom)).toEqual([1.5, 1.25]);

    // The window's zoom (View › Zoom In) leaves each tab at its own.
    if (process.platform === 'darwin') {
      await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById('app-zoom-in')?.click(),
      );
      await expect
        .poll(() =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]?.webContents.getZoomLevel(),
          ),
        )
        .toBe(0.5);
      await expect.poll(async () => (await zoomAt(app, c))?.factor).toBe(1.25);
      expect((await zoomAt(app, a))?.factor).toBe(1.5);
      const kept = await page.evaluate(
        async () => (await window.preferencesAPI.get()).appZoomLevel,
      );
      expect(kept).toBe(0.5);
      await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById('app-zoom-reset')?.click(),
      );
      await expect
        .poll(() =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0]?.webContents.getZoomLevel(),
          ),
        )
        .toBe(0);
      expect((await zoomAt(app, c))?.factor).toBe(1.25);
    }

    // Tabs opened before a new default keep theirs; the next one opens at it.
    await chooseInSettings(page, 'Default browser zoom', '67%');
    expect((await zoomAt(app, c))?.factor).toBe(1.25);
    await newTab(page, `localhost:${fixtures.port}/a.html`);
    await expect
      .poll(async () => (await zoomAt(app, `http://localhost:${fixtures.port}/a.html`))?.factor)
      .toBe(0.67);
  });

  test('with Dark as the default, a new tab’s pages prefer dark, through an agent’s connection', async () => {
    // Playwright tells every page light.
    await start('light');
    await chooseInSettings(page, 'Default browser appearance', 'Dark');
    await showBrowser(page);
    const dark = fixtures.url('/scheme.html?tab=dark');
    await typeAddress(page, `${fixtures.host}/scheme.html?tab=dark`);
    await expect.poll(() => prefersDarkAt(app, dark)).toBe(true);
    const [tab] = await tabsOf(page, sessionId);
    expect(tab.appearance).toBe('dark');

    // An agent connects to the page and lets go of it; the scheme stays.
    await agentReadsAndLetsGo(app, tab.id, dark);
    await page.waitForTimeout(300);
    expect(await prefersDarkAt(app, dark)).toBe(true);

    // It keeps its scheme on another site.
    const elsewhere = `http://localhost:${fixtures.port}/scheme.html?tab=dark`;
    await typeAddress(page, `localhost:${fixtures.port}/scheme.html?tab=dark`);
    await expect.poll(() => prefersDarkAt(app, elsewhere)).toBe(true);
  });

  test('with Light as the default, a new tab’s pages prefer light, and an older tab keeps its own', async () => {
    // Playwright tells every page dark.
    await start('dark');
    await showBrowser(page);
    // A tab opened with the computer's scheme is told nothing by main.
    const before = fixtures.url('/scheme.html?tab=system');
    await typeAddress(page, `${fixtures.host}/scheme.html?tab=system`);
    await expect.poll(() => prefersDarkAt(app, before)).toBe(true);

    await chooseInSettings(page, 'Default browser appearance', 'Light');
    const light = fixtures.url('/scheme.html?tab=light');
    await newTab(page, `${fixtures.host}/scheme.html?tab=light`);
    await expect.poll(() => prefersDarkAt(app, light)).toBe(false);
    const tabs = await tabsOf(page, sessionId);
    expect(tabs.map((tab) => tab.appearance)).toEqual(['system', 'light']);
    // The older tab, opened before Light, keeps the scheme it opened with.
    expect(await prefersDarkAt(app, before)).toBe(true);

    // An agent connects to the page and lets go of it; the scheme stays.
    await agentReadsAndLetsGo(app, tabs[1].id, light);
    await page.waitForTimeout(300);
    expect(await prefersDarkAt(app, light)).toBe(false);
  });
});
