import { expect, test } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchElectron, removeProfile, settingsChord } from './helpers/electron';
import { startFixtureServer } from './helpers/fixtureServer';
import type { FixtureServer } from './helpers/fixtureServer';

/**
 * Links clicked in a session's terminal, by Settings' "Open links in". A real
 * click on a link printed in the session's shell goes through xterm's own link
 * provider and the app's `openTerminalLink`, so the keys held are the ones the
 * browser gives xterm. The system browser is never opened: main's
 * `shell.openExternal` is replaced with a recorder before any click.
 */

let fixtures: FixtureServer;

test.beforeAll(async () => {
  fixtures = await startFixtureServer();
});

test.afterAll(async () => {
  await fixtures.close();
});

const panel = (page: Page) => page.getByTestId('browser-panel');

async function seed(page: Page, root: string): Promise<{ workspaceId: string; sessionId: string }> {
  const stub = path.join(root, 'agent.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf "Agent ready\\n"\nexec sleep 300\n', { mode: 0o755 });
  return page.evaluate(
    async ({ root, stub }) => {
      await window.harnessStateAPI.addHarness({
        id: 'links-test',
        driverId: 'claude',
        name: 'Stub',
        binaryPath: stub,
        accentColor: '#555555',
      });
      const workspace = await window.workspaceAPI.createWorkspace(
        'Links',
        root,
        false,
        'links-test',
      );
      const session = await window.workspaceAPI.createSession(workspace.id, {
        name: 'Links session',
        nameIsUserSet: true,
        workspaceId: workspace.id,
        instanceId: 'links-a',
        harnessId: 'links-test',
        scopeId: workspace.scopes[0].id,
      });
      return { workspaceId: workspace.id, sessionId: session!.id };
    },
    { root, stub },
  );
}

/** Replace the OS-browser hand-off in main with a recorder. */
async function recordSystemOpens(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __systemOpens?: string[] }).__systemOpens = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
}

function systemOpens(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => [
    ...((globalThis as { __systemOpens?: string[] }).__systemOpens ?? []),
  ]);
}

/** The addresses of the session's browser tabs, as main holds them. */
async function tabUrls(page: Page, sessionId: string): Promise<string[]> {
  const { tabs } = await page.evaluate((id) => window.browserAPI.get(id), sessionId);
  return tabs.map((tab) => tab.url);
}

/** Choose "Consola" under Settings › Browser links › Open links in, as the person does. */
async function chooseConsolaForLinks(page: Page): Promise<void> {
  await page.keyboard.press(settingsChord());
  const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
  await modal
    .getByRole('group', { name: 'App', exact: true })
    .getByRole('button', { name: 'Browser links', exact: true })
    .click();
  const list = modal.getByRole('combobox', { name: 'Open links in' });
  const reset = modal.getByRole('button', { name: 'Reset link target to default' });
  await expect(list).toHaveValue('system');
  await expect(list.locator('option:checked')).toHaveText('Your default browser');
  await expect(reset).toHaveCount(0);
  await list.selectOption({ label: 'Consola' });
  await expect(list).toHaveValue('consola');
  await expect(reset).toBeVisible();
  await modal.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(modal).toBeHidden();
}

/**
 * Prints `url` in the session's shell, and answers the shell. The URL is
 * assembled by printf, in two quoted halves, so the echoed command line never
 * holds it whole and only the printed line is a link.
 */
async function printInShell(page: Page, url: string): Promise<Locator> {
  const shell = page.getByTestId('session-shell');
  const at = url.indexOf('//') + 2;
  await shell
    .locator('textarea')
    .pressSequentially(`printf '%s%s\\n' '${url.slice(0, at)}' '${url.slice(at)}'`);
  await page.keyboard.press('Enter');
  return shell;
}

/** Print `url` in the session's shell and return the row that shows it. */
async function printLink(page: Page, url: string): Promise<Locator> {
  const shell = await printInShell(page, url);
  const row = shell.locator('.xterm-rows > div').filter({ hasText: url }).last();
  await expect(row).toBeVisible();
  return row;
}

/**
 * Print `url`, long enough to wrap across rows, and return the first row it
 * fills. Only the printed line starts with the address itself.
 */
async function printWrappedLink(page: Page, url: string): Promise<Locator> {
  const shell = await printInShell(page, url);
  // Its scheme, host and port, which fit on the first row and are where no
  // other row starts.
  const at = url.indexOf('//') + 2;
  const start = url.slice(0, url.indexOf('/', at) + 1).replace(/[.?]/g, String.raw`\$&`);
  const first = shell
    .locator('.xterm-rows > div')
    .filter({ hasText: new RegExp(`^${start}`) })
    .last();
  await expect(first).toBeVisible();
  return first;
}

async function clickLink(page: Page, row: Locator, held?: 'Meta' | 'Shift'): Promise<void> {
  // The row is only the DOM renderer's text; xterm's screen layer sits over it
  // and takes the pointer, so click at the row's coordinates like a person's
  // mouse does. xterm finds a link on mouse move, so move there first.
  // Opening the browser panel narrows the terminal and xterm reflows it, so
  // wait for the row to stop moving before aiming at it.
  let previous = '';
  await expect
    .poll(async () => {
      const now = JSON.stringify(await row.boundingBox());
      const settled = now === previous;
      previous = now;
      return settled;
    })
    .toBe(true);
  const box = await row.boundingBox();
  if (!box) throw new Error('the link row has no box');
  const x = box.x + 24;
  const y = box.y + box.height / 2;
  await page.mouse.move(x - 5, y);
  await page.mouse.move(x, y);
  if (held) await page.keyboard.down(held);
  try {
    await page.mouse.down();
    await page.mouse.up();
  } finally {
    if (held) await page.keyboard.up(held);
  }
}

interface Launched {
  app: ElectronApplication;
  page: Page;
  root: string;
  userDataDir: string;
  ids: { workspaceId: string; sessionId: string };
}

/**
 * The app on a fresh profile, its window given `size` if any, with the Links
 * session open, its shell in front in the side panel's Terminal tab, and the
 * system browser replaced with a recorder.
 */
async function launchOnTheShell(size?: { width: number; height: number }): Promise<Launched> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-links-'));
  const { app, page, userDataDir } = await launchElectron();
  if (size) {
    const appWindow = await app.browserWindow(page);
    await appWindow.evaluate(
      (browserWindow, { width, height }) => browserWindow.setContentSize(width, height),
      size,
    );
  }
  const ids = await seed(page, root);
  await recordSystemOpens(app);
  await page
    .getByRole('navigation', { name: 'Workspaces', exact: true })
    .getByRole('button', { name: /Links/ })
    .click();
  await page.locator('.session-nav-item').filter({ hasText: 'Links session' }).click();
  await page.locator('[data-conversation-terminal] .terminal-surface textarea').focus();
  await page.keyboard.press('Control+Backquote');
  await expect(page.getByTestId('session-shell')).toBeVisible();
  await expect(page.locator('.shell-directory')).toBeVisible();
  return { app, page, root, userDataDir, ids };
}

async function closeAndClean({ app, root, userDataDir }: Launched): Promise<void> {
  await app.close();
  removeProfile(userDataDir);
  fs.rmSync(root, { recursive: true, force: true });
}

test.describe('terminal links and the session browser', () => {
  let launched: Launched;
  let app: ElectronApplication;
  let page: Page;
  let ids: Launched['ids'];

  test.beforeEach(async () => {
    // The shell is the side panel's Terminal tab, a narrower column than the
    // conversation's. A wider window keeps each printed link on one row,
    // which `printLink` finds it by.
    launched = await launchOnTheShell({ width: 1400, height: 800 });
    ({ app, page, ids } = launched);
  });

  test.afterEach(async () => {
    await closeAndClean(launched);
  });

  test('by default a link opens in the default browser, local or not', async () => {
    const local = fixtures.url('/a.html');
    const row = await printLink(page, local);
    await clickLink(page, row);
    await expect.poll(() => systemOpens(app)).toEqual([local]);

    const outside = 'https://example.com/docs';
    const outsideRow = await printLink(page, outside);
    await clickLink(page, outsideRow);
    await expect.poll(() => systemOpens(app)).toEqual([local, outside]);
    await expect(panel(page)).toHaveCount(0);
    expect(await tabUrls(page, ids.sessionId)).toEqual([]);
  });

  test('once links open in Consola, a click opens the session browser, local or not, and ⌘ or Shift sends it to the default browser', async () => {
    await chooseConsolaForLinks(page);

    const local = fixtures.url('/b.html');
    const row = await printLink(page, local);
    await clickLink(page, row);
    await expect(panel(page)).toBeVisible();
    await expect.poll(() => tabUrls(page, ids.sessionId)).toEqual([local]);
    expect(await systemOpens(app)).toEqual([]);
    // The Browser tab took the shell's place in its group: bring the shell back.
    await page.getByRole('tab', { name: 'Terminal', exact: true }).click();
    await expect(page.getByTestId('session-shell')).toBeVisible();

    // ⌘ or Shift sends the link to the default browser, for that click only.
    await clickLink(page, row, 'Meta');
    await expect.poll(() => systemOpens(app)).toEqual([local]);
    await clickLink(page, row, 'Shift');
    await expect.poll(() => systemOpens(app)).toEqual([local, local]);
    expect(await tabUrls(page, ids.sessionId)).toEqual([local]);

    // An address that is not on this machine follows the same choice.
    const outside = 'https://example.com/docs';
    const outsideRow = await printLink(page, outside);
    await clickLink(page, outsideRow, 'Meta');
    await expect.poll(() => systemOpens(app)).toEqual([local, local, outside]);
    await clickLink(page, outsideRow);
    await expect.poll(() => tabUrls(page, ids.sessionId)).toEqual([local, outside]);
    expect(await systemOpens(app)).toEqual([local, local, outside]);
  });
});

test.describe('a terminal link at the window’s default width', () => {
  let launched: Launched;
  let app: ElectronApplication;
  let page: Page;
  let ids: Launched['ids'];

  test.beforeEach(async () => {
    launched = await launchOnTheShell();
    ({ app, page, ids } = launched);
  });

  test.afterEach(async () => {
    await closeAndClean(launched);
  });

  test('a link wrapped across rows of the Terminal tab opens whole in the session browser', async () => {
    // Links open in Consola, as the person can choose in Settings (the test above does).
    await page.evaluate(() => window.preferencesAPI.setLinkTarget('consola'));
    const local = fixtures.url(`/a.html?wrapped=${'x'.repeat(60)}`);
    const first = await printWrappedLink(page, local);
    // It does wrap: its first row holds only the start of it.
    const shown = ((await first.textContent()) ?? '').replace(/\u00a0/g, ' ').trim();
    expect(shown.length).toBeLessThan(local.length);
    expect(local.startsWith(shown)).toBe(true);

    await clickLink(page, first);
    await expect(panel(page)).toBeVisible();
    await expect.poll(() => tabUrls(page, ids.sessionId)).toEqual([local]);
    expect(await systemOpens(app)).toEqual([]);
  });
});
