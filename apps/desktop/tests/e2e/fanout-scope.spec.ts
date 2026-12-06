import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchElectron } from './helpers/electron';

/**
 * Which scope a fan-out starts in, and that its sessions are never hidden by
 * the scope the list was narrowed to.
 */

function makeFixture(): { containerDir: string; elsewhereDir: string; stubPath: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-fanout-scope-'));
  const containerDir = path.join(root, 'repos');
  fs.mkdirSync(path.join(containerDir, 'repo-a', '.git'), { recursive: true });
  fs.mkdirSync(path.join(containerDir, 'repo-b', '.git'), { recursive: true });

  // A second scope, for a session that runs somewhere other than the repos.
  const elsewhereDir = path.join(root, 'elsewhere');
  fs.mkdirSync(elsewhereDir, { recursive: true });

  const stubPath = path.join(root, 'stub-cli.sh');
  fs.writeFileSync(stubPath, "#!/bin/sh\nprintf '\\342\\235\\257 '\nsleep 300\n", {
    mode: 0o755,
  });
  return { containerDir, elsewhereDir, stubPath };
}

/** A workspace with the repos container as its scope and "elsewhere" as a second one, no group yet. */
async function seedTwoScopes(page: Page, fixture: ReturnType<typeof makeFixture>) {
  await page.evaluate(
    ([binaryPath]) =>
      window.harnessStateAPI.addHarness({
        id: 'stub',
        driverId: 'claude',
        name: 'Stub',
        accentColor: '#4f5bd5',
        binaryPath,
      }),
    [fixture.stubPath] as const,
  );
  const ids = await page.evaluate(
    async ([folder, elsewhere]) => {
      const workspace = await window.workspaceAPI.createWorkspace('fleet', folder, false, 'stub');
      const other = await window.workspaceAPI.addScope(workspace.id, {
        name: 'elsewhere',
        path: elsewhere,
        isGitRepo: false,
      });
      return { homeId: workspace.scopes[0].id, otherId: other.id };
    },
    [fixture.containerDir, fixture.elsewhereDir] as const,
  );
  await page
    .getByRole('navigation', { name: 'Workspaces', exact: true })
    .getByRole('button', { name: /fleet/ })
    .click();
  await expect(page.locator('.sidebar-scope-filter')).toBeVisible();
  return ids;
}

/** Start a session in "elsewhere" from ▾, which opens it. */
async function openSessionElsewhere(page: Page) {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('menuitem', { name: 'elsewhere', exact: true }).click();
  await expect(page.locator('.session-nav-item.active')).toBeVisible();
}

async function openFanOut(page: Page) {
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Fan-out…' }).click();
}

test("a fan-out starts in the open session's scope under All", async () => {
  test.setTimeout(90_000);
  const fixture = makeFixture();
  const { app, page } = await launchElectron();

  try {
    const { otherId } = await seedTwoScopes(page, fixture);
    await openSessionElsewhere(page);
    await openFanOut(page);
    // The same rule as +: the open session's scope, not the primary one.
    await expect(page.getByLabel('Scope', { exact: true })).toHaveValue(otherId);
  } finally {
    await app.close();
  }
});

test('a fan-out into another scope widens a filtered list to All, so its sessions are not hidden', async () => {
  test.setTimeout(90_000);
  const fixture = makeFixture();
  const { app, page } = await launchElectron();

  try {
    const { homeId } = await seedTwoScopes(page, fixture);
    await openSessionElsewhere(page);
    await page.getByRole('button', { name: 'Filter sessions', exact: true }).click();
    await page.getByRole('menuitem', { name: /elsewhere/ }).click();
    await expect(page.locator('.sidebar-scope-filter')).toContainText('elsewhere');

    await openFanOut(page);
    await page.getByLabel('Scope', { exact: true }).selectOption(homeId);
    await page.getByRole('checkbox', { name: 'repo-a' }).check();
    await page.getByLabel('Group name').fill('bump-deps');
    await page.getByLabel(/Prompt/).fill('Say hello.');
    await page.getByRole('button', { name: /Create group/ }).click();

    // Both rows are listed: the elsewhere session and the fan-out member.
    await expect(page.locator('.session-nav-item')).toHaveCount(2, { timeout: 15_000 });
    await expect(page.locator('.sidebar-scope-filter')).toContainText('All scopes');
  } finally {
    await app.close();
  }
});
