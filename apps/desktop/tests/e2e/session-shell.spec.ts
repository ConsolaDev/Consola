import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchElectron } from './helpers/electron';

/** Whether a process is still running. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A shell's screen, as main keeps it. Attaching from the page makes the page its owner, as a view does. */
const snapshot = (page: Page, instanceId: string, terminalId = '1') =>
  page.evaluate(
    ({ instanceId, terminalId }) =>
      window.shellAPI.attach({ instanceId, terminalId, cols: 80, rows: 24 }),
    { instanceId, terminalId },
  );

const typeIn = (page: Page, instanceId: string, terminalId: string, text: string) =>
  page.evaluate(
    ({ instanceId, terminalId, text }) => window.shellAPI.input(instanceId, terminalId, text),
    { instanceId, terminalId, text },
  );

/** A workspace with one session in `checkout`, its agent a stub, shown. */
async function seedSession(page: Page, root: string, checkout: string, instanceId: string) {
  const stub = path.join(root, 'agent.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf "Agent ready\\n"\nexec sleep 300\n', { mode: 0o755 });
  const seeded = await page.evaluate(
    async ({ root, checkout, stub, instanceId }) => {
      await window.harnessStateAPI.addHarness({
        id: 'shell-test',
        driverId: 'claude',
        name: 'Stub',
        binaryPath: stub,
        accentColor: '#555555',
      });
      const workspace = await window.workspaceAPI.createWorkspace(
        'Shell test',
        root,
        false,
        'shell-test',
      );
      const session = await window.workspaceAPI.createSession(workspace.id, {
        name: 'Session A',
        nameIsUserSet: true,
        workspaceId: workspace.id,
        instanceId,
        harnessId: 'shell-test',
        scopeId: workspace.scopes[0].id,
        cwd: checkout,
      });
      return { workspaceId: workspace.id, sessionId: session!.id };
    },
    { root, checkout, stub, instanceId },
  );
  await page
    .getByRole('navigation', { name: 'Workspaces', exact: true })
    .getByRole('button', { name: /Shell test/ })
    .click();
  await page.locator('.session-nav-item').filter({ hasText: 'Session A' }).click();
  return seeded;
}

/**
 * The pid of the shell a terminal runs now, which it writes to a file of the
 * test's: a fresh one each time, so a shell started since is never read as
 * the one before it.
 */
let pidFiles = 0;
async function shellPid(page: Page, root: string, instanceId: string, terminalId: string) {
  pidFiles += 1;
  const file = path.join(root, `${instanceId}-${terminalId}-${pidFiles}.pid`);
  await typeIn(page, instanceId, terminalId, `printf '%s' "$$" > '${file}'\r`);
  await expect
    .poll(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').length > 0, {
      timeout: 15_000,
    })
    .toBe(true);
  return Number(fs.readFileSync(file, 'utf8'));
}

/** Waits for a process to end, with room for a loaded machine. */
const ended = (pid: number) => expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);

test('session shells retain state across hiding and switching, and restart independently', async () => {
  test.setTimeout(90_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-shell-'));
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(checkout);
  const stub = path.join(root, 'agent.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf "Agent ready\\n"\nexec sleep 300\n', { mode: 0o755 });
  const { app, page } = await launchElectron();
  let survivingPid: number | undefined;
  try {
    const seeded = await page.evaluate(
      async ({ root, checkout, stub }) => {
        await window.harnessStateAPI.addHarness({
          id: 'shell-test',
          driverId: 'claude',
          name: 'Stub',
          binaryPath: stub,
          accentColor: '#555555',
        });
        const workspace = await window.workspaceAPI.createWorkspace(
          'Shell test',
          root,
          false,
          'shell-test',
        );
        const a = await window.workspaceAPI.createSession(workspace.id, {
          name: 'Session A',
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: 'shell-a',
          harnessId: 'shell-test',
          scopeId: workspace.scopes[0].id,
          cwd: checkout,
        });
        await window.workspaceAPI.createSession(workspace.id, {
          name: 'Session B',
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: 'shell-b',
          harnessId: 'shell-test',
          scopeId: workspace.scopes[0].id,
        });
        return { workspaceId: workspace.id, sessionId: a!.id };
      },
      { root, checkout, stub },
    );
    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Shell test/ })
      .click();
    await page.locator('.session-nav-item').filter({ hasText: 'Session A' }).click();
    await expect(page.getByTestId('session-shell')).toHaveCount(0);
    const conversation = page.locator('[data-conversation-terminal] .terminal-surface textarea');
    // The header's shortcut, not the Terminal tab in the side panel's bar.
    const terminalButton = page.getByRole('button', { name: 'Terminal', exact: true });
    const shell = page.getByTestId('session-shell');
    await conversation.focus();
    await page.keyboard.press('Control+Backquote');
    await expect(page.locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    await expect(terminalButton).toHaveAttribute('aria-pressed', 'true');
    // The person opened it, so it takes the keyboard.
    await expect(shell.locator('textarea')).toBeFocused();
    // Closing its tab, the only one, ends its idle shell without asking, and
    // hides the side panel with it.
    const firstPid = await shellPid(page, root, 'shell-a', '1');
    await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click();
    await expect(shell).toHaveCount(0);
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await ended(firstPid);
    // The shortcut makes a new one, with a fresh shell.
    await terminalButton.click();
    await expect(page.locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    await shell.locator('textarea').fill('');
    await shell
      .locator('textarea')
      .pressSequentially(String.raw`export CONSOLA_SHELL_TEST=retained; printf "<%s>\n" "$PWD"`);
    await page.keyboard.press('Enter');
    await expect
      .poll(async () => (await snapshot(page, 'shell-a')).replay)
      .toContain(`<${checkout}>`);
    // Start delayed output and hide the view before it completes.
    await typeIn(page, 'shell-a', '1', 'sleep 1; printf "<%s>\\n" "$CONSOLA_SHELL_TEST"\r');
    // With the Terminal tab in front, the chord hides the side panel, which
    // ends nothing.
    await page.keyboard.press('Control+Backquote');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(page.getByTestId('session-shell')).toHaveCount(0);
    await expect.poll(async () => (await snapshot(page, 'shell-a')).replay).toContain('<retained>');
    // Shown again, the Terminal tab is in front, but nobody asked for the
    // shell, so it comes back without the keyboard.
    await page.getByRole('button', { name: 'Show side panel', exact: true }).click();
    await expect(page.locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    await expect(shell.locator('textarea')).not.toBeFocused();
    await page.locator('.session-nav-item').filter({ hasText: 'Session B' }).click();
    // Each session has its own side panel, and B's is hidden, so arriving
    // starts no shell for B.
    await expect(page.locator('[data-conversation-terminal]')).toBeVisible();
    await expect(page.getByTestId('session-shell')).toHaveCount(0);
    await terminalButton.click();
    await expect(page.locator('.shell-directory')).toHaveText(`Started in: ${root}`);
    await typeIn(page, 'shell-b', '1', 'printf "<%s>\\n" "${CONSOLA_SHELL_TEST-unset}"\r');
    await expect.poll(async () => (await snapshot(page, 'shell-b')).replay).toContain('<unset>');
    // A's side panel is as A left it, Terminal in front, so A's shell comes
    // back by itself; nobody asked for it this time, so the keyboard stays
    // the conversation's.
    // Both terminals attach on the way, in either order, so the shell taking
    // the keyboard and the conversation taking it back would end the same:
    // every focus the shell gets is recorded instead.
    await page.evaluate(() => {
      const record = globalThis as { shellFocuses?: number };
      record.shellFocuses = 0;
      document.addEventListener('focusin', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('[data-testid="session-shell"]')) record.shellFocuses! += 1;
      });
    });
    await page.locator('.session-nav-item').filter({ hasText: 'Session A' }).click();
    await expect(page.locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    await expect(conversation).toBeFocused();
    const shellFocuses = () =>
      page.evaluate(() => (globalThis as { shellFocuses?: number }).shellFocuses);
    expect(await shellFocuses()).toBe(0);
    // A click on the shell still gives it the keyboard, and is recorded.
    await shell.locator('.terminal-surface').click();
    await expect(shell.locator('textarea')).toBeFocused();
    expect(await shellFocuses()).toBeGreaterThan(0);
    await page.evaluate(() => window.terminalAPI.destroy('shell-a'));
    await typeIn(page, 'shell-a', '1', 'printf "still-%s\\n" "$CONSOLA_SHELL_TEST"\r');
    await expect
      .poll(async () => (await snapshot(page, 'shell-a')).replay)
      .toContain('still-retained');
    await page.screenshot({ path: 'tests/e2e/screenshots/session-shell.png' });
    await typeIn(page, 'shell-a', '1', 'exit\r');
    await expect(shell.getByRole('button', { name: 'New shell' })).toBeVisible();
    await shell.getByRole('button', { name: 'New shell' }).click();
    await expect(shell.getByText('Shell exited', { exact: true })).toHaveCount(0);
    // The person asked for a new shell, so it takes the keyboard.
    await expect(shell.locator('textarea')).toBeFocused();
    await typeIn(page, 'shell-a', '1', 'printf "fresh-%s\\n" "${CONSOLA_SHELL_TEST-unset}"\r');
    await expect
      .poll(async () => (await snapshot(page, 'shell-a')).replay)
      .toContain('fresh-unset');
    const deletedPid = await shellPid(page, root, 'shell-a', '1');
    survivingPid = await shellPid(page, root, 'shell-b', '1');
    expect(alive(deletedPid)).toBe(true);
    await page.evaluate(
      ({ workspaceId, sessionId }) => window.workspaceAPI.deleteSession(workspaceId, sessionId),
      seeded,
    );
    await expect(snapshot(page, 'shell-a')).rejects.toThrow('Session no longer exists');
    await ended(deletedPid);
    expect(alive(survivingPid)).toBe(true);
  } finally {
    await app.close();
    if (survivingPid) await ended(survivingPid);
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a session holds many terminals, each its own tab and shell', async () => {
  test.setTimeout(90_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-shells-'));
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(checkout);
  const { app, page } = await launchElectron();
  const pids: number[] = [];
  try {
    const seeded = await seedSession(page, root, checkout, 'shells-a');
    const conversation = page.locator('[data-conversation-terminal] .terminal-surface textarea');
    const tab = (name: string) =>
      page.locator('.side-panel').getByRole('tab', { name, exact: true });
    const shellOf = (terminalId: string) =>
      page.locator(`[data-testid="session-shell"][data-terminal-id="${terminalId}"]`);
    await conversation.focus();

    // ⌃` makes the first, Terminal; ⌃⇧` makes Terminal 2 beside it, in
    // front, with the keyboard, from inside the first shell.
    await page.keyboard.press('Control+Backquote');
    await expect(shellOf('1').locator('textarea')).toBeFocused();
    await page.keyboard.press('Control+Shift+Backquote');
    await expect(tab('Terminal 2')).toHaveAttribute('aria-selected', 'true');
    await expect(shellOf('2').locator('textarea')).toBeFocused();
    await expect(shellOf('2').locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    await expect(page.locator('.side-panel .side-panel-tab-trigger')).toHaveText([
      'Terminal',
      'Terminal 2',
    ]);

    // Each has a shell of its own.
    const first = await shellPid(page, root, 'shells-a', '1');
    const second = await shellPid(page, root, 'shells-a', '2');
    pids.push(first, second);
    expect(first).not.toBe(second);
    await typeIn(page, 'shells-a', '2', 'export ONLY_IN_TWO=yes\r');
    await typeIn(page, 'shells-a', '1', 'printf "<%s>\\n" "${ONLY_IN_TWO-unset}"\r');
    await expect
      .poll(async () => (await snapshot(page, 'shells-a', '1')).replay)
      .toContain('<unset>');

    // A window that does not hold the session's workspace can neither attach
    // to its shell nor restart it, so it never takes the shell's keys.
    const opened = app.waitForEvent('window');
    await page.evaluate(() => window.windowAPI.openWindow(null));
    const other = await opened;
    await other.waitForLoadState('domcontentloaded');
    for (const call of ['attach', 'restart'] as const) {
      await expect(
        other.evaluate(
          (call) =>
            window.shellAPI[call]({ instanceId: 'shells-a', terminalId: '1', cols: 80, rows: 24 }),
          call,
        ),
      ).rejects.toThrow('This window does not show that session.');
    }
    await other.close();
    await typeIn(page, 'shells-a', '1', 'echo still-$((6*7))\r');
    await expect
      .poll(async () => (await snapshot(page, 'shells-a', '1')).replay)
      .toContain('still-42');

    // The person used Terminal by clicking into it: ⌃` brings it forward
    // after the side panel hides, not Terminal 2.
    await tab('Terminal').click();
    await shellOf('1').locator('.terminal-surface').click();
    await expect(shellOf('1').locator('textarea')).toBeFocused();
    await page.keyboard.press('Control+Backquote');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    // Hiding ended neither shell.
    expect(alive(first) && alive(second)).toBe(true);
    await page.keyboard.press('Control+Backquote');
    await expect(tab('Terminal')).toHaveAttribute('aria-selected', 'true');

    // "+" → Terminal always makes a new one, where the "+" was asked.
    await page.locator('.side-panel').getByRole('button', { name: 'New tab', exact: true }).click();
    await page.getByRole('listbox').getByRole('option', { name: 'Terminal' }).click();
    await expect(tab('Terminal 3')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.side-panel .side-panel-tab-trigger')).toHaveText([
      'Terminal',
      'Terminal 2',
      'Terminal 3',
    ]);

    // A terminal splits from the others like any tab, and keeps its shell.
    await tab('Terminal 2').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Split right' }).click();
    await expect(page.locator('.side-panel-group')).toHaveCount(2);
    await expect(shellOf('2').locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    expect(alive(second)).toBe(true);
    await typeIn(page, 'shells-a', '2', 'printf "<%s>\\n" "$ONLY_IN_TWO"\r');
    await expect
      .poll(async () => (await snapshot(page, 'shells-a', '2')).replay)
      .toContain('<yes>');

    // Deleting the session ends every shell it has.
    await page.evaluate(
      ({ workspaceId, sessionId }) => window.workspaceAPI.deleteSession(workspaceId, sessionId),
      seeded,
    );
    await ended(first);
    await ended(second);
  } finally {
    await app.close();
    for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('closing a terminal with something running asks first; an idle one closes at once', async () => {
  test.setTimeout(90_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-shell-close-'));
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(checkout);
  const { app, page } = await launchElectron();
  const strays: number[] = [];
  try {
    await seedSession(page, root, checkout, 'close-a');
    const conversation = page.locator('[data-conversation-terminal] .terminal-surface textarea');
    const tab = (name: string) =>
      page.locator('.side-panel').getByRole('tab', { name, exact: true });
    const shellOf = (terminalId: string) =>
      page.locator(`[data-testid="session-shell"][data-terminal-id="${terminalId}"]`);
    const dialog = page.getByRole('dialog', { name: 'Close terminal?' });
    await conversation.focus();
    await page.keyboard.press('Control+Backquote');
    await page.keyboard.press('Control+Shift+Backquote');
    await expect(shellOf('2').locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    const shellTwo = await shellPid(page, root, 'close-a', '2');
    strays.push(shellTwo);

    // Something runs in Terminal 2, in its foreground.
    await typeIn(page, 'close-a', '2', 'sleep 600\r');
    await expect
      .poll(async () =>
        (await page.evaluate(() => window.shellAPI.processes('close-a', '2'))).map((p) => p.name),
      )
      .toEqual(['sleep']);

    // Its ✕ asks first, and says what runs.
    await shellOf('2').locator('.terminal-surface').click();
    await page.getByRole('button', { name: 'Close Terminal 2 tab', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('1 process is running in this terminal.');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Show running processes' }).click();
    const row = dialog.locator('.close-terminal-dialog-process');
    await expect(row).toHaveCount(1);
    await expect(row.locator('.close-terminal-dialog-process-name')).toHaveText('sleep');
    await expect(row.locator('.close-terminal-dialog-process-command')).toHaveText('sleep 600');
    const sleeper = Number(await row.locator('.close-terminal-dialog-process-pid').textContent());
    strays.push(sleeper);
    expect(alive(sleeper)).toBe(true);

    // Cancel keeps it, running, and gives the keyboard back to the terminal.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(tab('Terminal 2')).toBeVisible();
    await expect(shellOf('2').locator('textarea')).toBeFocused();
    expect(alive(sleeper) && alive(shellTwo)).toBe(true);

    // Escape is Cancel too.
    await page.getByRole('button', { name: 'Close Terminal 2 tab', exact: true }).click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(shellOf('2').locator('textarea')).toBeFocused();
    expect(alive(sleeper)).toBe(true);

    // Close terminal ends the shell and what runs in it, and the tab goes.
    await page.getByRole('button', { name: 'Close Terminal 2 tab', exact: true }).click();
    await dialog.getByRole('button', { name: 'Close terminal', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(tab('Terminal 2')).toHaveCount(0);
    await ended(shellTwo);
    await ended(sleeper);
    // The keyboard was in the closed terminal, so it goes to the tab now in front.
    await expect(tab('Terminal')).toBeFocused();

    // An idle terminal closes without asking.
    const shellOne = await shellPid(page, root, 'close-a', '1');
    strays.push(shellOne);
    await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await ended(shellOne);
  } finally {
    await app.close();
    for (const pid of strays) if (alive(pid)) process.kill(pid, 'SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('one Close ends a terminal whose loop starts a new process every second', async () => {
  test.setTimeout(90_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-shell-loop-'));
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(checkout);
  const { app, page } = await launchElectron();
  const strays: number[] = [];
  try {
    await seedSession(page, root, checkout, 'loop-a');
    const conversation = page.locator('[data-conversation-terminal] .terminal-surface textarea');
    const shellOf = (terminalId: string) =>
      page.locator(`[data-testid="session-shell"][data-terminal-id="${terminalId}"]`);
    const dialog = page.getByRole('dialog', { name: 'Close terminal?' });
    await conversation.focus();
    await page.keyboard.press('Control+Backquote');
    await expect(shellOf('1').locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    const shell = await shellPid(page, root, 'loop-a', '1');
    strays.push(shell);

    // A sleep in the background, and a loop in the foreground whose
    // `date` and `sleep 1` are new processes, with new pids, every second.
    await typeIn(page, 'loop-a', '1', 'sleep 600 & while true; do date; sleep 1; done\r');
    const commands = async () =>
      (await page.evaluate(() => window.shellAPI.processes('loop-a', '1')))
        .map((each) => each.command)
        .sort();
    await expect.poll(commands, { timeout: 15_000 }).toEqual(['sleep 1', 'sleep 600']);

    await shellOf('1').locator('.terminal-surface').click();
    await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('2 processes are running in this terminal.');
    await dialog.getByRole('button', { name: 'Show running processes' }).click();
    const rows = dialog.locator('.close-terminal-dialog-process');
    await expect(rows.locator('.close-terminal-dialog-process-command')).toHaveText([
      'sleep 600',
      'sleep 1',
    ]);
    const listed = (await rows.locator('.close-terminal-dialog-process-pid').allTextContents()).map(
      Number,
    );
    strays.push(...listed);
    const [, shortSleep] = listed;
    // The `sleep 1` the dialog lists ends before the person answers, and
    // the next one runs under a new pid: still what they saw.
    await ended(shortSleep);
    await expect.poll(commands, { timeout: 15_000 }).toEqual(['sleep 1', 'sleep 600']);
    for (const each of await page.evaluate(() => window.shellAPI.processes('loop-a', '1'))) {
      strays.push(each.pid);
    }

    // One press ends the shell and what runs in it, and the tab goes: no question comes again.
    await dialog.getByRole('button', { name: 'Close terminal', exact: true }).click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    for (const pid of strays) await ended(pid);
  } finally {
    await app.close();
    for (const pid of strays) if (alive(pid)) process.kill(pid, 'SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Close group asks once for every busy terminal, and "Don’t ask again" stops the asking', async () => {
  test.setTimeout(90_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-shell-group-'));
  const checkout = path.join(root, 'checkout');
  fs.mkdirSync(checkout);
  const { app, page } = await launchElectron();
  const strays: number[] = [];
  try {
    await seedSession(page, root, checkout, 'group-a');
    const conversation = page.locator('[data-conversation-terminal] .terminal-surface textarea');
    const shellOf = (terminalId: string) =>
      page.locator(`[data-testid="session-shell"][data-terminal-id="${terminalId}"]`);
    await conversation.focus();
    // Each shell starts as its tab first comes in front, so each is waited for.
    await page.keyboard.press('Control+Backquote');
    await expect(shellOf('1').locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    await page.keyboard.press('Control+Shift+Backquote');
    await expect(shellOf('2').locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    await page.keyboard.press('Control+Shift+Backquote');
    await expect(shellOf('3').locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    for (const id of ['1', '2', '3']) strays.push(await shellPid(page, root, 'group-a', id));
    // Terminal and Terminal 3 run something; Terminal 2 is idle.
    await typeIn(page, 'group-a', '1', 'sleep 600 &\r');
    await typeIn(page, 'group-a', '3', 'sleep 601\r');
    for (const id of ['1', '3']) {
      await expect
        .poll(
          async () =>
            (
              await page.evaluate(
                (terminalId) => window.shellAPI.processes('group-a', terminalId),
                id,
              )
            ).length,
        )
        .toBe(1);
    }

    await page.getByRole('button', { name: 'Close group', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Close 2 terminals?' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Processes are running in Terminal and Terminal 3.');
    // While it asks, the side panel's chords do nothing: no new terminal
    // joins the group it closes, and the side panel stays.
    await page.keyboard.press('Control+Shift+Backquote');
    await page.keyboard.press('Control+Backquote');
    await expect(dialog).toBeVisible();
    // The dialog hides the rest of the window from roles, so its tabs are found by class.
    await expect(page.locator('.side-panel .side-panel-tab-trigger')).toHaveText([
      'Terminal',
      'Terminal 2',
      'Terminal 3',
    ]);
    await dialog.getByRole('button', { name: 'Show running processes' }).click();
    await expect(dialog.locator('.close-terminal-dialog-process-command')).toHaveText([
      'sleep 600',
      'sleep 601',
    ]);
    for (const pid of await dialog
      .locator('.close-terminal-dialog-process-pid')
      .allTextContents()) {
      strays.push(Number(pid));
    }
    await dialog.getByRole('checkbox', { name: 'Don’t ask again' }).check();
    await dialog.getByRole('button', { name: 'Close terminals', exact: true }).click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    for (const pid of strays) await ended(pid);
    expect(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('consola-settings') ?? '{}').state
            ?.askBeforeClosingTerminal,
      ),
    ).toBe(false);

    // With asking off, a busy terminal closes at once.
    await page.keyboard.press('Control+Backquote');
    await expect(shellOf('1').locator('.shell-directory')).toHaveText(`Started in: ${checkout}`);
    const shell = await shellPid(page, root, 'group-a', '1');
    strays.push(shell);
    await typeIn(page, 'group-a', '1', 'sleep 602\r');
    await expect
      .poll(
        async () => (await page.evaluate(() => window.shellAPI.processes('group-a', '1'))).length,
      )
      .toBe(1);
    await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await ended(shell);
  } finally {
    await app.close();
    for (const pid of strays) if (alive(pid)) process.kill(pid, 'SIGKILL');
    fs.rmSync(root, { recursive: true, force: true });
  }
});
