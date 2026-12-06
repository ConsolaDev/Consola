import { expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  commandPaletteChord,
  createProfileDir,
  launchElectron,
  settingsChord,
} from './helpers/electron';

const STUB_GH_DIR = path.resolve(__dirname, '../fixtures/stub-gh');

/**
 * Seed a provider-bound v7 workspace directly into the profile. main/index.ts
 * appends ' Test' to the profile dir under NODE_ENV=test, so the file must
 * land there. Shape per the v7 record in src/shared/workspace.ts: `provider`
 * replaces `github`; `actions` and `sectionDefaults` are the two fields the
 * migration adds. `actions` seeds one real action (finding 2b's edit flow
 * needs a row to edit); `sectionDefaults` stays empty because nothing here
 * reads it.
 */
function seedWorkspaceState(userDataDir: string, scopeDir: string): string {
  const effective = `${userDataDir} Test`;
  fs.mkdirSync(effective, { recursive: true });
  const now = Date.now();
  const workspaceId = 'ws-settings-e2e';
  fs.writeFileSync(
    path.join(effective, 'workspaces.json'),
    JSON.stringify(
      {
        version: 7,
        workspaces: [
          {
            id: workspaceId,
            name: 'Sprocket',
            defaultHarnessId: 'default',
            scopes: [
              {
                id: 'scope-app',
                name: 'catalog-portal',
                path: scopeDir,
                isGitRepo: false,
                createdAt: now,
              },
            ],
            groups: [{ id: 'g-reviews', name: 'PR reviews', createdAt: now }],
            provider: { id: 'github', accountLogin: 'JaviDev', org: 'sprocket' },
            actions: [{ id: 'a-review', name: 'Review', appliesTo: ['pr'], prompt: 'Review it.' }],
            sectionDefaults: {},
            sessions: [],
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      null,
      2,
    ),
  );
  return workspaceId;
}

interface SeededAction {
  id?: string;
  name?: string;
  prompt?: string;
  groupId?: string;
}

/** Read back the persisted actions list, for asserting a write actually landed. */
function actionsIn(stateFile: string): SeededAction[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return parsed.workspaces?.[0]?.actions ?? [];
  } catch {
    return []; // mid-write; the poll comes back
  }
}

/**
 * Launch against a seeded profile with the stub gh on the path: the sidebar
 * primes the Inbox for a bound workspace, and that must never reach a real
 * gh from a test.
 */
async function launchSeeded(): Promise<{
  page: Page;
  app: ElectronApplication;
  /** workspaces.json for this run — asserting a write actually persisted. */
  stateFile: string;
  /** The profile dir, for a relaunch against the same state. */
  userDataDir: string;
  cleanup: () => Promise<void>;
}> {
  const userDataDir = createProfileDir();
  const scopeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-ws-settings-'));
  seedWorkspaceState(userDataDir, scopeDir);
  const stateFile = path.join(`${userDataDir} Test`, 'workspaces.json');
  const { app, page } = await launchElectron({
    userDataDir,
    env: {
      CONSOLA_GH_PATH: path.join(STUB_GH_DIR, 'gh'),
      PATH: `${STUB_GH_DIR}${path.delimiter}${process.env.PATH ?? ''}`,
    },
  });
  // Guaranteed by the caller's finally: a mid-test failure must not leave a
  // real Electron process running for the rest of the worker, nor its
  // profile behind in the OS temp dir.
  const cleanup = async () => {
    // A test that relaunched has already closed this one.
    await app.close().catch(() => undefined);
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(`${userDataDir} Test`, { recursive: true, force: true });
    fs.rmSync(scopeDir, { recursive: true, force: true });
  };
  return { page, app, stateFile, userDataDir, cleanup };
}

/** The seeded workspace stays available in the rail, including after a rename. */
function workspaceButton(page: Page) {
  return page
    .getByRole('navigation', { name: 'Workspaces', exact: true })
    .getByRole('button', { name: /^Sprocket/ });
}

test('workspace icons can be searched, selected, reloaded and reset', async ({}, testInfo) => {
  test.setTimeout(60_000);
  const { page, stateFile, cleanup } = await launchSeeded();
  try {
    await holdWorkspace(page);
    await expect(workspaceButton(page).locator('[data-workspace-icon]')).toHaveAttribute(
      'data-workspace-icon',
      'initial',
    );
    await expect(workspaceButton(page).locator('[data-workspace-icon]')).toHaveText('S');
    const openSettings = async () => {
      await page.getByRole('button', { name: / workspace menu$/ }).click();
      await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
      await page.getByRole('button', { name: 'Change workspace icon' }).click();
    };
    await openSettings();
    const picker = page.getByRole('dialog', { name: 'Workspace icon', exact: true });
    await picker.getByRole('tab', { name: 'Emojis', exact: true }).click();
    await page.screenshot({ path: testInfo.outputPath('workspace-icon-picker.png') });
    await picker.getByRole('searchbox').fill('rocket');
    await expect(picker.getByRole('group', { name: 'Emojis' }).getByRole('button')).toHaveCount(1);
    await picker.getByRole('button', { name: 'Rocket', exact: true }).click();
    await expect(picker).toBeHidden();
    await expect
      .poll(() => JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].icon)
      .toBe('emoji-rocket');
    await page
      .getByRole('dialog', { name: 'Settings', exact: true })
      .getByRole('button', { name: 'Close', exact: true })
      .click();
    await expect(workspaceButton(page).locator('[data-workspace-icon]')).toHaveAttribute(
      'data-workspace-icon',
      'emoji-rocket',
    );

    await page.reload();
    await workspaceButton(page).click();
    await expect(workspaceButton(page).locator('[data-workspace-icon]')).toHaveAttribute(
      'data-workspace-icon',
      'emoji-rocket',
    );
    await page.keyboard.press(commandPaletteChord());
    const palette = page.getByRole('dialog', { name: 'Command palette', exact: true });
    await palette.getByRole('combobox').fill('# Sprocket');
    await expect(
      palette.getByRole('option', { name: /Sprocket/ }).locator('[data-workspace-icon]'),
    ).toHaveAttribute('data-workspace-icon', 'emoji-rocket');
    // Escape first leaves the workspace search scope, then closes the palette.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();

    await openSettings();
    await picker.getByRole('tab', { name: 'Icons', exact: true }).click();
    await picker.getByRole('searchbox').fill('no matching icon');
    await expect(picker.getByText('No icons found.')).toBeVisible();
    await picker.getByRole('searchbox').fill('briefcase');
    await picker.getByRole('button', { name: 'Briefcase', exact: true }).click();
    await page.getByRole('button', { name: 'Change workspace icon' }).click();
    await expect(picker.getByRole('button', { name: 'Briefcase', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await picker.getByRole('button', { name: 'Reset to default' }).click();
    await expect
      .poll(() => JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].icon)
      .toBeUndefined();
    await page.getByRole('button', { name: 'Change workspace icon' }).click();
    await picker.getByRole('searchbox').press('Escape');
    await expect(picker).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change workspace icon' })).toBeFocused();
    await page
      .getByRole('dialog', { name: 'Settings', exact: true })
      .getByRole('button', { name: 'Close', exact: true })
      .click();
    await expect(workspaceButton(page).locator('[data-workspace-icon]')).toHaveAttribute(
      'data-workspace-icon',
      'initial',
    );
    await expect(workspaceButton(page).locator('[data-workspace-icon]')).toHaveText('S');
  } finally {
    await cleanup();
  }
});

test('custom workspace images preview, persist without the source file, and can be replaced or removed', async ({}, testInfo) => {
  test.setTimeout(60_000);
  const { page, stateFile, cleanup } = await launchSeeded();
  const imageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-icon-upload-'));
  try {
    await holdWorkspace(page);
    // A wide image exercises fitting and transparency, not just a square copy.
    const source = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 300;
      canvas.height = 150;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#159957';
      context.fillRect(0, 0, 300, 150);
      return canvas.toDataURL('image/png').split(',')[1];
    });
    const sourceFile = path.join(imageDir, 'my-logo.png');
    fs.writeFileSync(sourceFile, Buffer.from(source, 'base64'));
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
    await page.getByRole('button', { name: 'Change workspace icon' }).click();
    const picker = page.getByRole('dialog', { name: 'Workspace icon', exact: true });
    await picker.getByRole('tab', { name: 'Upload', exact: true }).click();
    const input = picker.getByLabel('Upload workspace image');
    await input.setInputFiles(sourceFile);
    await expect(picker.getByRole('button', { name: 'Use image', exact: true })).toBeEnabled();
    const preview = picker.locator('.ws-icon-upload-preview img');
    await expect
      .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(128);
    const pixels = await preview.evaluate((img: HTMLImageElement) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      const context = canvas.getContext('2d')!;
      context.drawImage(img, 0, 0);
      return {
        cornerAlpha: context.getImageData(0, 0, 1, 1).data[3],
        center: Array.from(context.getImageData(64, 64, 1, 1).data),
      };
    });
    expect(pixels).toEqual({ cornerAlpha: 0, center: [21, 153, 87, 255] });
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].icon).toBeUndefined();
    await page.screenshot({ path: testInfo.outputPath('custom-workspace-icon.png') });
    await picker.getByRole('button', { name: 'Use image', exact: true }).click();
    await expect(picker).toBeHidden();
    const storedIcon = JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].icon;
    expect(storedIcon).toMatchObject({
      type: 'image',
      dataUrl: expect.stringMatching(/^data:image\/png;base64,/),
    });
    fs.unlinkSync(sourceFile);
    await page.reload();
    await workspaceButton(page).click();
    await expect
      .poll(() =>
        workspaceButton(page)
          .locator('img')
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBe(128);
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
    await page.getByRole('button', { name: 'Change workspace icon' }).click();
    await expect(picker.getByRole('tab', { name: 'Upload', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    );

    // Bad uploads leave the saved image intact and allow another attempt.
    await input.setInputFiles({
      name: 'broken.png',
      mimeType: 'image/png',
      buffer: Buffer.from('broken'),
    });
    await expect(picker.getByRole('alert')).toHaveText(
      'This image could not be opened. Try another file.',
    );
    await input.setInputFiles({
      name: 'large.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
    });
    await expect(picker.getByRole('alert')).toHaveText('Choose an image smaller than 5 MB.');
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].icon).toEqual(storedIcon);

    const replacement = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d')!;
      context.fillStyle = '#cc2244';
      context.fillRect(0, 0, 64, 64);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    await input.setInputFiles({
      name: 'replacement.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from(replacement, 'base64'),
    });
    await expect(picker.getByRole('button', { name: 'Use image', exact: true })).toBeEnabled();
    await picker.getByRole('button', { name: 'Use image', exact: true }).click();
    await expect(picker).toBeHidden();
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].icon.dataUrl).not.toBe(
      storedIcon.dataUrl,
    );
    await page.getByRole('button', { name: 'Change workspace icon' }).click();
    await picker.getByRole('button', { name: 'Reset to default' }).click();
    await expect(picker).toBeHidden();
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].icon).toBeUndefined();
  } finally {
    await cleanup();
    fs.rmSync(imageDir, { recursive: true, force: true });
  }
});

/** Hold the seeded workspace through the real switcher UI (windows.spec.ts precedent). */
async function holdWorkspace(page: Page): Promise<void> {
  await workspaceButton(page).click();
  await expect(workspaceButton(page)).toHaveAttribute('aria-current', 'true');
}

test('the workspace rail sits beside Home, adds workspaces, and stays available with the sidebar hidden', async ({}, testInfo) => {
  const { app, page, cleanup } = await launchSeeded();
  const addedFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-added-workspace-'));
  const addedName = path.basename(addedFolder);
  try {
    await holdWorkspace(page);
    const rail = page.getByRole('navigation', { name: 'Workspaces', exact: true });
    const home = page.getByRole('navigation', { name: 'Main navigation', exact: true });
    const railBox = (await rail.boundingBox())!;
    const homeBox = (await home.boundingBox())!;
    expect(railBox.x + railBox.width).toBeLessThanOrEqual(homeBox.x);
    const searchRowBox = (await page.locator('.sidebar-search').boundingBox())!;
    expect(homeBox.y).toBeGreaterThanOrEqual(searchRowBox.y + searchRowBox.height);
    await expect(
      page.locator('.sidebar').getByRole('navigation', { name: 'Main navigation' }),
    ).toBeVisible();
    await expect(home.locator('[data-workspace-icon]')).toHaveCount(0);
    const modifier = process.platform === 'darwin' ? 'Meta' : 'Control';
    const modifierLabel = process.platform === 'darwin' ? '⌘' : 'Ctrl';
    await page.mouse.move(500, 400);
    await workspaceButton(page).hover();
    await expect(page.getByRole('tooltip')).toContainText('Sprocket');
    await expect(page.locator('.workspace-tooltip-shortcut').first().locator('kbd')).toHaveText([
      modifierLabel,
      '1',
    ]);
    await expect(workspaceButton(page)).toHaveAttribute('aria-keyshortcuts', `${modifier}+1`);
    await page.screenshot({
      path: testInfo.outputPath('workspace-tooltip.png'),
      animations: 'disabled',
    });
    await page.mouse.move(500, 400);

    // Drive the + button through the New workspace dialog and the real folder picker.
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, addedFolder);
    await rail.getByRole('button', { name: 'Add workspace', exact: true }).click();
    const setup = page.getByRole('dialog', { name: 'New workspace' });
    await setup.getByRole('button', { name: 'Next' }).click();
    await setup.getByLabel('Workspace name').fill(addedName);
    await setup.getByRole('button', { name: 'Next' }).click();
    await setup.getByRole('button', { name: /Choose folders/ }).click();
    await setup.getByRole('button', { name: 'Create workspace' }).click();
    await expect(setup).toHaveCount(0);
    const added = rail.getByRole('button', { name: addedName, exact: true });
    await expect(added).toHaveAttribute('aria-current', 'true');
    await expect(rail.getByRole('button')).toHaveCount(4);
    await expect(added).toHaveAttribute('aria-keyshortcuts', `${modifier}+2`);
    await added.hover();
    await expect(page.getByRole('tooltip')).toContainText(addedName);
    await expect(page.locator('.workspace-tooltip-shortcut').first().locator('kbd')).toHaveText([
      modifierLabel,
      '2',
    ]);
    await page.mouse.move(500, 400);
    const addedBox = (await added.boundingBox())!;
    const plusBox = (await rail.getByRole('button', { name: 'Add workspace' }).boundingBox())!;
    expect(plusBox.y).toBeGreaterThan(addedBox.y + addedBox.height);
    await page.getByRole('button', { name: `${addedName} workspace menu`, exact: true }).click();
    await expect(page.locator('.workspace-menu-title')).toHaveText(addedName);
    await page.keyboard.press('Escape');

    // Workspace shortcuts also work while a sidebar control has focus.
    await page.getByRole('button', { name: `${addedName} workspace menu`, exact: true }).focus();
    await page.keyboard.press(`${modifier}+Digit2`);
    await expect(added).toHaveAttribute('aria-current', 'true');
    await page.keyboard.press(`${modifier}+Digit1`);
    await expect(workspaceButton(page)).toHaveAttribute('aria-current', 'true');
    await expect(added).not.toHaveAttribute('aria-current', 'true');
    await page.keyboard.press(`${modifier}+Shift+Digit2`);
    await expect(workspaceButton(page)).toHaveAttribute('aria-current', 'true');
    await page.keyboard.press(`${modifier}+Digit9`);
    await expect(workspaceButton(page)).toHaveAttribute('aria-current', 'true');
    await page.keyboard.press(`${modifier}+Digit2`);
    await expect(added).toHaveAttribute('aria-current', 'true');
    await page.keyboard.press(`${modifier}+Digit1`);
    const menuButton = page.getByRole('button', { name: 'Sprocket workspace menu', exact: true });
    await menuButton.click();
    await expect(page.locator('.workspace-menu-title')).toHaveText('Sprocket');
    await expect(page.locator('.workspace-menu-summary')).toHaveText('1 scope · 0 sessions');
    await page.screenshot({
      path: testInfo.outputPath('workspace-menu.png'),
      animations: 'disabled',
    });
    await page.keyboard.press('Escape');
    await expect(menuButton).toBeFocused();

    await menuButton.press('Enter');
    await page.getByRole('menuitem', { name: 'Tools', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await page.getByRole('menuitem', { name: 'Actions…', exact: true }).click();
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(modal.locator('.settings-modal-nav-item.active')).toHaveText('Actions');
    await expect
      .poll(() => modal.evaluate((element) => element.contains(document.activeElement)))
      .toBe(true);

    // A workspace section never outlives the window's move to another
    // workspace: the dialog closes rather than edit the one just left.
    await page.keyboard.press(`${modifier}+Digit2`);
    await expect(modal).toBeHidden();
    await expect(added).toHaveAttribute('aria-current', 'true');

    // An app-wide section has nothing to protect, so it stays open across the
    // same move, and the Workspace group follows the window.
    await page.keyboard.press(settingsChord());
    await modal.getByRole('button', { name: 'Appearance', exact: true }).click();
    await expect(
      modal.getByRole('group', { name: `Workspace · ${addedName}`, exact: true }),
    ).toBeVisible();
    await page.keyboard.press(`${modifier}+Digit1`);
    await expect(
      modal.getByRole('group', { name: 'Workspace · Sprocket', exact: true }),
    ).toBeVisible();
    await expect(modal.locator('.settings-modal-nav-item.active')).toHaveText('Appearance');
    await modal.getByRole('button', { name: 'Close', exact: true }).click();

    await page.locator('.sidebar-toggle').click();
    await expect(page.locator('.sidebar')).toHaveCount(0);
    await expect(rail).toBeVisible();
    await expect(rail.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
    await menuButton.click();
    await page.getByRole('menuitem', { name: 'Manage scopes…', exact: true }).click();
    await expect(modal.locator('.settings-modal-nav-item.active')).toHaveText('Scopes');
    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await page.keyboard.press(`${modifier}+Digit2`);
    await expect(added).toHaveAttribute('aria-current', 'true');
    await page.locator('.sidebar-toggle').click();
    await page.screenshot({
      path: testInfo.outputPath('workspace-rail.png'),
      animations: 'disabled',
    });
  } finally {
    await cleanup();
    fs.rmSync(addedFolder, { recursive: true, force: true });
  }
});

test('one Settings dialog lists the app, the workspace and Updates, whichever door opened it', async ({}, testInfo) => {
  test.setTimeout(60_000);
  const { page, cleanup } = await launchSeeded();
  try {
    await holdWorkspace(page);

    // The workspace menu is a door straight to the workspace's own sections.
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();

    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(modal).toBeVisible();
    await expect(modal.locator('.settings-modal-nav-item.active')).toHaveText('General');
    // The keyboard starts on the section the door opened, not the top of the list.
    await expect(modal.getByRole('button', { name: 'General', exact: true })).toBeFocused();

    // Each group says whose settings these are; the workspace's names it.
    const appGroup = modal.getByRole('group', { name: 'App', exact: true });
    await expect(appGroup.locator('.settings-modal-nav-item')).toHaveText([
      'Appearance',
      'Sessions',
      'Browser links',
      'Harnesses',
      'Keyboard shortcuts',
    ]);
    const workspaceGroup = modal.getByRole('group', { name: 'Workspace · Sprocket', exact: true });
    await expect(workspaceGroup.locator('.settings-modal-nav-item')).toHaveText([
      'General',
      'Sessions',
      'Scopes',
      'GitHub', // providerNavLabel: the bound provider's display name
      'Actions',
      'Labels',
      'Worktrees',
      'Secrets',
      'Browser',
      'Danger zone',
    ]);

    // Updates belongs to neither group: it is the last entry, alone at the
    // bottom edge of the list.
    const nav = modal.getByRole('navigation', { name: 'Settings sections', exact: true });
    await expect(nav.locator('.settings-modal-nav-item').last()).toHaveText('Updates');
    await expect(nav.locator('.settings-modal-nav-item')).toHaveCount(16);
    const navBox = (await nav.boundingBox())!;
    const updatesBox = (await nav
      .getByRole('button', { name: 'Updates', exact: true })
      .boundingBox())!;
    const dangerBox = (await nav
      .getByRole('button', { name: 'Danger zone', exact: true })
      .boundingBox())!;
    expect(updatesBox.y).toBeGreaterThan(dangerBox.y + dangerBox.height);
    expect(navBox.y + navBox.height - (updatesBox.y + updatesBox.height)).toBeLessThan(24);

    // Nothing sends the person to another dialog any more.
    await expect(modal.getByText('Workspace settings are in the workspace menu')).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath('settings-workspace-general.png'),
      animations: 'disabled',
    });

    // General lands first: the manifest with the name editable in place.
    await expect(modal.getByLabel('Workspace name')).toHaveValue('Sprocket');

    await modal.getByRole('button', { name: 'Scopes', exact: true }).click();
    await expect(modal.locator('.ws-row-name', { hasText: 'catalog-portal' })).toBeVisible();

    await modal.getByRole('button', { name: 'Danger zone', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Delete workspace…' })).toBeVisible();

    // An app-wide section is one click away in the same list.
    await modal.getByRole('button', { name: 'Harnesses', exact: true }).click();
    await expect(modal.getByRole('heading', { name: 'Harnesses', exact: true })).toBeVisible();
    await expect(modal.getByRole('button', { name: 'Delete workspace…' })).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath('settings-app-harnesses.png'),
      animations: 'disabled',
    });

    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(modal).toBeHidden();

    // The chord reopens the same dialog where this window left it.
    await page.keyboard.press(settingsChord());
    await expect(modal).toBeVisible();
    await expect(modal.locator('.settings-modal-nav-item.active')).toHaveText('Harnesses');
    await expect(workspaceGroup).toBeVisible();

    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(modal).toBeHidden();
  } finally {
    await cleanup();
  }
});

test('the rail gear opens Settings on Appearance with no Workspace group until a workspace is open; a rename shows in the group heading, the Actions panel edits, and deleting the workspace closes the dialog', async () => {
  test.setTimeout(60_000);
  const { page, stateFile, cleanup } = await launchSeeded();
  try {
    // The workspace rail footer gear is the other door into Settings, landing
    // on Appearance. No workspace is held yet, so there is nothing for a
    // Workspace group to edit and the list leaves it out.
    await page.getByRole('button', { name: /^Settings/ }).click();
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(modal).toBeVisible();
    await expect(modal.locator('.settings-modal-nav-item.active')).toHaveText('Appearance');
    await expect(modal.locator('.settings-modal-nav-item')).toHaveText([
      'Appearance',
      'Sessions',
      'Browser links',
      'Harnesses',
      'Keyboard shortcuts',
      'Updates',
    ]);
    await expect(modal.getByRole('group', { name: /^Workspace/ })).toHaveCount(0);
    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(modal).toBeHidden();

    await holdWorkspace(page);
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();

    await expect(modal).toBeVisible();
    await expect(
      modal.getByRole('group', { name: 'Workspace · Sprocket', exact: true }),
    ).toBeVisible();

    // General: Enter commits the draft, same as ManifestHeader's own
    // keydown handler, and the group heading follows immediately.
    await modal.getByLabel('Workspace name').fill('Sprocket Renamed');
    await modal.getByLabel('Workspace name').press('Enter');
    await expect(
      modal.getByRole('group', { name: 'Workspace · Sprocket Renamed', exact: true }),
    ).toBeVisible();

    // The switcher trigger picks up the new name too — checked with the
    // modal closed, since Radix hides the rest of the page from the
    // accessibility tree while a dialog is open.
    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(modal).toBeHidden();
    await expect(workspaceButton(page)).toHaveAccessibleName('Sprocket Renamed');
    await expect(
      page.getByRole('button', { name: 'Sprocket Renamed workspace menu', exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
    await expect(modal).toBeVisible();

    // Actions now renders the real panel; the fixture seeds one action.
    await modal.getByRole('button', { name: 'Actions', exact: true }).click();
    const actionsPanel = modal.getByTestId('actions-panel');
    await expect(actionsPanel).toBeVisible();
    await expect(actionsPanel.locator('.ws-action-name')).toHaveText('Review');

    // Finding 2b: Edit opens the row's editor; renaming and Save commit the
    // whole write, and both the row and the persisted state show it.
    await actionsPanel.getByRole('button', { name: 'Edit Review', exact: true }).click();
    const nameInput = actionsPanel.getByLabel('Action name');
    await expect(nameInput).toHaveValue('Review');
    await nameInput.fill('Review carefully');
    await actionsPanel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(actionsPanel.locator('.ws-action-name')).toHaveText('Review carefully');
    await expect
      .poll(() => actionsIn(stateFile).find((action) => action.id === 'a-review')?.name, {
        timeout: 10_000,
      })
      .toBe('Review carefully');

    // Editing again and clearing the prompt is refused client-side: the
    // inline error appears and the editor (the name input) stays mounted
    // rather than closing over the rejection.
    await actionsPanel.getByRole('button', { name: 'Edit Review carefully', exact: true }).click();
    await actionsPanel.getByLabel('Action prompt').fill('');
    await actionsPanel.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(actionsPanel.getByText('An action needs a prompt.')).toBeVisible();
    await expect(actionsPanel.getByLabel('Action name')).toBeVisible();

    // Danger zone: Cancel on the confirmation leaves the dialog open with
    // Danger zone still the active section.
    await modal.getByRole('button', { name: 'Danger zone', exact: true }).click();
    await modal.getByRole('button', { name: 'Delete workspace…' }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete “Sprocket Renamed”?', exact: true });
    await expect(confirm).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(confirm).toBeHidden();
    await expect(modal).toBeVisible();
    await expect(modal.locator('.settings-modal-nav-item.active')).toHaveText('Danger zone');

    // Confirming takes the workspace away, and the dialog with it: its
    // sections have nothing left to edit.
    await modal.getByRole('button', { name: 'Delete workspace…' }).click();
    await confirm.getByRole('button', { name: 'Delete workspace', exact: true }).click();
    await expect(modal).toBeHidden();
    await expect
      .poll(() => JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces.length)
      .toBe(0);
  } finally {
    await cleanup();
  }
});

test('the Labels panel makes a label without leaving Settings, and the filter bar lists it', async () => {
  test.setTimeout(60_000);
  const { page, stateFile, cleanup } = await launchSeeded();
  const savedLabels = () => JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].labels;
  try {
    await holdWorkspace(page);
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();

    // The seeded v7 group arrived as a label of the same name.
    const modal = page.getByRole('dialog');
    await modal.getByRole('button', { name: 'Labels', exact: true }).click();
    await expect(modal.locator('.ws-row-name')).toHaveCount(1);

    await modal.getByRole('button', { name: 'Add label' }).click();
    const dialog = page.getByRole('dialog', { name: 'New label' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Name').fill('CI fixes');
    await dialog.getByRole('button', { name: 'Create' }).click();

    await expect(dialog).toBeHidden();
    await expect(modal.locator('.ws-row-name')).toHaveCount(2);
    await expect(modal.locator('.ws-row-name').filter({ hasText: 'CI fixes' })).toHaveCount(1);
    await expect
      .poll(() => savedLabels().map((label: { name: string }) => label.name))
      .toContain('CI fixes');
    // A label, not a group: nothing is written that no screen could show.
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].groups).toHaveLength(1);

    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Filter sessions', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: /CI fixes/ })).toBeVisible();
  } finally {
    await cleanup();
  }
});

test('deleting a label from the Labels panel leaves its sessions in place, without it', async () => {
  test.setTimeout(60_000);
  const { page, stateFile, cleanup } = await launchSeeded();
  const saved = () => JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0];
  try {
    await holdWorkspace(page);
    const workspaceId = saved().id;
    const created = await page.evaluate(
      async ([id]) => {
        const snapshot = await window.workspaceAPI.getSnapshot();
        const workspace = snapshot.workspaces.find(
          (candidate: { id: string }) => candidate.id === id,
        )!;
        const session = await window.workspaceAPI.createSession(id, {
          name: 'Tagged session',
          instanceId: 'tagged-1',
          scopeId: workspace.scopes[0].id,
          workspaceId: id,
          harnessId: 'default',
        });
        if (!session) throw new Error('Session creation failed');
        await window.workspaceAPI.assignLabel(id, session.id, 'g-reviews');
        return session.id;
      },
      [workspaceId] as const,
    );
    await expect
      .poll(() => saved().sessions.find((s: { id: string }) => s.id === created)?.labelIds)
      .toEqual(['g-reviews']);

    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
    const modal = page.getByRole('dialog');
    await modal.getByRole('button', { name: 'Labels', exact: true }).click();
    await expect(modal.locator('.ws-row-chip')).toHaveText('1 session');
    await modal.getByRole('button', { name: 'Delete label PR reviews' }).click();

    await expect(modal.locator('.ws-row-name')).toHaveCount(0);
    await expect.poll(() => saved().labels).toEqual([]);
    const survivor = saved().sessions.find((s: { id: string }) => s.id === created);
    expect(survivor).toBeDefined();
    expect(survivor.labelIds).toBeUndefined();
  } finally {
    await cleanup();
  }
});

test('an action can be pointed at a group, and says so on its row', async () => {
  test.setTimeout(60_000);
  const { page, stateFile, cleanup } = await launchSeeded();
  try {
    await holdWorkspace(page);
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();

    const modal = page.getByRole('dialog');
    await modal.getByRole('button', { name: 'Actions', exact: true }).click();
    const actionsPanel = modal.getByTestId('actions-panel');
    // Nothing is routed to start with, so no row says where it lands.
    await expect(actionsPanel.locator('.ws-action-group')).toHaveCount(0);

    await actionsPanel.getByRole('button', { name: 'Edit Review', exact: true }).click();
    await actionsPanel
      .getByLabel('Group this action lands sessions in')
      .selectOption({ label: 'PR reviews' });
    await actionsPanel.getByRole('button', { name: 'Save', exact: true }).click();

    await expect(actionsPanel.locator('.ws-action-group')).toHaveText('→ PR reviews');
    await expect
      .poll(() => actionsIn(stateFile).find((action) => action.id === 'a-review')?.groupId, {
        timeout: 10_000,
      })
      .toBe('g-reviews');
  } finally {
    await cleanup();
  }
});

test('the command palette offers Workspace settings… for the held workspace', async () => {
  test.setTimeout(60_000);
  const { page, cleanup } = await launchSeeded();
  try {
    await holdWorkspace(page);

    await page.keyboard.press(commandPaletteChord());
    const palette = page.getByRole('dialog', { name: 'Command palette', exact: true });
    await expect(palette).toBeVisible();
    await palette.getByRole('combobox').fill('workspace settings');
    // The row's accessible name is its label plus its context ("… Sprocket"),
    // so this match is deliberately not exact.
    await palette.getByRole('option', { name: 'Workspace settings…' }).click();

    await expect(palette).toBeHidden();
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(modal).toBeVisible();
    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(modal).toBeHidden();
  } finally {
    await cleanup();
  }
});

test('scope deletion requires typing delete, stops its sessions and preserves workspace groups', async () => {
  test.setTimeout(60_000);
  const { page, app, stateFile, cleanup } = await launchSeeded();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-delete-scope-'));
  const stub = path.join(root, 'agent.sh');
  fs.writeFileSync(stub, '#!/bin/sh\nprintf "Agent ready\\n"\nexec sleep 300\n', { mode: 0o755 });
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    // Only a window that holds a session's workspace may attach to its shell.
    await holdWorkspace(page);
    const seeded = await page.evaluate(
      async ({ root, stub }) => {
        const workspace = (await window.workspaceAPI.getSnapshot()).workspaces[0];
        await window.workspaceAPI.setProviderBinding(workspace.id, null);
        await window.harnessStateAPI.addHarness({
          id: 'scope-delete-test',
          driverId: 'claude',
          name: 'Stub',
          binaryPath: stub,
          accentColor: '#555555',
        });
        const other = await window.workspaceAPI.addScope(workspace.id, {
          name: 'Other scope',
          path: root,
          isGitRepo: false,
        });
        const groupId = workspace.groups[0].id;
        const sessions = [];
        for (const fields of [
          {
            name: 'Ungrouped session',
            instanceId: 'scope-ungrouped',
            scopeId: workspace.scopes[0].id,
          },
          {
            name: 'Grouped session',
            instanceId: 'scope-grouped',
            scopeId: workspace.scopes[0].id,
            groupId,
          },
          { name: 'Surviving session', instanceId: 'scope-survivor', scopeId: other.id, groupId },
        ]) {
          const session = await window.workspaceAPI.createSession(workspace.id, {
            ...fields,
            workspaceId: workspace.id,
            harnessId: 'scope-delete-test',
          });
          if (!session) throw new Error('Session creation failed');
          sessions.push(session);
          await window.terminalAPI.create({
            instanceId: session.instanceId,
            workspaceId: workspace.id,
            cwd: session.scopeId === other.id ? root : workspace.scopes[0].path,
            claudeSessionId: session.claudeSessionId,
            resume: false,
            binaryOverride: stub,
          });
        }
        await window.shellAPI.attach({
          instanceId: 'scope-ungrouped',
          terminalId: '1',
          cols: 80,
          rows: 24,
        });
        return {
          workspaceId: workspace.id,
          scopePath: workspace.scopes[0].path,
          other,
          sessions,
          groups: workspace.groups,
        };
      },
      { root, stub },
    );
    const pidFile = path.join(root, 'shell.pid');
    await page.evaluate((pidFile) => {
      window.shellAPI.input('scope-ungrouped', '1', `printf '%s' "$$" > '${pidFile}'\r`);
    }, pidFile);
    await expect.poll(() => fs.existsSync(pidFile)).toBe(true);
    const shellPid = Number(fs.readFileSync(pidFile, 'utf8'));
    expect(alive(shellPid)).toBe(true);

    await holdWorkspace(page);
    await page.locator('.session-nav-item').filter({ hasText: 'Ungrouped session' }).click();
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await modal.getByRole('button', { name: 'Scopes', exact: true }).click();
    await expect(modal.getByText(/Close or delete its/)).toHaveCount(0);
    const remove = modal.getByRole('button', { name: 'Delete scope catalog-portal' });
    await expect(remove).toBeEnabled();
    await remove.click();
    const confirmation = page.getByRole('dialog', { name: 'Delete scope “catalog-portal”?' });
    const input = confirmation.getByLabel('Type delete to confirm');
    const confirm = confirmation.getByRole('button', { name: 'Delete scope', exact: true });
    await expect(confirmation).toContainText('all 2 of its sessions');
    await expect(confirmation).toContainText(
      'Running sessions will be stopped. This cannot be undone.',
    );
    await expect(confirm).toBeDisabled();
    for (const value of ['DELETE', 'delete ', 'delet']) {
      await input.fill(value);
      await expect(confirm).toBeDisabled();
    }
    await input.fill('delete');
    await expect(confirm).toBeEnabled();
    await expect(confirm).toHaveClass('dialog-button-danger');
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].sessions).toHaveLength(3);
    expect(alive(shellPid)).toBe(true);
    await remove.click();
    await expect(input).toHaveValue('');
    await expect(confirm).toBeDisabled();
    await input.fill('delete');
    await confirmation.screenshot({
      path: test.info().outputPath('delete-scope-confirmation.png'),
    });
    await confirm.click();
    await expect(confirmation).toBeHidden();
    await expect(remove).toHaveCount(0);
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0];
    expect(saved.scopes).toEqual([seeded.other]);
    expect(saved.sessions.map((session: { id: string }) => session.id)).toEqual([
      seeded.sessions[2].id,
    ]);
    expect(saved.groups).toEqual(seeded.groups);
    expect(fs.existsSync(seeded.scopePath)).toBe(true);
    await expect.poll(() => alive(shellPid)).toBe(false);
    const terminals = await page.evaluate(() => window.terminalAPI.getStatusSnapshot());
    expect(terminals).not.toHaveProperty('scope-ungrouped');
    expect(terminals).not.toHaveProperty('scope-grouped');
    expect(terminals).toHaveProperty('scope-survivor');
    await expect(
      page.evaluate(() =>
        window.shellAPI.attach({
          instanceId: 'scope-ungrouped',
          terminalId: '1',
          cols: 80,
          rows: 24,
        }),
      ),
    ).rejects.toThrow('Session no longer exists');
    // Clearing the deleted active session also closes settings on navigation.
    await expect(modal).toBeHidden();
    await expect(page.locator('.terminal-surface')).toHaveCount(0);
    await expect(page.getByText('Session not found', { exact: true })).toHaveCount(0);
    await expect(
      page.locator('.session-nav-item').filter({ hasText: 'Grouped session' }),
    ).toHaveCount(0);
    await expect(
      page.locator('.session-nav-item').filter({ hasText: 'Surviving session' }),
    ).toBeVisible();

    // The last scope can go too, including its still-running grouped session.
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
    await modal.getByRole('button', { name: 'Scopes', exact: true }).click();
    await modal.getByRole('button', { name: 'Delete scope Other scope', exact: true }).click();
    const lastConfirmation = page.getByRole('dialog', { name: 'Delete scope “Other scope”?' });
    await expect(
      lastConfirmation.getByRole('button', { name: 'Delete scope', exact: true }),
    ).toBeDisabled();
    await lastConfirmation.getByLabel('Type delete to confirm').fill('delete');
    await lastConfirmation.getByRole('button', { name: 'Delete scope', exact: true }).click();
    await expect(
      modal.getByText('No scopes yet. Add a scope to start a session in this workspace.'),
    ).toBeVisible();
    const empty = JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0];
    expect(empty.id).toBe(seeded.workspaceId);
    expect(empty.scopes).toEqual([]);
    expect(empty.sessions).toEqual([]);
    expect(empty.groups).toEqual(seeded.groups);
    expect(await page.evaluate(() => window.terminalAPI.getStatusSnapshot())).not.toHaveProperty(
      'scope-survivor',
    );
    expect(fs.existsSync(root)).toBe(true);
    await modal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(
      page
        .locator('.workspace-empty-view')
        .getByRole('button', { name: 'New session', exact: true }),
    ).toBeDisabled();

    await page.reload();
    await holdWorkspace(page);
    await expect(
      page
        .locator('.workspace-empty-view')
        .getByRole('button', { name: 'New session', exact: true }),
    ).toBeDisabled();
    await expect(workspaceButton(page)).toHaveAttribute('aria-current', 'true');
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, root);
    // The empty list offers the way back as well as the scope row's menu.
    await page
      .locator('.sidebar-sessions')
      .getByRole('button', { name: 'Add a scope', exact: true })
      .click();
    await expect(
      page
        .locator('.workspace-empty-view')
        .getByRole('button', { name: 'New session', exact: true }),
    ).toBeEnabled();
    await expect(page.locator('.sidebar-scope-filter')).toContainText('All scopes');
    await expect(page.getByRole('region', { name: 'Before your first session' })).toContainText(
      `Runs in the ${path.basename(root)} scope`,
    );
    const restored = JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0];
    expect(restored.scopes).toHaveLength(1);
    expect(restored.groups).toEqual(seeded.groups);
  } finally {
    await cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('scope editing saves name and location together, supports cancel, and exposes removal', async () => {
  test.setTimeout(60_000);
  const { page, app, stateFile, cleanup } = await launchSeeded();
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-relocated-'));
  try {
    const before = JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0];
    fs.rmSync(before.scopes[0].path, { recursive: true, force: true });
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, destination);
    await holdWorkspace(page);
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
    const modal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await modal.getByRole('button', { name: 'Scopes', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Delete scope catalog-portal' })).toBeEnabled();
    await expect(modal.getByText('Add another scope before removing this one.')).toHaveCount(0);
    await modal.getByRole('button', { name: 'Edit scope catalog-portal' }).click();
    const editor = modal.getByRole('form');
    await modal.screenshot({ path: test.info().outputPath('scope-editor.png') });
    await editor.getByLabel('Name', { exact: true }).fill('Moved project');
    await editor.getByRole('button', { name: 'Choose folder…' }).click();
    await expect(editor.getByLabel('Folder location')).toHaveValue(destination);
    // Choosing a folder is a draft until Save.
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].scopes[0]).toEqual(
      before.scopes[0],
    );
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(modal.locator('.ws-row-path')).toHaveText(before.scopes[0].path);

    await modal.getByRole('button', { name: 'Edit scope catalog-portal' }).click();
    await editor.getByLabel('Name', { exact: true }).fill('Moved project');
    await editor.getByRole('button', { name: 'Choose folder…' }).click();
    await editor.getByRole('button', { name: 'Save changes' }).click();
    await expect(editor).toBeHidden();
    await expect(modal.locator('.ws-row-path')).toHaveText(destination);
    await expect
      .poll(() => JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].scopes[0])
      .toEqual({ ...before.scopes[0], name: 'Moved project', path: destination });

    await modal.getByRole('button', { name: 'Edit scope Moved project' }).click();
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
    });
    await editor.getByRole('button', { name: 'Choose folder…' }).click();
    await expect(editor.getByLabel('Folder location')).toHaveValue(destination);
    await editor.getByLabel('Folder location').fill(path.join(destination, 'missing'));
    await editor.getByRole('button', { name: 'Save changes' }).click();
    await expect(editor.getByRole('alert')).toContainText('Choose an existing folder.');
    await editor.getByRole('button', { name: 'Cancel', exact: true }).click();

    // The only scope can be deleted even when it has no sessions.
    await expect(modal.getByRole('button', { name: 'Delete scope Moved project' })).toBeEnabled();
    await modal.getByRole('button', { name: 'Delete scope Moved project' }).click();
    const confirmation = page.getByRole('dialog', { name: 'Delete scope “Moved project”?' });
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Edit scope Moved project' })).toBeVisible();
    await modal.getByRole('button', { name: 'Delete scope Moved project' }).click();
    await expect(
      confirmation.getByRole('button', { name: 'Delete scope', exact: true }),
    ).toBeDisabled();
    await confirmation.getByLabel('Type delete to confirm').fill('delete');
    await confirmation.getByRole('button', { name: 'Delete scope', exact: true }).click();
    await expect(modal.getByRole('button', { name: 'Edit scope Moved project' })).toBeHidden();
    await expect(
      modal.getByText('No scopes yet. Add a scope to start a session in this workspace.'),
    ).toBeVisible();
    expect(fs.existsSync(destination)).toBe(true);
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].scopes).toEqual([]);
    expect(JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].sessions).toEqual(
      before.sessions,
    );
  } finally {
    await cleanup();
    fs.rmSync(destination, { recursive: true, force: true });
  }
});

test('label emojis can be searched, cancelled, saved, reloaded and removed', async ({}, testInfo) => {
  test.setTimeout(60_000);
  const { page, stateFile, cleanup } = await launchSeeded();
  const savedLabel = () => JSON.parse(fs.readFileSync(stateFile, 'utf8')).workspaces[0].labels?.[0];
  try {
    await holdWorkspace(page);
    // Labels are managed in Workspace settings, and from the filter bar.
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
    const settings = page.getByRole('dialog').first();
    await settings.getByRole('button', { name: 'Labels', exact: true }).click();
    const labelEmoji = settings.locator('.ws-row-icon .group-emoji');
    const openEdit = async () => {
      await settings.getByRole('button', { name: 'Rename label PR reviews' }).click();
    };
    await openEdit();
    const dialog = page.getByRole('dialog', { name: 'Edit label', exact: true });
    await dialog.getByRole('button', { name: 'Choose label emoji' }).click();
    const picker = page.getByRole('dialog', { name: 'Label emoji', exact: true });
    await picker.locator('input[type="search"]').fill('sweden');
    await page.screenshot({ path: testInfo.outputPath('label-emoji-picker.png') });
    await picker.getByRole('button', { name: '🇸🇪', exact: true }).click();
    await expect(picker).toBeHidden();
    await expect(dialog.getByRole('button', { name: 'Change label emoji' })).toHaveText('🇸🇪');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(savedLabel()?.emoji).toBeUndefined();

    await openEdit();
    await dialog.getByRole('button', { name: 'Choose label emoji' }).click();
    await picker.locator('input[type="search"]').fill('sweden');
    await picker.getByRole('button', { name: '🇸🇪', exact: true }).click();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => savedLabel()?.emoji).toBe('🇸🇪');
    await expect(labelEmoji).toHaveText('🇸🇪');
    await page.reload();
    await holdWorkspace(page);
    await page.getByRole('button', { name: / workspace menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Workspace settings…' }).click();
    await settings.getByRole('button', { name: 'Labels', exact: true }).click();
    await expect(labelEmoji).toHaveText('🇸🇪');

    await openEdit();
    await dialog.getByRole('button', { name: 'Change label emoji' }).click();
    await picker.getByRole('button', { name: 'Remove emoji' }).click();
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => savedLabel()?.emoji).toBeUndefined();
    await expect(settings.locator('.ws-row-icon .group-emoji svg')).toBeVisible();
  } finally {
    await cleanup();
  }
});
