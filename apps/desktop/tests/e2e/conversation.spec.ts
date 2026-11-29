import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfileDir, launchElectron, removeProfile } from './helpers/electron';

/**
 * A new session is a conversation on the machine host, drawn with `@consola/conversation-ui` in
 * the session pane (42.39, CON-207), in the real app: main starts the real machine host over a
 * replay of t3's `simple` fixture (`tests/fixtures/machine-host-replay.cjs`, its harness record's
 * binary a fake `claude` that only says its version), the host asks about the folder first and
 * the person says yes, a message typed into the composer is answered, and switching to another
 * session and back neither ends the conversation nor starts a terminal: the pane draws it again
 * as it was, and the other session's draft is where it was left.
 *
 * Main follows the conversation itself (42.38, CON-206): once its turn is over the session reads
 * as finished rather than exited, and a session still called "New Session" takes the title the
 * host generated for its thread.
 */

const REPLAY = path.resolve(__dirname, '../fixtures/machine-host-replay.cjs');
/** The `simple` fixture's message and the answer it records (t3's `SIMPLE_PROMPT`). */
const MESSAGE = 'Respond with the following text: fixture simple ok';
const ANSWER = 'fixture simple ok';
/** The title the replay's host generates for the thread (`@consola/host`'s `replayTitleOn`). */
const TITLE = 'Sprocket replay title on harness-sprocket, 1';

/** A `claude` that says its version, as the host's probes ask, and fails anything else. */
const FAKE_CLAUDE = [
  '#!/bin/sh',
  '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
  'exit 1',
  '',
].join('\n');

const sessionRow = (page: Page, name: string) =>
  page.locator('.session-nav-item').filter({ hasText: name });
const pane = (page: Page) => page.locator('[data-conversation-pane]');

test('a new session is a conversation on the machine host, which runs on while its pane is away', async () => {
  test.setTimeout(240_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-conversation-'));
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
        const create = (name: string, index: number) =>
          window.workspaceAPI.createSession(workspace.id, {
            name,
            // The first awaits a name, which main gives it from its thread.
            nameIsUserSet: name !== 'New Session',
            workspaceId: workspace.id,
            instanceId: `conversation-${index}`,
            harnessId: 'sprocket',
            // The model the fixture was recorded on (t3's `CLAUDE_MODEL_SELECTION`).
            model: 'claude-sonnet-4-6',
            scopeId: workspace.scopes[0].id,
          });
        const first = await create('New Session', 0);
        const second = await create('Catalog follow-up', 1);
        return { first: first!, second: second! };
      },
      { folder, stub },
    );
    // Main made both conversations: a window never names that.
    expect(made.first.onMachineHost).toBe(true);
    expect(made.second.onMachineHost).toBe(true);

    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await sessionRow(page, 'New Session').click();

    // The host asks about the folder first; the person says yes.
    const question = pane(page).getByRole('region', { name: /Load this folder/ });
    await expect(question).toBeVisible({ timeout: 90_000 });
    await expect(question).toContainText(folder.split(path.sep).pop() ?? 'catalog-portal');
    await question.getByRole('button', { name: /Load the folder/ }).click();

    // The conversation opens, and a message typed into the composer is answered.
    const composer = pane(page).locator('.cui-composer textarea');
    await expect(composer).toBeVisible({ timeout: 90_000 });
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
    await composer.fill(MESSAGE);
    await composer.press('Enter');
    const answer = pane(page).locator('.cui-assistant-message');
    await expect(pane(page).locator('.cui-user-message')).toContainText(MESSAGE);
    await expect(answer).toHaveText(ANSWER, { timeout: 90_000 });
    await expect(answer).toHaveAttribute('aria-busy', 'false', { timeout: 30_000 });

    // Main followed the turn: the session is named from its thread, and reads as finished (seen
    // or not, as the test window's focus has it), never as exited.
    await expect(sessionRow(page, TITLE)).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(
        async () =>
          page.evaluate(
            async (id) => (await window.attentionAPI.getSnapshot()).attention[id],
            made.first.id,
          ),
        { timeout: 30_000 },
      )
      .toMatch(/^(ready|done)$/);

    // Away to the other session, in the same folder: its answer is kept, so it opens at once.
    await sessionRow(page, 'Catalog follow-up').click();
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
    await expect(answer).toHaveCount(0);
    await pane(page).locator('.cui-composer textarea').fill('A draft for later');

    // And back: the conversation is as it was, drawn at once from what the window held, and
    // still takes messages.
    await sessionRow(page, TITLE).click();
    await expect(answer).toHaveText(ANSWER, { timeout: 5000 });
    await expect(pane(page).locator('.cui-composer textarea')).toBeVisible();
    await sessionRow(page, 'Catalog follow-up').click();
    await expect(pane(page).locator('.cui-composer textarea')).toHaveValue('A draft for later');

    // No terminal ever started for either, and neither is marked started.
    await expect(page.locator('[data-conversation-terminal]')).toHaveCount(0);
    const records = await page.evaluate(async () => {
      const { workspaces } = await window.workspaceAPI.getSnapshot();
      return workspaces.flatMap((workspace) => workspace.sessions);
    });
    for (const session of records) {
      expect(session).toMatchObject({ onMachineHost: true, hasStarted: false });
    }
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
