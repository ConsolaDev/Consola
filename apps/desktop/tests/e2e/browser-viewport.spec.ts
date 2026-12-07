import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeAgentWorkspace, launchAgentWorkspace } from './helpers/agentWorkspace';
import type { AgentWorkspace } from './helpers/agentWorkspace';
import { showBrowser } from './helpers/browserTab';
import { launchElectron, removeProfile, settingsChord } from './helpers/electron';
import { startFixtureServer } from './helpers/fixtureServer';
import type { FixtureServer } from './helpers/fixtureServer';
import { connectAgent } from './helpers/sessionMcp';
import type { AgentClient } from './helpers/sessionMcp';
import { openTab, UNTRUSTED_NOTE } from './helpers/toolAnswers';

/**
 * A tab's viewport and the device toolbar, in the real app: the page itself
 * is laid out at the size chosen (its own `innerWidth` and `innerHeight`),
 * scaled to fit the panel where it is, with no reload, as t3code's in-app
 * browser does. A page is a `<webview>` guest Playwright cannot see, so what
 * it reads is asked of main, which runs a line in it.
 */

let fixtures: FixtureServer;

test.beforeAll(async () => {
  fixtures = await startFixtureServer();
});

test.afterAll(async () => {
  await fixtures.close();
});

/** One workspace with one session, on a stub harness that never prompts. */
async function seed(page: Page, root: string): Promise<string> {
  const stub = path.join(root, 'agent.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf "Agent ready\\n"\nexec sleep 300\n', { mode: 0o755 });
  const sessionId = await page.evaluate(
    async ({ root, stub }) => {
      await window.harnessStateAPI.addHarness({
        id: 'viewport-test',
        driverId: 'claude',
        name: 'Stub',
        binaryPath: stub,
        accentColor: '#555555',
      });
      const workspace = await window.workspaceAPI.createWorkspace(
        'Viewport',
        root,
        false,
        'viewport-test',
      );
      const session = await window.workspaceAPI.createSession(workspace.id, {
        name: 'Viewport session',
        nameIsUserSet: true,
        workspaceId: workspace.id,
        instanceId: 'browser-viewport',
        harnessId: 'viewport-test',
        scopeId: workspace.scopes[0].id,
      });
      return session!.id;
    },
    { root, stub },
  );
  await page
    .getByRole('navigation', { name: 'Workspaces', exact: true })
    .getByRole('button', { name: /Viewport/ })
    .click();
  await page.locator('.session-nav-item').filter({ hasText: 'Viewport session' }).click();
  return sessionId;
}

const address = (page: Page) => page.getByRole('textbox', { name: 'Address' });
const deviceToolbar = (page: Page) => page.getByRole('toolbar', { name: 'Browser device toolbar' });
const preset = (page: Page) => page.getByRole('combobox', { name: 'Browser device preset' });
const filesChord = process.platform === 'darwin' ? 'Meta+Shift+KeyE' : 'Control+Shift+KeyE';

async function typeAddress(page: Page, text: string): Promise<void> {
  await address(page).click();
  await address(page).fill(text);
  await address(page).press('Enter');
}

/** Runs `script` in the page at `url`, from main; null while there is no such page. */
function inPage<T>(app: ElectronApplication, url: string, script: string): Promise<T | null> {
  return app.evaluate(
    async ({ webContents }, { url, script }) => {
      const guest = webContents
        .getAllWebContents()
        .find((contents) => contents.getType() === 'webview' && contents.getURL() === url);
      return guest ? ((await guest.executeJavaScript(script)) as never) : null;
    },
    { url, script },
  );
}

/** The page's own viewport, as it lays itself out. */
function pageSize(app: ElectronApplication, url: string): Promise<[number, number] | null> {
  return inPage<[number, number]>(app, url, '[innerWidth, innerHeight]');
}

/** The slot the page is drawn over, rounded as the page's own viewport is. */
async function slotSize(page: Page): Promise<[number, number]> {
  const box = await page.getByTestId('browser-slot').boundingBox();
  if (!box) throw new Error('No browser slot on screen.');
  return [Math.round(box.width), Math.round(box.height)];
}

/** The session's tabs' viewports, as main keeps them. */
async function storedViewports(page: Page, sessionId: string): Promise<unknown[]> {
  const { tabs } = await page.evaluate((id) => window.browserAPI.get(id), sessionId);
  return tabs.map((tab) => tab.viewport ?? null);
}

test.describe('browser viewport', () => {
  let app: ElectronApplication;
  let page: Page;
  let root: string;
  let userDataDir: string;
  let sessionId: string;

  test.beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-browser-viewport-'));
    ({ app, page, userDataDir } = await launchElectron());
    sessionId = await seed(page, root);
  });

  test.afterEach(async () => {
    await app.close();
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('a device sizes the page itself, rotates it, and × fills the panel again, in place', async () => {
    const url = fixtures.url('/a.html');
    await showBrowser(page);
    await typeAddress(page, `${fixtures.host}/a.html`);
    await expect.poll(() => pageSize(app, url)).not.toBeNull();
    // Filling the panel, the page is as large as the slot.
    const [slotWidth, slotHeight] = await slotSize(page);
    await expect.poll(async () => (await pageSize(app, url))?.[0]).toBe(slotWidth);
    expect((await pageSize(app, url))?.[1]).toBe(slotHeight);
    await expect(deviceToolbar(page)).toHaveCount(0);
    // A mark only this load of the page holds: a reload, or a new element, loses it.
    await inPage(app, url, 'window.__sameLoad = true');

    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Show device toolbar' }).click();
    await expect(deviceToolbar(page)).toBeVisible();

    await preset(page).selectOption({ label: 'iPhone SE' });
    await expect.poll(() => pageSize(app, url)).toEqual([375, 667]);
    expect(await storedViewports(page, sessionId)).toEqual([
      { kind: 'preset', width: 375, height: 667, presetId: 'iphone-se' },
    ]);
    // Taller than the slot, so it is drawn scaled down to fit.
    const frame = page.locator('.browser-page[data-viewport="sized"] .browser-page-frame');
    await expect(frame).toBeVisible();
    const drawn = await frame.boundingBox();
    expect(drawn?.height).toBeLessThanOrEqual(slotHeight);

    await page.getByRole('button', { name: 'Rotate viewport' }).click();
    await expect.poll(() => pageSize(app, url)).toEqual([667, 375]);
    await expect(page.getByRole('spinbutton', { name: 'Viewport width' })).toHaveValue('667');

    // Switching side panel tabs hides the page and brings it back: the same
    // page, at the same size, never reloaded.
    await page.keyboard.press(filesChord);
    await expect(page.getByTestId('browser-panel')).toHaveCount(0);
    await page
      .getByRole('tablist', { name: 'Side panel tabs' })
      .getByRole('tab', { name: 'Browser', exact: true })
      .click();
    await expect(deviceToolbar(page)).toBeVisible();
    await expect.poll(() => pageSize(app, url)).toEqual([667, 375]);
    expect(await inPage(app, url, 'window.__sameLoad === true')).toBe(true);

    await page.getByRole('button', { name: 'Close device toolbar' }).click();
    await expect(deviceToolbar(page)).toHaveCount(0);
    const [filledWidth, filledHeight] = await slotSize(page);
    await expect.poll(async () => (await pageSize(app, url))?.[0]).toBe(filledWidth);
    expect((await pageSize(app, url))?.[1]).toBe(filledHeight);
    expect(await storedViewports(page, sessionId)).toEqual([null]);

    // Every size was drawn in place: one load of the page all along.
    expect(await inPage(app, url, 'window.__sameLoad === true')).toBe(true);
    expect(fixtures.hits('/a.html')).toBe(1);
  });

  test('a zoomed sized page still lays out at its viewport, its element grown by the zoom, as t3’s', async () => {
    const url = fixtures.url('/a.html');
    await showBrowser(page);
    await typeAddress(page, `${fixtures.host}/a.html`);
    await expect.poll(() => pageSize(app, url)).not.toBeNull();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Show device toolbar' }).click();
    await preset(page).selectOption({ label: 'iPhone SE' });
    await expect.poll(() => pageSize(app, url)).toEqual([375, 667]);

    // The element's own width in the window's pixels, before it is scaled to fit.
    const webview = page.locator('.browser-page[data-viewport="sized"] .browser-page-webview');
    const elementWidth = () =>
      webview.evaluate((element) => Number.parseFloat(getComputedStyle(element).width));
    const windowZoom = await page.evaluate(() => window.browserAPI.windowZoomFactor());
    await expect.poll(elementWidth).toBeCloseTo(375 / windowZoom, 1);

    // 100% → 110% → 125% → 150%, the tab's own zoom.
    await page.getByRole('button', { name: 'More', exact: true }).click();
    const zoomIn = page.getByRole('menuitem', { name: 'Zoom in' });
    await zoomIn.click();
    await expect(page.getByTestId('browser-zoom-level')).toHaveText('110%');
    await zoomIn.click();
    await expect(page.getByTestId('browser-zoom-level')).toHaveText('125%');
    await zoomIn.click();
    await expect(page.getByTestId('browser-zoom-level')).toHaveText('150%');
    await page.keyboard.press('Escape');

    // The page still lays itself out at the device's size; its element is half
    // as large again, so it does, and it is then scaled to fit as before.
    await expect.poll(elementWidth).toBeCloseTo((375 * 1.5) / windowZoom, 1);
    await expect.poll(() => pageSize(app, url)).toEqual([375, 667]);
    expect(fixtures.hits('/a.html')).toBe(1);
  });

  test('a default chosen in Settings sizes a new tab', async () => {
    await page.keyboard.press(settingsChord());
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await modal
      .getByRole('group', { name: 'App', exact: true })
      .getByRole('button', { name: 'Browser', exact: true })
      .click();
    // What a new tab starts with is folded under Advanced.
    await modal.getByRole('button', { name: 'Advanced', exact: true }).click();
    const list = modal.getByRole('combobox', { name: 'Default browser viewport' });
    await expect(list.locator('option:checked')).toHaveText('Fill panel');
    await list.selectOption({ label: 'Pixel 7' });
    await expect(modal.getByRole('spinbutton', { name: 'Default viewport width' })).toHaveValue(
      '412',
    );
    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(modal).toBeHidden();

    const url = fixtures.url('/b.html');
    await showBrowser(page);
    await typeAddress(page, `${fixtures.host}/b.html`);
    await expect(deviceToolbar(page)).toBeVisible();
    await expect(preset(page).locator('option:checked')).toHaveText('Pixel 7');
    await expect.poll(() => pageSize(app, url)).toEqual([412, 915]);
    expect(await storedViewports(page, sessionId)).toEqual([
      { kind: 'preset', width: 412, height: 915, presetId: 'pixel-7' },
    ]);
  });
});

/** A PNG's width and height, from its header. */
function pngSize(base64: string): [number, number] {
  const png = Buffer.from(base64, 'base64');
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

test.describe('an agent on a sized tab', () => {
  let workspace: AgentWorkspace | undefined;
  let agent: AgentClient | undefined;

  test.afterEach(async () => {
    await agent?.close();
    await closeAgentWorkspace(workspace);
  });

  test('opens its tab at the default size, reads the page at it, and its screenshot is that size', async () => {
    workspace = await launchAgentWorkspace('Agent viewport', ['Sized agent']);
    const se = { kind: 'preset', width: 375, height: 667, presetId: 'iphone-se' } as const;
    await workspace.page.evaluate(
      (viewport) => window.preferencesAPI.setBrowserDefaultViewport(viewport),
      se,
    );
    agent = await connectAgent(workspace.app, workspace.sessions['Sized agent']);

    const tabId = await openTab(agent, fixtures.url('/c.html'));
    expect(await storedViewports(workspace.page, workspace.sessions['Sized agent'])).toEqual([se]);

    const read = await agent.call('consola_browser_evaluate', {
      tabId,
      expression: '`${innerWidth}x${innerHeight}`',
    });
    expect(read.text).toBe(`${UNTRUSTED_NOTE}\n\n"375x667"`);

    const shot = await agent.call('consola_browser_snapshot', { tabId, screenshot: true });
    expect(shot.isError, shot.text).toBe(false);
    const image = shot.content.find((block) => block.type === 'image');
    expect(image?.data).toBeTruthy();
    expect(pngSize(image?.data ?? '')).toEqual([375, 667]);
  });
});
