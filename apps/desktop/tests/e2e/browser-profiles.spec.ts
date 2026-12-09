import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  browserProfilePartition,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from '../../src/shared/browserProfiles';
import { showBrowser } from './helpers/browserTab';
import { launchElectron, removeProfile, settingsChord } from './helpers/electron';
import { startFixtureServer } from './helpers/fixtureServer';
import type { FixtureServer } from './helpers/fixtureServer';

/**
 * Browser profiles (Settings › Browser): each keeps its own cookies, in a
 * partition of its own per workspace. A page is a `<webview>` guest Playwright
 * cannot see, so what it holds is read from main, by partition, and the
 * host's own controls are driven as a person would.
 */

let fixtures: FixtureServer;

test.beforeAll(async () => {
  fixtures = await startFixtureServer();
});

test.afterAll(async () => {
  await fixtures.close();
});

/** One workspace with one session, on a stub harness that never prompts. */
async function seed(page: Page, root: string): Promise<{ workspaceId: string; sessionId: string }> {
  const stub = path.join(root, 'agent.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf "Agent ready\\n"\nexec sleep 300\n', { mode: 0o755 });
  const ids = await page.evaluate(
    async ({ root, stub }) => {
      await window.harnessStateAPI.addHarness({
        id: 'browser-test',
        driverId: 'claude',
        name: 'Stub',
        binaryPath: stub,
        accentColor: '#555555',
      });
      const workspace = await window.workspaceAPI.createWorkspace(
        'Profiles',
        root,
        false,
        'browser-test',
      );
      const session = await window.workspaceAPI.createSession(workspace.id, {
        name: 'Profiles session',
        nameIsUserSet: true,
        workspaceId: workspace.id,
        instanceId: 'browser-profiles',
        harnessId: 'browser-test',
        scopeId: workspace.scopes[0].id,
      });
      return { workspaceId: workspace.id, sessionId: session?.id as string };
    },
    { root, stub },
  );
  await openSession(page);
  return ids;
}

async function openSession(page: Page): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Workspaces', exact: true })
    .getByRole('button', { name: /Profiles/ })
    .click();
  await page.locator('.session-nav-item').filter({ hasText: 'Profiles session' }).click();
}

const panel = (page: Page) => page.getByTestId('browser-panel');
const address = (page: Page) => page.getByRole('textbox', { name: 'Address' });
/** The badge the toolbar shows for a tab of another profile than the default. */
const badge = (page: Page) => panel(page).locator('.browser-toolbar-profile');

async function typeAddress(page: Page, text: string): Promise<void> {
  await address(page).click();
  await address(page).fill(text);
  await address(page).press('Enter');
}

/** "Open browser in a profile", beside the `+`, and the profile picked from it. */
async function openTabIn(page: Page, profileName: string): Promise<void> {
  await panel(page).getByRole('button', { name: 'Open browser in a profile' }).click();
  await page.getByRole('menuitem', { name: profileName, exact: true }).click();
}

async function newTab(page: Page): Promise<void> {
  await panel(page).getByRole('button', { name: 'New tab', exact: true }).click();
}

/** A blank profile, as "Add profile" makes one; answers its id. */
async function addProfile(page: Page): Promise<string> {
  const added = await page.evaluate(() => window.preferencesAPI.addBrowserProfile());
  if (!added) throw new Error('no profile was added');
  return added.id;
}

/** The cookies a partition holds, from main. */
function cookiesIn(app: ElectronApplication, partition: string): Promise<string[]> {
  return app.evaluate(
    ({ session }, name) =>
      session
        .fromPartition(name)
        .cookies.get({})
        .then((cookies) => cookies.map((cookie) => `${cookie.name}=${cookie.value}`)),
    partition,
  );
}

/** What `document.cookie` says in the page that lives in a partition, or null for none. */
function pageCookieIn(app: ElectronApplication, partition: string): Promise<string | null> {
  return app.evaluate(async ({ session, webContents }, name) => {
    const target = session.fromPartition(name);
    const guest = webContents
      .getAllWebContents()
      .find(
        (contents) =>
          contents.getType() === 'webview' &&
          contents.session === target &&
          contents.getURL().startsWith('http'),
      );
    return guest ? ((await guest.executeJavaScript('document.cookie')) as string) : null;
  }, partition);
}

function tabsOf(page: Page, sessionId: string) {
  return page.evaluate(async (id) => (await window.browserAPI.get(id)).tabs, sessionId);
}

async function openAppBrowserSettings(page: Page) {
  await page.keyboard.press(settingsChord());
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
  await modal
    .getByRole('group', { name: 'App', exact: true })
    .getByRole('button', { name: 'Browser', exact: true })
    .click();
  return modal;
}

test.describe('browser profiles', () => {
  let app: ElectronApplication;
  let page: Page;
  let workspaceId: string;
  let sessionId: string;
  let root: string;
  let userDataDir: string;

  test.beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-browser-profiles-'));
    ({ app, page, userDataDir } = await launchElectron());
    ({ workspaceId, sessionId } = await seed(page, root));
    await showBrowser(page);
  });

  test.afterEach(async () => {
    await app.close();
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("a profile's cookie is not seen in a Default tab of the same workspace, and its tab shows its badge", async () => {
    const profileId = await addProfile(page);
    const profilePartition = browserProfilePartition(workspaceId, profileId);
    const defaultPartition = browserProfilePartition(workspaceId, DEFAULT_BROWSER_PROFILE_ID);

    await openTabIn(page, 'New profile');
    await typeAddress(page, `${fixtures.host}/set-cookie.html`);
    await expect.poll(() => cookiesIn(app, profilePartition)).toEqual(['fixture=signed-in']);
    await expect(badge(page)).toHaveText('New profile');

    // A tab its page opens is in its profile too.
    await typeAddress(page, `${fixtures.host}/opener.html`);
    await expect.poll(() => pageCookieIn(app, profilePartition)).toBe('fixture=signed-in');
    await app.evaluate(({ session, webContents }, name) => {
      const target = session.fromPartition(name);
      const guest = webContents
        .getAllWebContents()
        .find((contents) => contents.getType() === 'webview' && contents.session === target);
      void guest?.executeJavaScript(`document.getElementById('blank-link').click()`, true);
    }, profilePartition);
    await expect
      .poll(async () => (await tabsOf(page, sessionId)).map((tab) => [tab.url, tab.profileId]))
      .toEqual([
        [fixtures.url('/opener.html'), profileId],
        [fixtures.url('/b.html'), profileId],
      ]);

    await newTab(page);
    await typeAddress(page, `${fixtures.host}/a.html`);
    await expect.poll(() => pageCookieIn(app, defaultPartition)).toBe('');
    expect(await cookiesIn(app, defaultPartition)).toEqual([]);
    // The tab in the default profile carries no badge.
    await expect(badge(page)).toHaveCount(0);
    expect((await tabsOf(page, sessionId)).at(-1)).not.toHaveProperty('profileId');
  });

  test("an Incognito tab's cookie is gone after a relaunch, and the tab does not come back", async () => {
    test.setTimeout(90_000);
    const incognito = browserProfilePartition(workspaceId, INCOGNITO_BROWSER_PROFILE_ID);
    const defaultPartition = browserProfilePartition(workspaceId, DEFAULT_BROWSER_PROFILE_ID);

    await openTabIn(page, 'Incognito');
    await typeAddress(page, `${fixtures.host}/set-cookie.html`);
    await expect.poll(() => cookiesIn(app, incognito)).toEqual(['fixture=signed-in']);
    await expect(badge(page)).toHaveText('Incognito');
    await newTab(page);
    await typeAddress(page, `${fixtures.host}/a.html`);
    await expect.poll(() => pageCookieIn(app, defaultPartition)).toBe('');

    // State is written about a second after the last change: wait for it on disk.
    const userData = await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'));
    const stateFile = path.join(userData, 'browser-state.json');
    const stored = () => (fs.existsSync(stateFile) ? fs.readFileSync(stateFile, 'utf8') : '');
    await expect.poll(stored, { timeout: 10_000 }).toContain(fixtures.url('/a.html'));
    expect(stored()).not.toContain('set-cookie');
    await app.close();

    ({ app, page } = await launchElectron({ userDataDir }));
    await openSession(page);
    await showBrowser(page);
    await expect(address(page)).toHaveValue(fixtures.url('/a.html'));
    expect((await tabsOf(page, sessionId)).map((tab) => tab.url)).toEqual([
      fixtures.url('/a.html'),
    ]);
    expect(await cookiesIn(app, incognito)).toEqual([]);
    expect(await cookiesIn(app, defaultPartition)).toEqual([]);
  });

  test('removing a profile in Settings clears its cookies and closes its tab', async () => {
    const profileId = await addProfile(page);
    const profilePartition = browserProfilePartition(workspaceId, profileId);
    await openTabIn(page, 'New profile');
    await typeAddress(page, `${fixtures.host}/set-cookie.html`);
    await expect.poll(() => cookiesIn(app, profilePartition)).toEqual(['fixture=signed-in']);

    const modal = await openAppBrowserSettings(page);
    await modal.getByRole('button', { name: 'New profile options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Remove profile and data' }).click();
    const question = page.getByRole('dialog', { name: 'Remove “New profile”?' });
    await question.getByRole('button', { name: 'Remove profile' }).click();
    await expect(question).toHaveCount(0);

    await expect.poll(() => cookiesIn(app, profilePartition)).toEqual([]);
    expect(await tabsOf(page, sessionId)).toEqual([]);
    const { browserProfiles } = await page.evaluate(() => window.preferencesAPI.get());
    expect(browserProfiles).toEqual([]);
  });

  test("clearing the workspace's browsing data clears every profile's cookies", async () => {
    const profileId = await addProfile(page);
    const profilePartition = browserProfilePartition(workspaceId, profileId);
    const defaultPartition = browserProfilePartition(workspaceId, DEFAULT_BROWSER_PROFILE_ID);
    await typeAddress(page, `${fixtures.host}/set-cookie.html`);
    await openTabIn(page, 'New profile');
    await typeAddress(page, `${fixtures.host}/set-cookie.html`);
    await expect.poll(() => cookiesIn(app, defaultPartition)).toEqual(['fixture=signed-in']);
    await expect.poll(() => cookiesIn(app, profilePartition)).toEqual(['fixture=signed-in']);

    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Clear browsing data' }).click();
    await page.getByRole('button', { name: 'Clear browsing data', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await expect.poll(() => cookiesIn(app, defaultPartition)).toEqual([]);
    await expect.poll(() => cookiesIn(app, profilePartition)).toEqual([]);
  });

  test('a new tab opens in the profile made the default in Settings', async () => {
    const modal = await openAppBrowserSettings(page);
    await modal.getByRole('button', { name: 'Add profile' }).click();
    await modal.getByRole('button', { name: 'New profile options', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Set as default' }).click();
    const preferences = () => page.evaluate(() => window.preferencesAPI.get());
    await expect
      .poll(async () => (await preferences()).browserDefaultProfileId)
      .not.toBe(DEFAULT_BROWSER_PROFILE_ID);
    const { browserProfiles, browserDefaultProfileId } = await preferences();
    expect(browserDefaultProfileId).toBe(browserProfiles[0]?.id);
    await page.keyboard.press('Escape');
    await expect(modal).toHaveCount(0);

    await newTab(page);
    await typeAddress(page, `${fixtures.host}/set-cookie.html`);
    const profilePartition = browserProfilePartition(workspaceId, browserDefaultProfileId);
    await expect.poll(() => cookiesIn(app, profilePartition)).toEqual(['fixture=signed-in']);
    expect(
      await cookiesIn(app, browserProfilePartition(workspaceId, DEFAULT_BROWSER_PROFILE_ID)),
    ).toEqual([]);
    expect((await tabsOf(page, sessionId)).map((tab) => tab.profileId)).toEqual([
      browserDefaultProfileId,
    ]);
    // In the default profile: no badge.
    await expect(badge(page)).toHaveCount(0);
  });
});
