import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOVED_ROW_PRESS_MS } from '../../src/renderer/sidebar/shiftGuard';
import { EXIT_GRACE_MS } from '../../src/renderer/sidebar/workingExits';
import { createBuiltInHarness } from '../../src/shared/harness';
import type { Session } from '../../src/shared/workspace';
import { createProfileDir, launchElectron, removeProfile, settingsChord } from './helpers/electron';
import { infoSection } from './helpers/infoPanel';

/**
 * A conversation's own worktree, in the real app on the real machine host over a replay of the
 * `simple` fixture (`tests/fixtures/machine-host-replay.cjs`), with main's managed worktrees folder
 * a temporary one (`CONSOLA_WORKTREES_DIR`, which main hands the host as `--worktrees-dir`).
 *
 * The empty conversation's checkout strip offers the current checkout and a new worktree, and
 * starts on what the workspace's setting says. A first message sent with New worktree waits behind
 * the setup card while the host makes the worktree (its checkout held back by a smudge filter of
 * the person's own git config, so the card is seen; the timeline draws no command for the wait,
 * only a quiet "Set up a worktree" line once the run starts), then is answered there: a folder
 * `<repo>-<8 hex>` directly under the managed folder, on the branch the replay names. Its row
 * leaves the sidebar's Working once the turn is over, within the grace a stopped row keeps there.
 * Main follows the thread into it: the info panel's Folder and Branch rows and the sidebar's
 * worktree line name it, and the composer draws no strip any more. Deleted with
 * "Also remove its worktree", the folder goes with the session.
 *
 * The second test: a managed worktree no session names (an orphan, older than an hour) survives
 * the sweep that runs on its own, though "You delete the session" is on, and goes only on Clean up
 * now once the person confirms it by its folder; one a conversation's thread moved into stays.
 * A session deleted under the rule while a process runs in its worktree leaves the worktree
 * wanted gone, and a later sweep takes it once the process has left.
 *
 * The repository has a remote (a bare one beside it), because the cleanup's guards keep a worktree
 * whose commits exist only locally, and with no remote every commit does.
 *
 * With `CONSOLA_E2E_SHOTS_DIR` set, each state is saved there, light and dark.
 */

const REPLAY = path.resolve(__dirname, '../fixtures/machine-host-replay.cjs');
/** The `simple` fixture's message and the answer it records. */
const MESSAGE = 'Respond with the following text: fixture simple ok';
const ANSWER = 'fixture simple ok';
/** The title the replay's host generates for the thread (`@consola/host`'s `replayTitleOn`). */
const TITLE = 'Sprocket replay title on harness-sprocket, 1';
/** The branch the replay's text generation names a worktree's (`@consola/host`'s `REPLAY_BRANCH`). */
const BRANCH = 'consola/replay-branch';
/** How long the smudge filter holds each checkout of the filtered file. */
const CHECKOUT_HOLD_S = 8;
const HOUR = 60 * 60_000;

/** A `claude` that says its version, as the host's probes ask, and fails anything else. */
const FAKE_CLAUDE = [
  '#!/bin/sh',
  '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
  'exit 1',
  '',
].join('\n');

const SHOTS = process.env.CONSOLA_E2E_SHOTS_DIR;

/** Saves the window as it is, light and dark, when the run asked for screenshots. */
async function shoot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator('.radix-themes').first()).toHaveClass(new RegExp(scheme));
    await page.screenshot({
      path: path.join(SHOTS, `conversation-worktree-${name}-${scheme}.png`),
      animations: 'disabled',
    });
  }
  await page.emulateMedia({ colorScheme: null });
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=t@t', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

/** A repository `catalog-portal` with one commit on `main`, pushed to a bare remote beside it. */
function repository(base: string, files: Record<string, string> = {}): string {
  const repo = path.join(base, 'catalog-portal');
  const origin = path.join(base, 'origin.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'remote', 'add', 'origin', origin);
  fs.writeFileSync(path.join(repo, 'README.md'), '# catalog-portal\n');
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, name), text);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'initial');
  git(repo, 'push', '-q', 'origin', 'main');
  return repo;
}

/**
 * Right-clicks a sidebar row once the list has left it where it is for longer than the sidebar's
 * shift guard holds a row it moved (`MOVED_ROW_PRESS_MS`): out of Working, its worktree line and
 * its title each move it.
 */
async function rightClickWhenSettled(row: Locator): Promise<void> {
  let last = '';
  let since = Date.now();
  await expect
    .poll(
      async () => {
        const box = JSON.stringify(await row.boundingBox());
        if (box !== last) {
          last = box;
          since = Date.now();
        }
        return Date.now() - since;
      },
      { intervals: [100], timeout: 15_000 },
    )
    .toBeGreaterThan(MOVED_ROW_PRESS_MS + 100);
  await row.click({ button: 'right' });
}

const sessionRow = (page: Page, name: string) =>
  page.locator('.session-nav-item').filter({ hasText: name });
const pane = (page: Page) => page.locator('[data-conversation-pane]');
const strip = (page: Page) => pane(page).getByRole('region', { name: 'Where it works' });
/** The info panel's Folder row, named `<kind> <path>. Copy folder path`. */
const folderRow = (page: Page, kind: string) =>
  infoSection(page, 'Environment').getByRole('button', {
    name: new RegExp(`^${kind} .+\\. Copy folder path$`),
  });

test('a first message with New worktree works in a worktree of its own, which goes with the session', async () => {
  test.setTimeout(300_000);
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consola-conversation-wt-')));
  // A smudge filter of the person's own config holds each checkout of `held.txt` back, so the
  // setup card is on screen long enough to be seen (the host turns repository hooks off, not this).
  const repo = repository(base, {
    '.gitattributes': 'held.txt filter=held\n',
    'held.txt': 'held back at checkout\n',
  });
  git(repo, 'config', 'filter.held.smudge', `sleep ${CHECKOUT_HOLD_S}; cat`);
  const root = path.join(base, 'worktrees');
  const stub = path.join(base, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });
  const userDataDir = createProfileDir();
  const { app, page } = await launchElectron({
    userDataDir,
    env: {
      CONSOLA_TEST_MACHINE_HOST: REPLAY,
      CONSOLA_E2E_NODE: process.execPath,
      CONSOLA_WORKTREES_DIR: root,
    },
  });
  try {
    const made = await page.evaluate(
      async ({ repo, stub }) => {
        await window.harnessStateAPI.addHarness({
          id: 'sprocket',
          driverId: 'claude',
          name: 'Sprocket',
          binaryPath: stub,
          configDir: `${repo}-claude-config`,
          accentColor: '#555555',
        });
        const workspace = await window.workspaceAPI.createWorkspace(
          'Sprocket',
          repo,
          true,
          'sprocket',
        );
        const session = await window.workspaceAPI.createSession(workspace.id, {
          name: 'New Session',
          workspaceId: workspace.id,
          instanceId: 'worktree-0',
          harnessId: 'sprocket',
          // The model the fixture was recorded on.
          model: 'claude-sonnet-4-6',
          scopeId: workspace.scopes[0].id,
        });
        return { workspaceId: workspace.id, session: session! };
      },
      { repo, stub },
    );
    expect(made.session.onMachineHost).toBe(true);

    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await sessionRow(page, 'New Session').click();
    const question = pane(page).getByRole('region', { name: /Load this folder/ });
    await question.getByRole('button', { name: /Load the folder/ }).click({ timeout: 90_000 });
    const composer = pane(page).locator('.cui-composer textarea');
    await expect(composer).toBeVisible({ timeout: 90_000 });
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });

    // The strip offers the current checkout and a new worktree, and starts on the current one
    // while the workspace's setting says nothing.
    const choice = strip(page).getByRole('button', { name: /^Where it works: / });
    await expect(choice).toHaveAccessibleName('Where it works: Current checkout', {
      timeout: 30_000,
    });
    await expect(strip(page)).toContainText('main');
    await choice.click();
    // Each choice with what it works on beside it: the current checkout's branch.
    await expect(page.getByRole('menuitemradio')).toHaveText([
      /^Current checkout\s*main$/,
      'New worktree',
    ]);
    await expect(page.getByRole('menuitemradio', { name: /^Current checkout/ })).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitemradio')).toHaveCount(0);

    // The workspace's setting moves the default to a new worktree, from the current branch, with
    // the remote fetched first.
    await page.evaluate(
      (id) => window.workspaceAPI.updateWorkspace(id, { conversationCheckout: 'new-worktree' }),
      made.workspaceId,
    );
    await expect(choice).toHaveAccessibleName('Where it works: New worktree', { timeout: 30_000 });
    const basePicker = strip(page).getByRole('button', { name: 'Base branch: main' });
    await expect(basePicker).toBeVisible();
    await expect(strip(page).getByRole('switch', { name: 'Start from origin' })).toBeChecked();
    await basePicker.click();
    const bases = page.getByRole('listbox', { name: 'Branches' });
    await expect(bases.getByRole('option')).toHaveText(['main', 'origin/main']);
    await shoot(page, 'strip');
    await page.keyboard.press('Escape');
    await expect(bases).toHaveCount(0);
    // The strip took the keyboard on no occasion of its own: the panel handed it back to its chip.
    await expect(basePicker).toBeFocused();

    // Sent: the message waits behind the setup card while the host makes the worktree.
    await composer.fill(MESSAGE);
    await composer.press('Enter');
    const card = pane(page).getByRole('region', { name: 'Worktree setup' });
    await expect(card).toBeVisible({ timeout: 30_000 });
    await expect(card).toContainText('Setting up a worktree');
    await expect(card.locator('[data-stage="checkout"][data-status="running"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(card.locator('[data-stage="fetch"]')).toHaveAttribute('data-status', 'done');
    // The card alone says where the message will run: no strip says the current checkout.
    await expect(strip(page)).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Work in the current checkout' })).toBeVisible();
    // No command runs while it waits: the timeline draws no step, and leaves the wait to the card.
    const commands = pane(page).locator('.cui-log-label');
    const preparationLine = (words: string) =>
      pane(page).locator('[data-item-kind="command_execution"] .cui-notice', { hasText: words });
    await expect(commands).toHaveCount(0);
    await expect(preparationLine('Setting up a worktree')).toHaveCount(0);
    await shoot(page, 'setup-card');

    // Then the answer, in the worktree, and the card is gone.
    // The answer's words, without the copy button and time an ended turn's answer carries.
    const answer = pane(page).locator('.cui-assistant-message > .cui-markdown');
    await expect(answer).toHaveText(ANSWER, { timeout: 120_000 });
    await expect(card).toHaveCount(0);
    // The wait is one quiet line of the run's, never a step of the work log.
    await expect(preparationLine('Set up a worktree')).toHaveText('Set up a worktree');
    await expect(commands).toHaveCount(0);
    await expect(pane(page)).not.toContainText('Preparing workspace');

    // The turn is over: main reads the session ready (it is open), and the sidebar takes its row
    // out of Working once the grace a stopped row keeps there has run (`EXIT_GRACE_MS`), never
    // later. The slack is the push from main and a hidden window's timers, which run late.
    await expect
      .poll(
        () =>
          page.evaluate(
            async (id) => (await window.attentionAPI.getSnapshot()).attention[id],
            made.session.id,
          ),
        { timeout: 30_000 },
      )
      .toMatch(/^(ready|done)$/);
    const workingRows = page.locator('[data-bucket="working"] .session-nav-item');
    await expect(workingRows).toHaveCount(0, { timeout: EXIT_GRACE_MS + 3000 });
    await expect(page.locator('[data-bucket="waiting"] .session-nav-item')).toHaveCount(1);

    // One folder `<repo>-<8 hex>` directly under the managed folder, on the replay's branch.
    const folders = fs.readdirSync(root).filter((name) => !name.startsWith('.'));
    expect(folders).toHaveLength(1);
    expect(folders[0]).toMatch(/^catalog-portal-[0-9a-f]{8}$/);
    const tree = path.join(root, folders[0]);
    expect(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(BRANCH);
    expect(git(repo, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');

    // Main followed the thread into it: the session's agent folder, while it still launches in
    // the repository.
    const record = async () =>
      page.evaluate(async (id) => {
        const { workspaces } = await window.workspaceAPI.getSnapshot();
        return workspaces.flatMap((workspace) => workspace.sessions).find((s) => s.id === id);
      }, made.session.id);
    await expect.poll(async () => (await record())?.agentCwd, { timeout: 30_000 }).toBe(tree);
    expect((await record())?.cwd).toBeUndefined();

    // The info panel and the sidebar's line name the worktree and its branch; the composer, once
    // the conversation has a message, draws no strip.
    await expect(sessionRow(page, TITLE)).toBeVisible({ timeout: 60_000 });
    await expect(folderRow(page, 'Worktree')).toBeVisible({ timeout: 30_000 });
    await expect(folderRow(page, 'Worktree')).toHaveAccessibleName(
      new RegExp(`^Worktree .*${folders[0]}\\. Copy folder path$`),
    );
    await expect(infoSection(page, 'Branch')).toContainText(BRANCH, { timeout: 30_000 });
    await expect(sessionRow(page, TITLE).locator('.session-nav-item-worktree')).toHaveText(BRANCH, {
      timeout: 30_000,
    });
    await expect(strip(page)).toHaveCount(0);
    await expect(pane(page).locator('.cui-checkout')).toHaveCount(0);
    await page.mouse.move(0, 0);
    await shoot(page, 'after');

    // Deleted with "Also remove its worktree": the folder and its branch go with the session.
    await rightClickWhenSettled(sessionRow(page, TITLE));
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete session' });
    const removeTree = dialog.getByRole('checkbox', { name: 'Also remove its worktree' });
    await expect(removeTree).toBeVisible({ timeout: 30_000 });
    // "You delete the session" is off, so main offers it unchecked.
    await expect(removeTree).not.toBeChecked();
    await removeTree.check();
    await shoot(page, 'delete');
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(sessionRow(page, TITLE)).toHaveCount(0);
    await expect.poll(() => fs.existsSync(tree), { timeout: 60_000 }).toBe(false);
    await expect.poll(() => git(repo, 'branch', '--list', BRANCH), { timeout: 30_000 }).toBe('');
    expect(fs.existsSync(path.join(repo, 'README.md'))).toBe(true);
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('a worktree no session uses goes only on Clean up now, once confirmed; one a delete wanted gone goes on its own', async () => {
  test.setTimeout(180_000);
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consola-orphan-wt-')));
  const repo = repository(base);
  const root = path.join(base, 'worktrees');
  fs.mkdirSync(root);
  // Each made from `main` and pushed already: nothing in any keeps it but who uses it.
  const used = path.join(root, 'catalog-portal-1a2b3c4d');
  const orphan = path.join(root, 'catalog-portal-9f8e7d6c');
  const held = path.join(root, 'catalog-portal-5e6f7a8b');
  git(repo, 'worktree', 'add', '-q', '-b', 'consola/used', used, 'main');
  git(repo, 'worktree', 'add', '-q', '-b', 'consola/orphan', orphan, 'main');
  git(repo, 'worktree', 'add', '-q', '-b', 'consola/held', held, 'main');
  // Left behind long ago: an orphan as the old sweep would have taken it under the rule.
  const aged = new Date(Date.now() - 2 * HOUR);
  fs.utimesSync(orphan, aged, aged);
  // Something of the person's still runs in the held one, so a delete cannot take it yet.
  const busy = spawn('sleep', ['600'], { cwd: held, stdio: 'ignore' });
  const stub = path.join(base, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });

  const userDataDir = createProfileDir();
  const effective = `${userDataDir} Test`;
  fs.mkdirSync(effective, { recursive: true });
  const old = Date.now() - 5 * 24 * HOUR;
  fs.writeFileSync(
    path.join(effective, 'harnesses.json'),
    JSON.stringify({
      version: 1,
      harnesses: [
        createBuiltInHarness(),
        {
          ...createBuiltInHarness(),
          id: 'sprocket',
          name: 'Sprocket',
          isBuiltIn: false,
          binaryPath: stub,
          configDir: path.join(base, 'claude-config'),
        },
      ],
    }),
  );
  const session = (fields: Partial<Session>) => ({
    workspaceId: 'ws-orphans',
    hasStarted: false,
    harnessId: 'sprocket',
    scopeId: 'scope-app',
    kind: 'interactive',
    createdAt: old,
    lastActiveAt: old,
    ...fields,
  });
  // A conversation whose thread moved into `used`, and a session in `held`.
  fs.writeFileSync(
    path.join(effective, 'workspaces.json'),
    JSON.stringify({
      version: 8,
      workspaces: [
        {
          id: 'ws-orphans',
          name: 'Sprocket',
          defaultHarnessId: 'sprocket',
          scopes: [
            {
              id: 'scope-app',
              name: 'catalog-portal',
              path: repo,
              isGitRepo: true,
              createdAt: old,
            },
          ],
          groups: [],
          labels: [],
          actions: [],
          sectionDefaults: {},
          sessions: [
            session({
              id: 's-moved',
              name: 'Catalog worktree',
              instanceId: 'inst-moved',
              claudeSessionId: 'thread-moved',
              onMachineHost: true,
              agentCwd: used,
            }),
            session({
              id: 's-held',
              name: 'Held branch',
              instanceId: 'inst-held',
              claudeSessionId: 'thread-held',
              cwd: held,
            }),
          ],
          createdAt: old,
          updatedAt: old,
        },
      ],
    }),
  );
  fs.writeFileSync(
    path.join(effective, 'preferences.json'),
    JSON.stringify({
      autoSettleDays: 0,
      hasExplainedAutoSettle: true,
      pendingAutoSettle: [],
      worktreeCleanup: {
        prFinished: false,
        sessionDeleted: true,
        settledDays: 0,
        runFinished: { enabled: false, afterMinutes: 60 },
      },
    }),
  );

  const { app, page } = await launchElectron({
    userDataDir,
    env: {
      CONSOLA_TEST_MACHINE_HOST: REPLAY,
      CONSOLA_E2E_NODE: process.execPath,
      CONSOLA_WORKTREES_DIR: root,
    },
  });
  try {
    const button = page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: 'Sprocket', exact: true });
    await button.click();
    await expect(button).toHaveAttribute('aria-current', 'true');
    await expect(sessionRow(page, 'Catalog worktree')).toBeVisible();
    // The sweep that runs on its own once the window says what it shows takes no orphan, though
    // "You delete the session" is on.
    await page.waitForTimeout(3000);
    expect(fs.existsSync(orphan) && fs.existsSync(used) && fs.existsSync(held)).toBe(true);

    // Deleted under the rule, with a process in its worktree: the session goes, its worktree
    // waits, and a later sweep takes it once the process has left.
    await rightClickWhenSettled(sessionRow(page, 'Held branch'));
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete session' });
    await expect(dialog).toContainText('still running in it', { timeout: 30_000 });
    await expect(dialog.getByRole('checkbox', { name: 'Also remove its worktree' })).toHaveCount(0);
    // What main settled for the worktree once the record went.
    const settled = page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          const off = window.worktreeCleanupAPI.onDeleted((outcome) => {
            off();
            resolve(outcome.worktree);
          });
        }),
    );
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(sessionRow(page, 'Held branch')).toHaveCount(0);
    expect(await settled).toBe('kept');
    expect(fs.existsSync(held)).toBe(true);
    busy.kill('SIGKILL');
    await expect.poll(() => fs.existsSync(held), { timeout: 90_000 }).toBe(false);
    // The branch goes after the folder.
    await expect
      .poll(() => git(repo, 'branch', '--list', 'consola/held'), { timeout: 30_000 })
      .toBe('');
    // The orphan is still the person's to remove.
    expect(fs.existsSync(orphan)).toBe(true);

    await page.keyboard.press(settingsChord());
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await modal
      .getByRole('group', { name: 'App', exact: true })
      .getByRole('button', { name: 'Sessions', exact: true })
      .click();
    const results = modal.locator('.worktree-cleanup-results');
    await modal.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(
      results.locator('.worktree-cleanup-item').filter({ hasText: 'catalog-portal-9f8e7d6c' }),
    ).toContainText('Goes: no session uses it any more', { timeout: 60_000 });

    // Clean up now asks first, counting it and naming its folder; only then does it go.
    await modal.getByRole('button', { name: 'Clean up now', exact: true }).click();
    const asked = page.getByRole('dialog', { name: 'Remove 1 worktree no session uses?' });
    await expect(asked).toContainText('catalog-portal-9f8e7d6c', { timeout: 60_000 });
    expect(fs.existsSync(orphan)).toBe(true);
    await asked.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(
      results.locator('.worktree-cleanup-item').filter({ hasText: 'catalog-portal-9f8e7d6c' }),
    ).toContainText('Removed: no session uses it any more', { timeout: 60_000 });
    expect(fs.existsSync(orphan)).toBe(false);
    expect(git(repo, 'worktree', 'list')).not.toContain('catalog-portal-9f8e7d6c');
    // The conversation's worktree stays, though no session launches in it.
    expect(fs.existsSync(used)).toBe(true);
    await expect(
      results.locator('.worktree-cleanup-item--going').filter({ hasText: 'Catalog worktree' }),
    ).toHaveCount(0);
  } finally {
    busy.kill('SIGKILL');
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(base, { recursive: true, force: true });
  }
});
