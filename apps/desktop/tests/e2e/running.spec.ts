import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfileDir, launchElectron, removeProfile } from './helpers/electron';

/**
 * What an agent left running, in the info panel's Background section: the real app over the real
 * machine host on a replay (`tests/fixtures/machine-host-replay.cjs`) whose Claude leaves a command
 * running in the background (`CONSOLA_TEST_TOOL_CALLS`), and servers this test starts as the agent
 * would have, marked with the session's thread. One prints to the command's file, as what a command
 * starts does, so it is drawn under that command and ends with it; another stands on its own. The
 * command opens on what it prints, past its call and its turn, and is stopped by itself; a server
 * opens in the Browser tab. The replay stops no process, so the command's server outlives it, and
 * then stands on its own too.
 */

const REPLAY = path.resolve(__dirname, '../fixtures/machine-host-replay.cjs');
const RECORDING = path.resolve(
  __dirname,
  '../../../../packages/orchestration/src/orchestration-v2/testkit/fixtures/simple/claude_transcript.ndjson',
);
const MESSAGE = 'Respond with the following text: fixture simple ok';
const TASK_ID = 'sprocket-dev';
const COMMAND = 'pnpm dev --filter catalog-portal';

/** A `claude` that says its version, as the host's probes ask, and fails anything else. */
const FAKE_CLAUDE = [
  '#!/bin/sh',
  '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
  'exit 1',
  '',
].join('\n');

const pane = (page: Page) => page.locator('[data-conversation-pane]');
const section = (page: Page) => page.locator('.info-section[data-section="running"]');

/** A server as an agent's command would have started it: marked, in a group of its own. */
const startServer = (threadId: string, printsTo: number | 'ignore' = 'ignore') =>
  new Promise<{ readonly child: ChildProcess; readonly port: number }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        "const s = require('node:http').createServer((_, r) => r.end('Sprocket is up')).listen(0, '127.0.0.1', () => process.send(s.address().port));",
      ],
      {
        env: { ...process.env, CONSOLA_THREAD_ID: threadId },
        stdio: ['ignore', printsTo, printsTo, 'ipc'],
        detached: true,
      },
    );
    child.once('error', reject);
    child.once('message', (port) => resolve({ child, port: Number(port) }));
  });

test('a command left running and a server are shown in the Background section, and stopped one by one', async () => {
  test.setTimeout(240_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-running-'));
  const folder = path.join(root, 'catalog-portal');
  fs.mkdirSync(folder);
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });
  const calls = path.join(root, 'calls.json');
  fs.writeFileSync(
    calls,
    JSON.stringify([
      {
        name: 'Bash',
        input: { command: COMMAND, description: 'Start the dev server', run_in_background: true },
        content: `Command running in background with ID: ${TASK_ID}.`,
        leftRunning: TASK_ID,
      },
    ]),
  );
  // Where Claude writes what its background commands print, and where the host reads it.
  const claudeTemp = path.join(root, 'claude-tmp');
  const recordedSession = /"session_id":"([^"]+)"/.exec(fs.readFileSync(RECORDING, 'utf8'))?.[1];
  const tasks = path.join(
    claudeTemp,
    `claude-${process.getuid?.()}`,
    'project',
    recordedSession ?? '',
    'tasks',
  );
  fs.mkdirSync(tasks, { recursive: true });
  const output = path.join(tasks, `${TASK_ID}.output`);
  fs.writeFileSync(output, 'starting\n');

  const userDataDir = createProfileDir();
  const servers: ChildProcess[] = [];
  const { app, page } = await launchElectron({
    userDataDir,
    env: {
      CONSOLA_TEST_MACHINE_HOST: REPLAY,
      CONSOLA_E2E_NODE: process.execPath,
      CONSOLA_TEST_TOOL_CALLS: calls,
      CONSOLA_TEST_CLAUDE_TMPDIR: claudeTemp,
    },
  });
  try {
    // Wide enough that the info panel stays beside the Browser tab.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(1720, 900);
    });
    const threadId = await page.evaluate(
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
        for (const name of ['Dev server', 'Catalog follow-up']) {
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
        const { workspaces } = await window.workspaceAPI.getSnapshot();
        const session = workspaces
          .flatMap((each) => each.sessions)
          .find((each) => each.name === 'Dev server');
        return session?.claudeSessionId ?? '';
      },
      { folder, stub },
    );
    // Before its session is first looked at: the replay runs no CLI, so the host counts no agent as
    // running, and looks for servers again only while it has found one.
    const printsTo = fs.openSync(output, 'a');
    const started = await startServer(threadId, printsTo);
    servers.push(started.child);
    const alone = await startServer(threadId);
    servers.push(alone.child);
    const other = await startServer('another-sessions-thread');
    servers.push(other.child);
    const name = `localhost:${started.port}`;
    const server = section(page).getByRole('button', { name: `Open ${name} in the browser` });
    const aloneName = `localhost:${alone.port}`;
    const aloneRow = section(page).getByRole('button', {
      name: `Open ${aloneName} in the browser`,
    });
    const stopOf = (what: string) =>
      section(page).getByRole('button', { name: `Stop ${what}`, includeHidden: true });

    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await page.locator('.session-nav-item').filter({ hasText: 'Dev server' }).click();
    await pane(page)
      .getByRole('button', { name: /Load the folder/ })
      .click({ timeout: 90_000 });
    const composer = pane(page).locator('.cui-composer textarea');
    await expect(composer).toBeVisible({ timeout: 90_000 });
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
    // The servers the agent has open, and not the other session's. No command of theirs runs yet.
    await expect(server).toBeVisible({ timeout: 30_000 });
    await expect(aloneRow).toBeVisible();
    await expect(section(page).getByRole('button', { name: 'Background · 2' })).toBeVisible();
    await expect(stopOf(name)).toHaveCount(1);
    await expect(section(page)).not.toContainText(`localhost:${other.port}`);
    // It took no keyboard.
    await expect(composer).toBeFocused();

    await composer.fill(MESSAGE);
    await composer.press('Enter');

    // The command, by what the agent says it does, with a clock, once its turn is over too.
    const row = section(page).getByRole('button', { name: /^Start the dev server/ });
    await expect(row).toBeVisible({ timeout: 60_000 });
    await expect(pane(page)).toContainText('fixture simple ok', { timeout: 60_000 });
    // Its server is drawn under it, counted once, and has no Stop of its own.
    const nested = section(page).locator('.info-running-server');
    await expect(nested).toHaveCount(1, { timeout: 30_000 });
    await expect(nested).toContainText(name);
    await expect(section(page).getByRole('button', { name: 'Background · 2' })).toBeVisible();
    await expect(stopOf(name)).toHaveCount(0);
    await expect(stopOf(aloneName)).toHaveCount(1);
    // In the order a screen reader and the keyboard go: the command, its server, the other server.
    expect(
      await section(page)
        .locator('button.info-row')
        .evaluateAll((rows) => rows.map((each) => each.getAttribute('aria-label') ?? 'command')),
    ).toEqual(['command', `Open ${name} in the browser`, `Open ${aloneName} in the browser`]);
    await expect(row).toContainText(/\ds/);
    await expect(composer).toBeFocused();

    // Opened, it shows the whole command and what it prints, as it prints it.
    await row.click();
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(section(page).locator('.info-running-command')).toHaveText(COMMAND);
    const printed = section(page).locator('.info-running-output');
    await expect(printed).toContainText('starting');
    fs.appendFileSync(output, 'ready in 120 ms\n');
    await expect(printed).toContainText('ready in 120 ms');

    // In the conversation, the call's own row says its result, quiet or not, and never that it loads.
    await pane(page)
      .getByRole('button', { name: /^Worked/ })
      .click();
    const call = pane(page).getByRole('button', { name: /Start the dev server/ });
    await call.click();
    const said = pane(page).locator('.cui-log-output');
    await expect(said).toContainText(`Command running in background with ID: ${TASK_ID}.`);
    await expect(said).toContainText('ready in 120 ms');
    await expect(pane(page)).not.toContainText('Loading…');
    await call.click();

    // Folded, it counts what it last knew, and shows no row.
    await section(page)
      .getByRole('button', { name: /^Background/ })
      .click();
    await expect(section(page).locator('.info-row')).toHaveCount(0);
    await expect(section(page).getByRole('button', { name: 'Background · 2' })).toBeVisible();
    await section(page)
      .getByRole('button', { name: /^Background/ })
      .click();
    await expect(server).toBeVisible({ timeout: 30_000 });
    await expect(row).toBeVisible();

    // Another session is shown none of it.
    await page.locator('.session-nav-item').filter({ hasText: 'Catalog follow-up' }).click();
    await expect(pane(page).locator('.cui-composer textarea')).toBeVisible({ timeout: 60_000 });
    await expect(section(page)).toHaveCount(0);
    await page.locator('.session-nav-item').filter({ hasText: 'Dev server' }).click();
    await expect(server).toBeVisible({ timeout: 30_000 });

    // It opens in the session's Browser tab.
    await server.click();
    await expect(page.locator('.browser-address-input').first()).toHaveValue(new RegExp(name), {
      timeout: 30_000,
    });

    // The other server's Stop ends it alone: by the keyboard, from its row.
    await aloneRow.focus();
    await page.keyboard.press('Tab');
    await expect(stopOf(aloneName)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(aloneRow).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => alone.child.signalCode).toBe('SIGTERM');
    for (const child of [started.child, other.child]) {
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();
    }
    await expect(section(page).getByRole('button', { name: 'Background · 1' })).toBeVisible();

    // The command's Stop stops it alone: its row leaves. The turn is long over and no other one
    // starts for it. Its server, which the replay leaves up, now stands on its own, with a Stop.
    await row.hover();
    await section(page).getByRole('button', { name: 'Stop Start the dev server' }).click();
    await expect(row).toHaveCount(0, { timeout: 30_000 });
    await expect(nested).toHaveCount(0, { timeout: 30_000 });
    await expect(server).toBeVisible();
    await expect(stopOf(name)).toHaveCount(1);
    await expect(pane(page).locator('.cui-user-message')).toHaveCount(1);
    expect(started.child.signalCode).toBeNull();

    // Folded with only a server, after the window starts over, it is still there to open.
    await section(page)
      .getByRole('button', { name: /^Background/ })
      .click();
    await page.reload();
    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await page.locator('.session-nav-item').filter({ hasText: 'Dev server' }).click();
    const heading = section(page).getByRole('button', { name: 'Background · 1' });
    await expect(heading).toBeVisible({ timeout: 60_000 });
    await expect(section(page).locator('.info-row')).toHaveCount(0);
    await heading.click();
    await expect(server).toBeVisible({ timeout: 30_000 });
    await server.hover();
    await stopOf(name).click();
    await expect(section(page)).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(() => started.child.signalCode).toBe('SIGTERM');
  } finally {
    for (const child of servers) child.kill('SIGKILL');
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
