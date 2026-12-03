import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfileDir, launchElectron, removeProfile } from './helpers/electron';

/**
 * A conversation's subagents, in the real app over the real machine host on a replay
 * (`tests/fixtures/machine-host-replay.cjs`, the `subagent` fixture, paced): a turn starts two
 * Claude subagents, which are one row of the conversation and a row each of the info panel. One
 * opened takes the conversation's place, with its own work, and the header says where the person
 * is. It stays open across a tab switch, and the way back finds the conversation as it was left:
 * the keyboard on the group's row, and the draft in the composer.
 */

const REPLAY = path.resolve(__dirname, '../fixtures/machine-host-replay.cjs');
/** The fixture's message (`@consola/host`'s `subagent` replay). */
const MESSAGE = 'Spawn 2 subagents, one to read package.json and one to read tsconfig.json';
const DRAFT = 'And then the lockfile';

/** A `claude` that says its version, as the host's probes ask, and fails anything else. */
const FAKE_CLAUDE = [
  '#!/bin/sh',
  '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
  'exit 1',
  '',
].join('\n');

const pane = (page: Page) => page.locator('[data-conversation-pane]');
const composerOf = (page: Page) => pane(page).locator('.cui-composer textarea');
const sessionRow = (page: Page, name: string) =>
  page.locator('.session-nav-item').filter({ hasText: name });
const header = (page: Page) => page.locator('.workspace-view-title');
const section = (page: Page) => page.locator('.info-section[data-section="subagents"]');
const group = (page: Page) => pane(page).getByRole('button', { name: '2 subagents', exact: true });

/** The app on the replay, with two conversations in one workspace, the first of them shown. */
async function openedOnReplay(
  root: string,
  userDataDir: string,
): Promise<{ app: ElectronApplication; page: Page }> {
  const folder = path.join(root, 'catalog-portal');
  fs.mkdirSync(folder);
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });
  const { app, page } = await launchElectron({
    userDataDir,
    env: {
      CONSOLA_TEST_MACHINE_HOST: REPLAY,
      CONSOLA_E2E_NODE: process.execPath,
      CONSOLA_E2E_REPLAY: 'subagent',
      CONSOLA_TEST_REPLAY_PACE_MS: '500',
    },
  });
  await page.evaluate(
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
      for (const name of ['Read the settings', 'Catalog follow-up']) {
        await window.workspaceAPI.createSession(workspace.id, {
          name,
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: name,
          harnessId: 'sprocket',
          model: 'claude-sonnet-4-6',
          scopeId: workspace.scopes[0].id,
        });
      }
    },
    { folder, stub },
  );
  await page
    .getByRole('navigation', { name: 'Workspaces', exact: true })
    .getByRole('button', { name: /Sprocket/ })
    .click();
  await sessionRow(page, 'Read the settings').click();
  await pane(page)
    .getByRole('button', { name: /Load the folder/ })
    .click({ timeout: 90_000 });
  await expect(composerOf(page)).toBeVisible({ timeout: 90_000 });
  await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
  return { app, page };
}

test('a subagent opens in the conversation’s place, and the way back finds it as it was', async () => {
  test.setTimeout(240_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-subagents-'));
  const userDataDir = createProfileDir();
  const { app, page } = await openedOnReplay(root, userDataDir);
  try {
    // With none yet, the info panel says nothing of subagents.
    await expect(page.locator('.info-section[data-section="environment"]')).toBeVisible();
    await expect(section(page)).toHaveCount(0);

    await composerOf(page).fill(MESSAGE);
    await composerOf(page).press('Enter');

    // Two at work: one row of the conversation, in words.
    await expect(group(page)).toBeVisible({ timeout: 60_000 });
    await expect(group(page)).toHaveAttribute('aria-description', /working/);
    await expect(section(page)).toBeVisible();
    await expect(section(page).locator('.info-row')).toHaveCount(2);
    await expect(
      section(page).getByRole('button', { name: /^Subagents · \d running$/ }),
    ).toBeVisible();
    // The keyboard is still the person's, in the composer.
    await expect(composerOf(page)).toBeFocused();
    // Opened while the turn runs, the group keeps the turn open around it once it ends.
    await group(page).click();
    await expect(pane(page).getByRole('button', { name: /^Open Read / })).toHaveCount(2);

    // Both done, as the row and the info panel say it.
    await expect(group(page)).toHaveAttribute('aria-description', '2 done', { timeout: 60_000 });
    await expect(section(page).locator('.info-section-note')).toHaveCount(0);
    const panelRow = section(page).getByRole('button', { name: 'Open Read package.json' });
    await expect(panelRow).toHaveAttribute('aria-description', 'Done');

    // Opened from its row of the group, it takes the conversation's place, with its own work and
    // nothing to write in.
    await composerOf(page).fill(DRAFT);
    await pane(page).getByRole('button', { name: 'Open Read package.json' }).click();
    const view = pane(page).locator('.cui-agent-view');
    await expect(view).toBeVisible();
    await expect(pane(page).locator('textarea')).toHaveCount(0);
    await expect(view.locator('.cui-agent-task-line')).toContainText('Read package.json');
    await expect(view.locator('.cui-agent-bar-status')).toContainText('Done in');
    await expect(view.getByRole('button', { name: /^Worked for/ })).toBeVisible();
    await expect(group(page)).toHaveCount(0);
    // The way back has the keyboard, since the person opened it.
    await expect(view.getByRole('button', { name: /Subagent of/ })).toBeFocused();

    // The header says where the person is, and the info panel what it came from.
    await expect(header(page).locator('[aria-current="page"]')).toHaveText('Read package.json');
    await expect(header(page).getByRole('button', { name: 'Read the settings' })).toBeVisible();
    await expect(
      section(page).getByRole('button', { name: 'Back to Read the settings' }),
    ).toBeVisible();

    // Another session's header and info panel know nothing of it, and it is still open on return.
    await sessionRow(page, 'Catalog follow-up').click();
    await expect(composerOf(page)).toBeVisible({ timeout: 60_000 });
    await expect(header(page).locator('.workspace-view-session')).toHaveText('Catalog follow-up');
    await expect(header(page).locator('.workspace-view-subagent')).toHaveCount(0);
    await expect(section(page)).toHaveCount(0);
    await sessionRow(page, 'Read the settings').click();
    await expect(view).toBeVisible();
    await expect(header(page).locator('[aria-current="page"]')).toHaveText('Read package.json');
    // Shown again, it takes the keyboard, as the pane's composer does: to its list.
    await expect(view.locator('.cui-timeline')).toBeFocused();

    // Back: the row it was opened from has the keyboard, and the composer its draft.
    await view.getByRole('button', { name: 'Open parent' }).click();
    await expect(view).toHaveCount(0);
    const row = pane(page).getByRole('button', { name: 'Open Read package.json' });
    await expect(row).toBeFocused();
    await expect(composerOf(page)).toHaveValue(DRAFT);
    await expect(header(page).locator('.workspace-view-subagent')).toHaveCount(0);

    // From the info panel, and back by the session's name in the header.
    await section(page).getByRole('button', { name: 'Open Read tsconfig.json' }).click();
    await expect(header(page).locator('[aria-current="page"]')).toHaveText('Read tsconfig.json');
    await header(page).getByRole('button', { name: 'Read the settings' }).click();
    await expect(view).toHaveCount(0);
    await expect(pane(page).getByRole('button', { name: 'Open Read tsconfig.json' })).toBeFocused();

    // A double-click on the panel's first subagent opens it: its second press is not the parent's,
    // which takes that row's place.
    await section(page).getByRole('button', { name: 'Open Read package.json' }).dblclick();
    await expect(section(page).getByRole('button', { name: /^Back to/ })).toBeVisible();
    await page.waitForTimeout(400);
    await expect(view).toBeVisible();
    // Nor is the parent's the subagent's, on the way back.
    await section(page)
      .getByRole('button', { name: /^Back to/ })
      .dblclick();
    await page.waitForTimeout(400);
    await expect(view).toHaveCount(0);
    // And a double-click on the header's way back renames nothing, not even for a moment.
    await section(page).getByRole('button', { name: 'Open Read package.json' }).click();
    await page.evaluate(() => {
      const seen = window as unknown as { renamed: boolean };
      seen.renamed = false;
      new MutationObserver(() => {
        if (document.querySelector('.session-header-rename-input')) seen.renamed = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
    await header(page).getByRole('button', { name: 'Read the settings' }).dblclick();
    await page.waitForTimeout(400);
    await expect(view).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { renamed: boolean }).renamed)).toBe(
      false,
    );

    // A key held down opens once, and goes back once, whatever takes the keyboard meanwhile.
    const hold = async (key: string) => {
      for (let press = 0; press < 5; press += 1) {
        await page.keyboard.down(key);
        await page.waitForTimeout(60);
      }
      await page.keyboard.up(key);
    };
    await section(page).getByRole('button', { name: 'Open Read package.json' }).focus();
    await hold('Enter');
    await expect(view).toBeVisible();
    await hold('Enter');
    await expect(view).toHaveCount(0);
    await pane(page).getByRole('button', { name: 'Open Read package.json' }).focus();
    await hold('Enter');
    await expect(view).toBeVisible();
    await header(page).getByRole('button', { name: 'Read the settings' }).focus();
    await hold('Enter');
    await expect(view).toHaveCount(0);
    await expect(composerOf(page)).toHaveValue(DRAFT);

    // The session's name is renamed where it stands, as before.
    await header(page).locator('.workspace-view-session').dblclick();
    await expect(page.getByRole('textbox', { name: 'Session name' })).toBeFocused();
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
