import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfileDir, launchElectron, removeProfile } from './helpers/electron';

/**
 * The composer's picks in the real app, over the host's replay: the permissions are in sight with
 * no panel open, and a model and thinking level picked in one conversation stay while its pane is
 * away and are what the next conversation, with no messages yet, starts on.
 */
const REPLAY = path.resolve(__dirname, '../fixtures/machine-host-replay.cjs');
const FAKE_CLAUDE =
  '#!/bin/sh\n[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0\nexit 1\n';

test('a model and thinking level are remembered, and the permissions always show', async () => {
  test.setTimeout(240_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-picks-'));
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
        for (const name of ['Catalog first', 'Catalog second']) {
          await window.workspaceAPI.createSession(workspace.id, {
            name,
            nameIsUserSet: true,
            workspaceId: workspace.id,
            instanceId: name,
            harnessId: 'sprocket',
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
    const open = (name: string) =>
      page.locator('.session-nav-item').filter({ hasText: name }).click();
    const pane = page.locator('[data-conversation-pane]');
    const chip = pane.locator('.cui-model-trigger');

    await open('Catalog first');
    await pane.getByRole('button', { name: /Load the folder/ }).click({ timeout: 90_000 });
    await expect(chip).toBeVisible({ timeout: 90_000 });
    await expect(pane.getByRole('button', { name: /^Permissions: / })).toBeVisible();

    // A model other than the one the thread opened on, and a level other than its default.
    const before = await chip.getAttribute('aria-label');
    await chip.click();
    const rows = page.locator('.cui-model-row');
    const other = rows.filter({ has: page.locator('.cui-model-row-name', { hasText: 'Sonnet' }) });
    await other.first().click();
    await page.locator('.cui-model-level', { hasText: 'Low' }).click();
    await expect(chip).toHaveAttribute('aria-label', /Sonnet.*Low/);
    const picked = (await chip.getAttribute('aria-label')) ?? '';
    expect(picked).not.toBe(before);

    // The other conversation has no messages yet: it starts on the pick.
    await open('Catalog second');
    await expect(chip).toHaveAttribute('aria-label', picked, { timeout: 90_000 });
    await expect(pane.getByRole('button', { name: /^Permissions: / })).toBeVisible();

    // Another pick there is its own: the first keeps what was picked in it, its pane away since.
    await chip.click();
    await page.locator('.cui-model-level', { hasText: 'High' }).first().click();
    await expect(chip).toHaveAttribute('aria-label', /High/);
    await open('Catalog first');
    await expect(chip).toHaveAttribute('aria-label', picked);
    await page.screenshot({ path: test.info().outputPath('composer.png') });
  } finally {
    await app.close();
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
