import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfileDir, launchElectron, removeProfile } from './helpers/electron';

/**
 * `/side` in a conversation (CON-262), in the real app over the real machine host on a replay
 * (`tests/fixtures/machine-host-replay.cjs`, as `conversation.spec.ts` runs it): the text after
 * `/side` starts a side chat on the host, the side panel's Side chats tab comes forward on it with
 * the side chat's message, the conversation itself is unchanged, and the keyboard stays in its
 * composer. The replay holds no side chat's turn, so what the side chat's turn does is not looked
 * at: only that it holds the message and that the conversation does not.
 */

const REPLAY = path.resolve(__dirname, '../fixtures/machine-host-replay.cjs');
const QUESTION = 'Which file holds the parser?';

/** A `claude` that says its version, as the host's probes ask, and fails anything else. */
const FAKE_CLAUDE = [
  '#!/bin/sh',
  '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
  'exit 1',
  '',
].join('\n');

const pane = (page: Page) => page.locator('[data-conversation-pane]');
const sideChats = (page: Page) => page.locator('[data-side-chats-pane]');

test('/side starts a side chat shown in the side panel, and leaves the conversation as it was', async () => {
  test.setTimeout(240_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-side-chats-'));
  const folder = path.join(root, 'catalog-portal');
  fs.mkdirSync(folder);
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });
  const userDataDir = createProfileDir();
  const { app, page } = await launchElectron({
    userDataDir,
    env: { CONSOLA_TEST_MACHINE_HOST: REPLAY, CONSOLA_E2E_NODE: process.execPath },
  });
  try {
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
        await window.workspaceAPI.createSession(workspace.id, {
          name: 'Parser work',
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: 'conversation-side',
          harnessId: 'sprocket',
          model: 'claude-sonnet-4-6',
          scopeId: workspace.scopes[0].id,
        });
      },
      { folder, stub },
    );
    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await page.locator('.session-nav-item').filter({ hasText: 'Parser work' }).click();

    const question = pane(page).getByRole('region', { name: /Load this folder/ });
    await expect(question).toBeVisible({ timeout: 90_000 });
    await question.getByRole('button', { name: /Load the folder/ }).click();
    const composer = pane(page).locator('.cui-composer textarea');
    await expect(composer).toBeVisible({ timeout: 90_000 });
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });

    // `/side` is offered at the message's start, as t3 offered it.
    await composer.fill('/si');
    await expect(pane(page).getByRole('option', { name: /^\/side/ })).toBeVisible({
      timeout: 30_000,
    });
    await composer.fill(`/side ${QUESTION}`);
    await composer.press('Escape');
    await composer.press('Enter');

    // The side chat opens in the side panel, holding the message.
    await expect(sideChats(page)).toBeVisible({ timeout: 60_000 });
    // One side chat, its tab named by its title (the fork's, or the one the host gave it since).
    await expect(
      sideChats(page).getByRole('tablist', { name: 'Side chats' }).getByRole('tab'),
    ).toHaveCount(1);
    await expect(sideChats(page).locator('.cui-user-message')).toContainText(QUESTION, {
      timeout: 60_000,
    });
    // The box emptied, the conversation holds nothing of it, and the keyboard stayed there.
    await expect(composer).toHaveValue('');
    await expect(pane(page).locator('.cui-user-message')).toHaveCount(0);
    await expect(composer).toBeFocused();

    // The info panel lists the side chat too, from what the window already holds. With the side
    // panel hidden, its row brings the Side chats tab back on that side chat.
    await page.getByRole('button', { name: /^Hide side panel/ }).click();
    await expect(sideChats(page)).toBeHidden();
    const section = page.locator('.info-section[data-section="side-chats"]');
    await expect(section.locator('.info-row')).toHaveCount(1, { timeout: 30_000 });
    await section.getByRole('button', { name: /Open Side chats$/ }).click();
    await expect(sideChats(page).locator('.cui-user-message')).toContainText(QUESTION, {
      timeout: 30_000,
    });
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
