import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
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
 * session while the turn runs (the replay paced, `CONSOLA_TEST_REPLAY_PACE_MS`) and back neither
 * ends the conversation nor starts a terminal: the turn ran on, the window's client stayed
 * connected (main handed out one port), and the other session's draft is where it was left,
 * after a switch to another workspace and back too.
 *
 * Main follows the conversation itself (42.38, CON-206): while its turn runs the session reads as
 * working, and once it is over as finished, never exited; and the session, still called New
 * Session, takes the title the host generated for its thread. Its row's menu offers no harness
 * switch and no regenerated title, which need a terminal and the CLI's transcript (42.40). Settled
 * by hand, the conversation is shelved, never deleted as empty. Its folder is no repository, so
 * the composer offers no checkout strip.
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

/** How long each recorded frame of the first test's replay waits before it is emitted. */
const PACE_MS = 1500;

/** How many ports main handed a window for a session (`conversationIpc.ts`, in a test run). */
const portsGiven = (app: ElectronApplication, sessionId: string) =>
  app.evaluate((_electron, sessionId) => {
    const main = globalThis as unknown as {
      __consolaTest: { conversations: { portsGiven(sessionId: string): number } };
    };
    return main.__consolaTest.conversations.portsGiven(sessionId);
  }, sessionId);

const sessionRow = (page: Page, name: string) =>
  page.locator('.session-nav-item').filter({ hasText: name });
const pane = (page: Page) => page.locator('[data-conversation-pane]');
/** An answer's own text (its Markdown), without the copy button and the time under it. */
const answerText = (page: Page) => pane(page).locator('.cui-assistant-message > .cui-markdown');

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
    env: {
      CONSOLA_TEST_MACHINE_HOST: REPLAY,
      CONSOLA_E2E_NODE: process.execPath,
      CONSOLA_TEST_REPLAY_PACE_MS: String(PACE_MS),
    },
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
            // As a person's new session is: no name chosen yet.
            ...(name === 'New Session' ? {} : { nameIsUserSet: true }),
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
    expect(await portsGiven(app, made.first.id)).toBe(1);
    // The folder is no repository: main offers no worktree there, and the composer draws no
    // checkout strip.
    const options = await page.evaluate(
      (id) => window.conversationAPI.checkoutOptions(id),
      made.first.id,
    );
    expect(options.offersWorktrees).toBe(false);
    await expect(pane(page).getByRole('region', { name: 'Where it works' })).toHaveCount(0);
    // Main reads a picture an answer embeds by its path, for a conversation it knows alone.
    const shot = path.join(folder, 'shot.png');
    fs.writeFileSync(
      shot,
      Buffer.from('\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x01\0\0\0\x01', 'latin1'),
    );
    const readImage = (sessionId: string, file: string) =>
      page.evaluate(
        async ([id, at]) => {
          const image = await window.conversationAPI.readImage(id, at);
          return image && [image.type, image.bytes.length];
        },
        [sessionId, file] as const,
      );
    expect(await readImage(made.first.id, shot)).toEqual(['image/png', 24]);
    expect(await readImage('no-such-session', shot)).toBeNull();
    expect(await readImage(made.first.id, stub)).toBeNull();
    await composer.fill(MESSAGE);
    await composer.press('Enter');
    const answer = pane(page).locator('.cui-assistant-message');
    await expect(pane(page).locator('.cui-user-message')).toContainText(MESSAGE);
    // The turn is running, and its answer has not come: the replay paces each recorded frame.
    await expect(pane(page).getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 30_000 });
    expect(await answer.count()).toBe(0);
    // Main follows the turn itself: the session is working, as a terminal's would be.
    const attentionOf = (sessionId: string) =>
      page.evaluate(
        async (id) => (await window.attentionAPI.getSnapshot()).attention[id],
        sessionId,
      );
    await expect.poll(() => attentionOf(made.first.id), { timeout: 10_000 }).toBe('working');

    // Away to the other session, in the same folder, while the turn runs: its answer is kept, so
    // it opens at once.
    await sessionRow(page, 'Catalog follow-up').click();
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
    await expect(answer).toHaveCount(0);
    await pane(page).locator('.cui-composer textarea').fill('A draft for later');

    // Still away, until the turn has played to its end in the host: main names the session from
    // its thread meanwhile, and reads its turn as over, finished (seen or not, as the test
    // window's focus has it), never exited.
    await expect(sessionRow(page, TITLE)).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(() => attentionOf(made.first.id), { timeout: 30_000 })
      .toMatch(/^(ready|done)$/);

    // And back: the turn ran on while the pane was away, its answer is drawn from what the window
    // held, and the window's client stayed connected all along: main handed out no second port.
    await sessionRow(page, TITLE).click();
    await expect(answerText(page)).toHaveText(ANSWER, { timeout: 10_000 });
    await expect(answer).toHaveAttribute('aria-busy', 'false', { timeout: 10_000 });
    await expect(pane(page).getByRole('button', { name: 'Stop' })).toHaveCount(0);
    await expect(pane(page).locator('.cui-composer textarea')).toBeVisible();
    expect(await portsGiven(app, made.first.id)).toBe(1);
    await sessionRow(page, 'Catalog follow-up').click();
    await expect(pane(page).locator('.cui-composer textarea')).toHaveValue('A draft for later');
    expect(await portsGiven(app, made.second.id)).toBe(1);

    // Away to another workspace and back: the window lets the conversation go, and opens it
    // again from a snapshot, but its draft is where it was left, as a terminal's text would be.
    const elsewhere = path.join(root, 'gearbox');
    fs.mkdirSync(elsewhere);
    await page.evaluate(
      (folder) => window.workspaceAPI.createWorkspace('Gearbox', folder, false, 'sprocket'),
      elsewhere,
    );
    const workspaceButton = (name: RegExp) =>
      page
        .getByRole('navigation', { name: 'Workspaces', exact: true })
        .getByRole('button', { name });
    await workspaceButton(/Gearbox/).click();
    await expect(pane(page)).toHaveCount(0);
    await workspaceButton(/Sprocket/).click();
    await sessionRow(page, 'Catalog follow-up').click();
    await expect(pane(page).locator('.cui-composer textarea')).toHaveValue('A draft for later', {
      timeout: 60_000,
    });
    expect(await portsGiven(app, made.second.id)).toBe(2);

    // No terminal ever started for either, and neither is marked started.
    await expect(page.locator('[data-conversation-terminal]')).toHaveCount(0);
    const records = await page.evaluate(async () => {
      const { workspaces } = await window.workspaceAPI.getSnapshot();
      return workspaces.flatMap((workspace) => workspace.sessions);
    });
    for (const session of records) {
      expect(session).toMatchObject({ onMachineHost: true, hasStarted: false });
    }

    // Its menu offers what applies to a conversation, and nothing that needs a terminal or the
    // CLI's transcript (42.40): no harness switch, no title regenerated from a transcript.
    await sessionRow(page, TITLE).click({ button: 'right' });
    await expect(page.getByRole('menuitem', { name: 'Rename', exact: true })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: 'Switch harness…' })).toHaveCount(0);
    await expect(page.getByRole('menuitem', { name: /Regenerate title/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitem', { name: 'Rename', exact: true })).toHaveCount(0);

    // Settled by hand, on screen, the conversation is shelved, not deleted as empty.
    const settle = await page.evaluate(
      ({ workspaceId, sessionId }) => window.attentionAPI.settle(workspaceId, sessionId),
      { workspaceId: made.first.workspaceId, sessionId: made.first.id },
    );
    expect(settle.settled).toBe(true);
    expect(settle.removed ?? []).toEqual([]);
    const kept = await page.evaluate(async (sessionId) => {
      const { workspaces } = await window.workspaceAPI.getSnapshot();
      return workspaces.some((workspace) => workspace.sessions.some(({ id }) => id === sessionId));
    }, made.first.id);
    expect(kept).toBe(true);
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** A 40 by 40 PNG, solid red. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAACgAAAAoCAIAAAADnC86AAAALElEQVR42u3NsQkAAAjAsP7/tD4huASyp6kXicVisVgsFovFYrFYLBaLxXcWqvU6G92VM/sAAAAASUVORK5CYII=',
  'base64',
);

test('an attached image is drawn in the message that carries it, and again after a reload', async () => {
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
          name: 'Catalog pictures',
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: 'pictures-0',
          harnessId: 'sprocket',
          model: 'claude-sonnet-4-6',
          scopeId: workspace.scopes[0].id,
        });
      },
      { folder, stub },
    );
    const show = async () => {
      await page
        .getByRole('navigation', { name: 'Workspaces', exact: true })
        .getByRole('button', { name: /Sprocket/ })
        .click();
      await sessionRow(page, 'Catalog pictures').click();
    };
    await show();
    const question = pane(page).getByRole('region', { name: /Load this folder/ });
    await question.getByRole('button', { name: /Load the folder/ }).click({ timeout: 90_000 });

    const composer = pane(page).locator('.cui-composer textarea');
    await expect(composer).toBeVisible({ timeout: 90_000 });
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
    await pane(page)
      .locator('.cui-composer input[type="file"]')
      .setInputFiles({ name: 'Screenshot.png', mimeType: 'image/png', buffer: PNG });
    await composer.fill('Why does this look wrong?');
    await composer.press('Enter');

    // The picture is drawn from the bytes the host stored, its own pixels, not a file's tile.
    const message = pane(page).locator('.cui-user-message').first();
    const picture = message.getByRole('img', { name: 'Screenshot.png' });
    const drawnPixels = () =>
      picture.evaluate((image) => (image instanceof HTMLImageElement ? image.naturalWidth : 0));
    await expect(message).toContainText('Why does this look wrong?', { timeout: 60_000 });
    await expect.poll(drawnPixels, { timeout: 30_000 }).toBe(40);
    await expect(message.locator('[data-attachment="file"]')).toHaveCount(0);

    // Pressed, it opens large.
    await message.getByRole('button', { name: 'Preview Screenshot.png' }).click();
    await expect(page.locator('.cui-lightbox-image')).toBeVisible();
    await page.keyboard.press('Escape');

    // A picture on this computer that a message embeds by its path opens large too. The stand-in
    // CLI starts no turn, so the first one fails; a message sent before it has would queue behind
    // it and be held by its stop, never drawn as a message. Send it once that turn is over.
    await expect(pane(page).locator('.cui-failure')).toBeVisible({ timeout: 60_000 });
    const shot = path.join(folder, 'shot.png');
    fs.writeFileSync(shot, PNG);
    await composer.fill(`Here it is: ![the shot](${shot})`);
    await composer.press('Enter');
    const embedded = pane(page).getByRole('button', { name: 'Preview the shot' });
    await embedded.click({ timeout: 60_000 });
    await expect(page.locator('.cui-lightbox-caption')).toHaveText('the shot');
    await page.keyboard.press('Escape');
    await expect(page.locator('.cui-lightbox')).toHaveCount(0);

    // A window that starts again has nothing of the file itself, only what the thread names.
    await page.reload();
    await show();
    await expect(message).toContainText('Why does this look wrong?', { timeout: 60_000 });
    await expect.poll(drawnPixels, { timeout: 30_000 }).toBe(40);
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** The `command_output_streaming` fixture's message and answer (t3's prompt). */
const COMMAND_MESSAGE =
  "Run this exact shell command in the foreground and wait for it to finish: `for i in 1 2 3 4; do printf '\\033[32mstream line %s\\033[0m\\n' $i; sleep 1; done; printf 'progress 50%%\\rprogress 100%%\\n'`. Then respond exactly: command output fixture complete";
const COMMAND_ANSWER = 'command output fixture complete';

test('a finished turn folds to its answer, and an opened command shows its output', async () => {
  test.setTimeout(180_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-conversation-'));
  const folder = path.join(root, 'catalog-portal');
  fs.mkdirSync(folder);
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });
  const userDataDir = createProfileDir();
  const { app, page } = await launchElectron({
    userDataDir,
    env: {
      CONSOLA_TEST_MACHINE_HOST: REPLAY,
      CONSOLA_E2E_NODE: process.execPath,
      CONSOLA_E2E_REPLAY: 'command_output_streaming',
    },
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
          name: 'Catalog stream',
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: 'work-log',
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
    await sessionRow(page, 'Catalog stream').click();
    await pane(page)
      .getByRole('button', { name: /Load the folder/ })
      .click({ timeout: 90_000 });
    const composer = pane(page).locator('.cui-composer textarea');
    await expect(composer).toBeVisible({ timeout: 90_000 });
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
    await composer.fill(COMMAND_MESSAGE);
    await composer.press('Enter');
    await expect(answerText(page).last()).toHaveText(COMMAND_ANSWER, { timeout: 60_000 });

    // The turn is over: it folds to its time and its answer, its command out of sight.
    const fold = pane(page).getByRole('button', { name: /^Worked/ });
    const command = pane(page).getByRole('button', { name: /stream line %s/ });
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(command).toHaveCount(0);

    // Opened, the command is one line. Its output is read from the host once its row is opened.
    await fold.click();
    await expect(command).toHaveAttribute('aria-expanded', 'false');
    await expect(pane(page)).not.toContainText('stream line 4');
    await command.click();
    const output = pane(page).locator('.cui-log-output');
    await expect(output).toContainText('stream line 4', { timeout: 30_000 });
    await expect(output).toContainText('progress 100%');

    // Folded again, the answer alone is left.
    await fold.click();
    await expect(command).toHaveCount(0);
    await expect(output).toHaveCount(0);
    await expect(answerText(page).last()).toHaveText(COMMAND_ANSWER);
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a refusal waits for Try again, and the pane shown again asks again', async () => {
  test.setTimeout(180_000);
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
        for (const [index, name] of ['Catalog conversation', 'Catalog notes'].entries()) {
          await window.workspaceAPI.createSession(workspace.id, {
            name,
            nameIsUserSet: true,
            workspaceId: workspace.id,
            instanceId: `refused-${index}`,
            harnessId: 'sprocket',
            scopeId: workspace.scopes[0].id,
          });
        }
      },
      { folder, stub },
    );
    // The folder goes before the conversation opens: main refuses it, in words.
    fs.rmSync(folder, { recursive: true, force: true });
    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    const refusal = pane(page).getByRole('alert').filter({ hasText: 'folder is not there' });
    const question = pane(page).getByRole('region', { name: /Load this folder/ });
    await sessionRow(page, 'Catalog conversation').click();
    await expect(refusal).toBeVisible({ timeout: 60_000 });
    await sessionRow(page, 'Catalog notes').click();
    await expect(refusal).toBeVisible({ timeout: 60_000 });

    // The folder is back. Try again asks main again, and the host asks about the folder.
    fs.mkdirSync(folder);
    await refusal.getByRole('button', { name: 'Try again' }).click();
    await expect(question).toBeVisible({ timeout: 90_000 });

    // The other conversation, refused while its pane was away, asks again as it is shown.
    await sessionRow(page, 'Catalog conversation').click();
    await expect(question).toBeVisible({ timeout: 90_000 });
    await expect(refusal).toHaveCount(0);
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** A machine host that never starts: it says why, and ends once the test opens its gate. */
const failingHost = (gate: string) =>
  [
    "'use strict';",
    "const fs = require('node:fs');",
    String.raw`process.stderr.write('consola-machine-host: The state folder is held by another host.\n');`,
    `const gate = ${JSON.stringify(gate)};`,
    'setInterval(() => fs.existsSync(gate) && process.exit(1), 50);',
    '',
  ].join('\n');

test('a host that cannot start leaves new sessions terminals, and a conversation says why', async () => {
  test.setTimeout(180_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-conversation-'));
  const folder = path.join(root, 'catalog-portal');
  fs.mkdirSync(folder);
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });
  const gate = path.join(root, 'end-now');
  const host = path.join(root, 'failing-host.cjs');
  fs.writeFileSync(host, failingHost(gate));
  const userDataDir = createProfileDir();
  const { app, page } = await launchElectron({
    userDataDir,
    env: { CONSOLA_TEST_MACHINE_HOST: host },
  });
  const create = (name: string, index: number) =>
    page.evaluate(
      async ({ name, index }) => {
        const { workspaces } = await window.workspaceAPI.getSnapshot();
        const workspace = workspaces.find((candidate) => candidate.name === 'Sprocket')!;
        return window.workspaceAPI.createSession(workspace.id, {
          name,
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: `failing-${index}`,
          harnessId: 'sprocket',
          scopeId: workspace.scopes[0].id,
        });
      },
      { name, index },
    );
  const hostStatus = () =>
    app.evaluate(() => {
      const main = globalThis as unknown as {
        __consolaTest: { machineHost: { status(): string } };
      };
      return main.__consolaTest.machineHost.status();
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
        await window.workspaceAPI.createWorkspace('Sprocket', folder, false, 'sprocket');
      },
      { folder, stub },
    );
    // While the host is starting for the first time, a new session is a conversation.
    expect(await hostStatus()).toBe('starting');
    const before = await create('Catalog conversation', 0);
    expect(before?.onMachineHost).toBe(true);

    // The host ends before it is ready, again and again, until main gives up on it.
    fs.writeFileSync(gate, '');
    await expect.poll(hostStatus, { timeout: 90_000 }).toBe('failed');

    // A new session is a terminal now, so the person can still make one that works.
    const after = await create('Catalog terminal', 1);
    expect(after?.onMachineHost).toBeUndefined();

    // The conversation made before says why, once, with Try again, rather than trying for good.
    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await sessionRow(page, 'Catalog conversation').click();
    const refusal = pane(page).getByRole('alert').filter({ hasText: 'no longer starts it' });
    await expect(refusal).toBeVisible({ timeout: 60_000 });
    await expect(refusal).toContainText('held by another host');
    await expect(refusal.getByRole('button', { name: 'Try again' })).toBeVisible();
    await expect(pane(page).getByRole('status')).toHaveCount(0);
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
