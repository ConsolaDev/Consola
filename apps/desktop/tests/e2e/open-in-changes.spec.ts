import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfileDir, launchElectron, removeProfile } from './helpers/electron';

/**
 * An edit of a conversation shown in the Changes tab, in the real app on the real machine host: a
 * replay whose Claude makes the edits and the failed command this test names before it answers
 * (`CONSOLA_TEST_TOOL_CALLS`), in a repository where the same three files are changed, each taller
 * than the view. Their rows say the lines each edit added and removed, and how the command failed.
 * Open in Changes, pressed with the tab closed, brings the file's header to the top of the list and
 * holds it there while the other files' diffs load; the first file's is at the list's very top; the
 * keyboard stays on the button; and once the person scrolls, the list stays where they put it.
 */

const REPLAY = path.resolve(__dirname, '../fixtures/machine-host-replay.cjs');
/** The `simple` fixture's message and the answer it records. */
const MESSAGE = 'Respond with the following text: fixture simple ok';
const ANSWER = 'fixture simple ok';
const FILES = ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts'];
const LINES = 120;

/** A `claude` that says its version, as the host's probes ask, and fails anything else. */
const FAKE_CLAUDE = [
  '#!/bin/sh',
  '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
  'exit 1',
  '',
].join('\n');

const pane = (page: Page) => page.locator('[data-conversation-pane]');
const list = (page: Page) => page.locator('.git-review-diff-list');
const section = (page: Page, file: string) =>
  list(page).locator(`.git-review-file-section[data-filepath="${file}"]`);

const lines = (word: string) =>
  Array.from({ length: LINES }, (_, index) => `// ${word} line ${index + 1}`);

/**
 * How far a file's section, its header first, is from the top of the list's view, in pixels. The
 * header itself would say too little: it stays at the top of a section scrolled past.
 */
const offsetOf = async (page: Page, file: string) => {
  const [inList, around] = await Promise.all([
    section(page, file).boundingBox(),
    list(page).boundingBox(),
  ]);
  return inList && around ? Math.abs(Math.round(inList.y - around.y)) : Number.NaN;
};

/** Every file's diff has loaded, so nothing changes height any more. */
const expectLoaded = async (page: Page) => {
  for (const file of FILES) {
    const word = path.basename(file, '.ts');
    await expect(list(page).getByText(`// ${word} line ${LINES}`, { exact: true })).toBeAttached();
  }
};

const resizeWindow = (app: ElectronApplication, by: number) =>
  app.evaluate(({ BrowserWindow }, by) => {
    const [window] = BrowserWindow.getAllWindows();
    const [width, height] = window.getSize();
    window.setSize(width, height + by);
  }, by);

test("an edit's Open in Changes brings its file to the top, and stays out of the person's way", async () => {
  test.setTimeout(180_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-open-changes-'));
  const folder = path.join(root, 'catalog-portal');
  fs.mkdirSync(path.join(folder, 'src'), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=Sprocket', '-c', 'user.email=dev@sprocket.test', ...args],
      { cwd: folder },
    );
  for (const file of FILES) {
    fs.writeFileSync(path.join(folder, file), `${lines(path.basename(file, '.ts')).join('\n')}\n`);
  }
  git('init', '--quiet', '--initial-branch=main');
  git('add', '.');
  git('commit', '--quiet', '-m', 'start');

  // Claude names files by their real path, the session by the path it was made with (on a Mac,
  // the temporary folder is a link).
  const real = fs.realpathSync(folder);
  const calls: unknown[] = FILES.map((file) => {
    const word = path.basename(file, '.ts');
    const before = `// ${word} line 2`;
    const changed = fs.readFileSync(path.join(folder, file), 'utf8').replace(before, 'changed();');
    fs.writeFileSync(path.join(folder, file), changed);
    return {
      name: 'Edit',
      input: { file_path: path.join(real, file), old_string: before, new_string: 'changed();' },
      content: `The file ${path.join(real, file)} has been updated successfully.`,
      result: {
        filePath: path.join(real, file),
        oldString: before,
        newString: 'changed();',
        originalFile: null,
        structuredPatch: [
          {
            oldStart: 1,
            oldLines: 3,
            newStart: 1,
            newLines: 3,
            lines: [` // ${word} line 1`, `-${before}`, '+changed();', ` // ${word} line 3`],
          },
        ],
        userModified: false,
        replaceAll: false,
      },
    };
  });
  calls.push({
    name: 'Bash',
    input: { command: 'pnpm test', description: 'Run the catalog tests' },
    content: 'Exit code 3\n2 tests failed',
    isError: true,
    result: 'Error: Exit code 3\n2 tests failed',
  });
  const callsFile = path.join(root, 'calls.json');
  fs.writeFileSync(callsFile, JSON.stringify(calls));
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });
  const userDataDir = createProfileDir();
  const { app, page } = await launchElectron({
    userDataDir,
    env: {
      CONSOLA_TEST_MACHINE_HOST: REPLAY,
      CONSOLA_E2E_NODE: process.execPath,
      CONSOLA_TEST_TOOL_CALLS: callsFile,
    },
  });
  try {
    await page.evaluate(
      async ({ folder, stub, config }) => {
        await window.harnessStateAPI.addHarness({
          id: 'sprocket',
          driverId: 'claude',
          name: 'Sprocket',
          binaryPath: stub,
          configDir: config,
          accentColor: '#555555',
        });
        const workspace = await window.workspaceAPI.createWorkspace(
          'Sprocket',
          folder,
          true,
          'sprocket',
        );
        await window.workspaceAPI.createSession(workspace.id, {
          name: 'Catalog edits',
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: 'open-in-changes',
          harnessId: 'sprocket',
          model: 'claude-sonnet-4-6',
          scopeId: workspace.scopes[0].id,
        });
      },
      { folder, stub, config: path.join(root, 'claude-config') },
    );
    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await page.locator('.session-nav-item').filter({ hasText: 'Catalog edits' }).click();
    await pane(page)
      .getByRole('button', { name: /Load the folder/ })
      .click({ timeout: 90_000 });
    const composer = pane(page).locator('.cui-composer textarea');
    await expect(composer).toBeVisible({ timeout: 90_000 });
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
    await composer.fill(MESSAGE);
    await composer.press('Enter');
    await expect(pane(page).locator('.cui-assistant-message > .cui-markdown').last()).toHaveText(
      ANSWER,
      { timeout: 60_000 },
    );
    await pane(page)
      .getByRole('button', { name: /^Worked/ })
      .click();
    await pane(page)
      .getByRole('button', { name: /^Changed 3 files/ })
      .click();

    // The rows say what each edit changed, and how the command failed.
    const row = (file: string) =>
      pane(page).getByRole('button', { name: new RegExp(`Edited .*${path.basename(file)}`) });
    for (const file of FILES) await expect(row(file)).toContainText('1 line added, 1 removed');
    await expect(pane(page).getByRole('button', { name: /^Run the catalog tests/ })).toContainText(
      'exit 3',
    );

    const openInChanges = async (file: string) => {
      const name = path.basename(file);
      if ((await row(file).getAttribute('aria-expanded')) !== 'true') await row(file).click();
      const button = pane(page)
        .locator('.cui-log-panel')
        .filter({ hasText: name })
        .getByRole('button', { name: 'Open in Changes' });
      await button.click();
      return button;
    };

    // The middle file, with Changes closed: its header comes to the top, and is still there once
    // the file above it has loaded and grown.
    await expect(list(page)).toHaveCount(0);
    const button = await openInChanges(FILES[1]);
    await expect(section(page, FILES[1])).toBeVisible({ timeout: 30_000 });
    await expectLoaded(page);
    await expect.poll(() => offsetOf(page, FILES[1])).toBeLessThanOrEqual(1);
    await expect(button).toBeFocused();

    // The first file: the list's very top, its first lines in sight.
    await openInChanges(FILES[0]);
    await expect.poll(() => offsetOf(page, FILES[0])).toBeLessThanOrEqual(1);
    expect(await list(page).evaluate((element) => element.scrollTop)).toBe(0);
    await expect(list(page).getByText('// alpha line 1', { exact: true })).toBeInViewport();

    // Held as the view changes height, until the person scrolls: then it stays where they are.
    await openInChanges(FILES[1]);
    await expect.poll(() => offsetOf(page, FILES[1])).toBeLessThanOrEqual(1);
    await resizeWindow(app, -60);
    await expect.poll(() => offsetOf(page, FILES[1])).toBeLessThanOrEqual(1);
    await list(page).hover();
    await page.mouse.wheel(0, 300);
    const scrolledTo = () => list(page).evaluate((element) => Math.round(element.scrollTop));
    const before = await scrolledTo();
    await expect.poll(scrolledTo).toBeGreaterThanOrEqual(before);
    await page.waitForTimeout(300);
    const settled = await scrolledTo();
    await resizeWindow(app, 60);
    await page.waitForTimeout(300);
    expect(await scrolledTo()).toBe(settled);
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
