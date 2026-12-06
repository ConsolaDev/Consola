import { expect, test } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { browserChord } from './helpers/browserTab';
import {
  commandPaletteChord,
  launchElectron,
  newWindowChord,
  settingsChord,
} from './helpers/electron';
import { infoPanelChord } from './helpers/infoPanel';

/**
 * The side panel beside a session's conversation: a panel of tab groups to
 * the right of it, opened from the header's shortcuts and the palette.
 */
/**
 * A session's side panel layout, as an earlier build wrote it (version 1,
 * whose `terminal` reads as Terminal's first tab), or as this one writes it.
 */
interface StoredLayout {
  version: 1 | 2;
  visible: boolean;
  root: { type: string; [part: string]: unknown };
  maximized: string | null;
  lastGroupOf: Record<string, string>;
  lastTabOf?: Record<string, string>;
}

test.describe('side panel', () => {
  let app: ElectronApplication;
  let page: Page;
  let userDataDir: string;
  let root: string;

  test.beforeEach(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'consola-side-panel-')));

    // A repository with one changed file, so Changes lists exactly that file.
    const repo = path.join(root, 'catalog-portal');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args]);
    git('init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(repo, 'src', 'search.ts'), 'export const pageSize = 20;\n');
    git('add', '.');
    git(
      '-c',
      'user.name=JaviDev',
      '-c',
      'user.email=javidev@sprocket.example',
      'commit',
      '-q',
      '-m',
      'Search the catalog',
    );
    fs.writeFileSync(path.join(repo, 'src', 'search.ts'), 'export const pageSize = 50;\n');

    // A folder outside git, for a session Changes does not apply to.
    const notes = path.join(root, 'notes');
    fs.mkdirSync(notes);

    const stub = path.join(root, 'agent.sh');
    fs.writeFileSync(stub, '#!/bin/sh\nprintf "Agent ready\\n"\nexec sleep 300\n', {
      mode: 0o755,
    });

    ({ app, page, userDataDir } = await launchElectron());
    await page.evaluate(
      async ({ repo, notes, stub }) => {
        await window.harnessStateAPI.addHarness({
          id: 'side-panel-stub',
          driverId: 'claude',
          name: 'Stub',
          binaryPath: stub,
          accentColor: '#555555',
        });
        const workspace = await window.workspaceAPI.createWorkspace(
          'Sprocket',
          repo,
          true,
          'side-panel-stub',
        );
        const session = (name: string, instanceId: string, cwd?: string) =>
          window.workspaceAPI.createSession(workspace.id, {
            name,
            nameIsUserSet: true,
            workspaceId: workspace.id,
            instanceId,
            harnessId: 'side-panel-stub',
            scopeId: workspace.scopes[0].id,
            ...(cwd ? { cwd } : {}),
          });
        await session('Paginate the catalog search', 'side-a');
        await session('Fix flaky upload test', 'side-b');
        await session('Review notes', 'side-c', notes);
      },
      { repo, notes, stub },
    );
  });

  test.afterEach(async () => {
    await app.close();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(`${userDataDir} Test`, { recursive: true, force: true });
  });

  async function openSession(name: string): Promise<void> {
    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await page.locator('.session-nav-item').filter({ hasText: name }).click();
  }

  const changesShortcut = () => page.getByRole('button', { name: 'Changes', exact: true });
  const changesTab = () => page.getByRole('tab', { name: 'Changes' });
  const filesTab = () => page.getByRole('tab', { name: 'Files', exact: true });
  const filesChord = process.platform === 'darwin' ? 'Meta+Shift+KeyE' : 'Control+Shift+KeyE';
  const filesScopeChord = process.platform === 'darwin' ? 'Meta+Shift+KeyO' : 'Control+Shift+KeyO';
  const sidePanelChord = process.platform === 'darwin' ? 'Meta+Alt+KeyB' : 'Control+Alt+KeyB';
  const conversation = () =>
    page.locator('[data-conversation-terminal] .terminal-surface textarea');
  const sidePanelToggle = () => page.getByRole('button', { name: /^(Show|Hide) side panel$/ });
  // The browser has a `New tab` button and tabs of its own, so these are
  // found inside the side panel's tab bar.
  const sidePanelTabs = () => page.getByRole('tablist', { name: 'Side panel tabs' });
  const sidePanelTab = (name: string) => sidePanelTabs().getByRole('tab', { name, exact: true });
  const plusButton = () =>
    page.locator('.side-panel-tab-bar').getByRole('button', { name: 'New tab', exact: true });
  const newTabList = () => page.getByRole('listbox', { name: 'Open in this tab' });
  const tabList = (name: string) => page.getByRole('tablist', { name, exact: true });
  /** A group of the side panel, found by its tab list's name. */
  const group = (tabs: string) => page.locator('.side-panel-group').filter({ has: tabList(tabs) });
  /**
   * Waits until a terminal tab's shell, just shown, is idle. A remembered or
   * newly fronted terminal tab starts a fresh shell, whose login files run
   * commands for a moment; once it answers a command of its own they are
   * done, and nothing runs in it that closing it would ask about.
   */
  async function untilShellIdle(instanceId: string, terminalId: string): Promise<void> {
    const shell = page.locator(`[data-testid="session-shell"][data-terminal-id="${terminalId}"]`);
    await expect(shell.locator('.shell-directory')).toHaveText(/^Started in: /);
    const marker = `shell-${terminalId}-is-$((40+2))`;
    await page.evaluate(
      ([instance, terminal, command]) => window.shellAPI.input(instance, terminal, command),
      [instanceId, terminalId, `echo ${marker}\r`] as const,
    );
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              ([instance, terminal]) =>
                window.shellAPI.attach({
                  instanceId: instance,
                  terminalId: terminal,
                  cols: 80,
                  rows: 24,
                }),
              [instanceId, terminalId] as const,
            )
          ).replay,
        { timeout: 20_000 },
      )
      .toContain(`shell-${terminalId}-is-42`);
    await expect
      .poll(
        async () =>
          (
            await page.evaluate(
              ([instance, terminal]) => window.shellAPI.processes(instance, terminal),
              [instanceId, terminalId] as const,
            )
          ).length,
      )
      .toBe(0);
  }
  /** Opens a tab's menu with the pointer and chooses `item`. */
  async function chooseFromTabMenu(tab: Locator, item: string): Promise<void> {
    await tab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: item, exact: true }).click();
  }
  /** Presses on `tab` and moves the pointer to `to` in 10 steps, leaving the button down. */
  async function dragTab(tab: Locator, to: { x: number; y: number }): Promise<void> {
    const box = (await tab.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
  }
  /**
   * Waits out dnd-kit's click guard, before a click that follows a drag. A
   * drag that began stops every click in the document (a capture listener
   * its sensor adds as the drag starts) until 50ms after it ends (the
   * sensor's `detach` removes it in a `setTimeout` of 50), so a click sent
   * sooner is swallowed. A page timer queued now for 60ms fires after that
   * one, since timers fire in order of expiry: a click after this lands.
   */
  async function waitOutDragClickGuard(): Promise<void> {
    await page.evaluate(() => new Promise((done) => setTimeout(done, 60)));
  }
  /**
   * What dnd-kit told a screen reader as a drag was cancelled: the live
   * region saying so. The sidebar's own drags have a region of their own.
   */
  const cancelAnnouncement = () =>
    page.locator('[id^="DndLiveRegion"]').filter({ hasText: /was not moved/ });
  /** A tab's whole box in its bar, its close button included: its trigger's parent. */
  const tabBox = async (tab: Locator) => (await tab.locator('xpath=..').boundingBox())!;
  /** The id main gave the session called `name`. */
  const sessionIdOf = (name: string) =>
    page.evaluate(async (wanted) => {
      const { workspaces } = await window.workspaceAPI.getSnapshot();
      const found = workspaces
        .flatMap((workspace) => workspace.sessions)
        .find((session) => session.name === wanted);
      if (!found) throw new Error(`no session called ${wanted}`);
      return found.id;
    }, name);
  /**
   * Stores a session's side panel layout where the next launch reads it:
   * each session's layout has a key of its own.
   */
  const storeLayout = async (name: string, layout: StoredLayout) => {
    const key = `consola-side-panel-layout:${await sessionIdOf(name)}`;
    await page.evaluate(
      ([storedAt, value]) => localStorage.setItem(storedAt, value),
      [key, JSON.stringify(layout)],
    );
  };
  /** What a side panel showing `tabs` in one group, the first in front, is stored as. */
  const showingTabs = (tabs: string[], visible = true): StoredLayout => ({
    version: 1,
    visible,
    root: { type: 'group', id: 'g1', tabs, active: tabs[0] },
    maximized: null,
    lastGroupOf: {},
  });

  /**
   * Notes, from now on, each time the "+" list or a session shell takes the
   * keyboard. The conversation's terminal takes it as it attaches, on every
   * launch and every session switch, so a list or shell that grabbed it on
   * mount ends where one that never did ends: only a record tells them apart.
   * Runs in the page, so it names nothing from here.
   */
  const recordKeyboardTakers = () => {
    const record = globalThis as { keyboardTakers?: string[] };
    record.keyboardTakers = [];
    document.addEventListener(
      'focusin',
      (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('[data-testid="session-shell"]')) record.keyboardTakers!.push('shell');
        else if (target?.closest('.new-tab-list')) record.keyboardTakers!.push('list');
      },
      true,
    );
  };
  const keyboardTakers = () =>
    page.evaluate(() => (globalThis as { keyboardTakers?: string[] }).keyboardTakers);
  /**
   * Loads the window again, as a launch does, with the recorder in place
   * before anything mounts. Main keeps the window's session, and its
   * terminals, across the load.
   */
  async function reloadRecordingKeyboardTakers(): Promise<void> {
    await app.context().addInitScript(recordKeyboardTakers);
    await page.reload();
    await page.waitForLoadState('domcontentloaded');
  }

  /**
   * Counts every session shell view that mounts from now on, however
   * briefly: a view that mounts attaches, and attaching spawns the shell.
   */
  async function countShellMounts(): Promise<() => Promise<number>> {
    await page.evaluate(() => {
      const record = globalThis as { shellMounts?: number };
      record.shellMounts = 0;
      const shellSelector = '[data-testid="session-shell"]';
      new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof Element)) continue;
            if (node.matches(shellSelector) || node.querySelector(shellSelector)) {
              record.shellMounts! += 1;
            }
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    return () => page.evaluate(() => (globalThis as { shellMounts?: number }).shellMounts ?? 0);
  }

  test('the Changes shortcut opens its tab and hides the side panel when pressed again', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();

    await expect(page.getByTestId('side-panel')).toBeVisible();
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.git-review-panel')).toContainText('search.ts');
    await expect(changesShortcut()).toHaveAttribute('aria-pressed', 'true');

    await changesShortcut().click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(changesShortcut()).toHaveAttribute('aria-pressed', 'false');
  });

  test('Escape in the conversation leaves the Changes tab open', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');

    await page.locator('[data-conversation-terminal] .terminal-surface textarea').focus();
    await page.keyboard.press('Escape');
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.git-review-panel')).toBeVisible();

    // xterm stops the Escape it sends at its own textarea, so the conversation
    // alone cannot tell a listener on the window from one on the tab. Escape
    // on the header, outside both, can: it must leave the tab open too.
    await changesShortcut().focus();
    await page.keyboard.press('Escape');
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');
    // The shortcut's tooltip, which the focus showed, is the topmost layer
    // until it has faded, and would take the next Escape first (see the test
    // below): it is let go before the Escape inside the tab.
    await expect(page.getByRole('tooltip')).toHaveCount(0);

    // Escape pressed inside the tab is the one that closes it, and the
    // keyboard goes back to the conversation, never to the page's body.
    await page.getByPlaceholder('Enter commit message...').focus();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(conversation()).toBeFocused();
  });

  test('an Escape something inside Changes took, or one that ends a composition, leaves it open', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    const box = page.getByPlaceholder('Enter commit message...');
    // Something inside that takes Escape for itself, while it has a use for it.
    await box.evaluate((element) => {
      element.addEventListener('keydown', (event) => {
        if ((window as unknown as { __takeEscape?: boolean }).__takeEscape) event.preventDefault();
      });
    });
    const takeEscape = (take: boolean) =>
      page.evaluate((value) => {
        (window as unknown as { __takeEscape?: boolean }).__takeEscape = value;
      }, take);

    await takeEscape(true);
    await box.focus();
    await page.keyboard.press('Escape');
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');
    await takeEscape(false);

    // The Escape that ends an input method's composition belongs to it.
    await box.evaluate((element) =>
      element.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }),
      ),
    );
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');

    // A tooltip on screen, from the pointer over a header button, is the
    // topmost layer: the first Escape closes it, as Escape closes the
    // topmost layer first, and the tab stays. The pointer leaves the button
    // the opening click left it on, which keeps its tooltip shut.
    await page.mouse.move(5, 300);
    await changesShortcut().hover();
    await expect(page.getByRole('tooltip')).toBeVisible();
    await box.focus();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');

    // A plain Escape still closes it: the control.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
  });

  test('closing Changes from inside it hands the keyboard to the conversation, with a tab left behind it too', async () => {
    await openSession('Paginate the catalog search');
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await changesShortcut().click();
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');

    // Its own close button, in the review's header.
    await page.locator('.git-review-close-btn').click();
    await expect(sidePanelTab('Files')).toHaveAttribute('aria-selected', 'true');
    await expect(changesTab()).toHaveCount(0);
    await expect(conversation()).toBeFocused();

    // Its Escape.
    await changesShortcut().click();
    await page.getByPlaceholder('Enter commit message...').focus();
    await page.keyboard.press('Escape');
    await expect(sidePanelTab('Files')).toHaveAttribute('aria-selected', 'true');
    await expect(changesTab()).toHaveCount(0);
    await expect(conversation()).toBeFocused();
  });

  /** Writes `lines` numbered lines into a file of the repository, so what shows it has to scroll. */
  function writeLongFile(relative: string, lines = 300): void {
    const body = Array.from({ length: lines }, (_, line) => `export const row${line} = ${line};`);
    fs.writeFileSync(path.join(root, 'catalog-portal', relative), `${body.join('\n')}\n`);
  }
  const scrollTopOf = (scroller: Locator) => scroller.evaluate((element) => element.scrollTop);
  /**
   * How far the box that scrolls `target` up and down has scrolled: the
   * nearest such box around it, itself included, which is what the keys
   * should move after a click on it.
   */
  const scrolledAround = (target: Locator) =>
    target.evaluate((element) => {
      for (let node: Element | null = element; node; node = node.parentElement) {
        const { overflowY } = getComputedStyle(node);
        if (/auto|scroll/.test(overflowY) && node.scrollHeight > node.clientHeight) {
          return node.scrollTop;
        }
      }
      throw new Error('nothing around it scrolls');
    });

  test('after a click on the diff, the keys scroll it and Escape closes the Changes tab', async () => {
    writeLongFile('src/search.ts');
    // Wide enough that the diff has room beside the review's file list.
    const appWindow = await app.browserWindow(page);
    await appWindow.evaluate((browserWindow) => browserWindow.setContentSize(1400, 800));
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');
    const diffList = page.locator('.git-review-diff-list');
    await expect(diffList).toContainText('row40');

    // Nothing in the diff takes focus itself. A click on its text must leave
    // the keyboard where it scrolls the diff, as reading one by the keys needs,
    // and inside the review, where its Escape is heard.
    await page.locator('.git-review-inline-diff-content').nth(3).click();
    expect(await scrollTopOf(diffList)).toBe(0);
    await page.keyboard.press('PageDown');
    await expect.poll(() => scrollTopOf(diffList)).toBeGreaterThan(0);
    const afterPage = await scrollTopOf(diffList);
    await page.keyboard.press('ArrowDown');
    await expect.poll(() => scrollTopOf(diffList)).toBeGreaterThan(afterPage);
    // No new stop for Tab: what the click focused is out of the Tab order.
    expect(
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.tabIndex),
    ).toBe(-1);

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(conversation()).toBeFocused();
  });

  test('after a click on a file in the Files tab, the keys scroll its preview', async () => {
    writeLongFile('src/catalog.ts');
    writeLongFile('src/search.ts');
    const notes = Array.from({ length: 300 }, (_, line) => `- note ${line}`);
    fs.writeFileSync(path.join(root, 'catalog-portal', 'NOTES.md'), `${notes.join('\n')}\n`);
    await openSession('Paginate the catalog search');
    await conversation().focus();
    await page.keyboard.press(filesChord);
    const tree = page.getByTestId('files-tree');
    await tree.getByText('src', { exact: true }).click();
    await tree.getByText('catalog.ts', { exact: true }).click();
    const code = page.locator('.code-file-content pre');
    await expect(code).toContainText('row40');
    await code.click({ position: { x: 120, y: 60 } });
    await page.keyboard.press('PageDown');
    await expect.poll(() => scrolledAround(code)).toBeGreaterThan(0);

    // A Markdown file's preview, the same.
    await tree.getByText('NOTES.md', { exact: true }).click();
    const markdown = page.locator('.markdown-preview-view');
    await expect(markdown).toContainText('note 40');
    const note = markdown.getByText('note 3', { exact: true });
    await note.click();
    await page.keyboard.press('PageDown');
    await expect.poll(() => scrolledAround(note)).toBeGreaterThan(0);

    // A changed file's diff, opened from the palette, the same.
    await page.keyboard.press(filesScopeChord);
    await page.keyboard.type('search.ts');
    await expect(page.getByRole('option', { name: /search\.ts/ })).toBeVisible();
    await page.keyboard.press('Enter');
    const diff = page.locator('.diff-unified-content');
    await expect(diff).toContainText('row40');
    const line = diff.locator('.diff-unified-line-content').nth(3);
    await line.click();
    await page.keyboard.press('PageDown');
    await expect.poll(() => scrolledAround(line)).toBeGreaterThan(0);
  });

  /** Whether the keyboard is on `target` itself. */
  const hasKeyboard = (target: Locator) =>
    target.evaluate((element) => element === document.activeElement);
  /** The style of the ring drawn around `target`: `none` when there is none. */
  const ringOf = (target: Locator) =>
    target.evaluate((element) => getComputedStyle(element).outlineStyle);
  /**
   * Presses Tab, at most `most` times, until the keyboard is on `target`, as
   * someone without a pointer gets there. Says whether it got there.
   */
  async function tabTo(target: Locator, most = 6): Promise<boolean> {
    for (let press = 0; press < most; press += 1) {
      await page.keyboard.press('Tab');
      if (await hasKeyboard(target)) return true;
    }
    return false;
  }
  /**
   * From `scroller`, with the keyboard on it: Tab leaves it, Shift+Tab comes
   * back to it, and Shift+Tab again leaves it. One stop, and no trap.
   */
  async function expectOneStop(scroller: Locator): Promise<void> {
    await page.keyboard.press('Tab');
    expect(await hasKeyboard(scroller)).toBe(false);
    await page.keyboard.press('Shift+Tab');
    expect(await hasKeyboard(scroller)).toBe(true);
    await page.keyboard.press('Shift+Tab');
    expect(await hasKeyboard(scroller)).toBe(false);
  }

  test('Tab alone reaches a Files preview, and the keys then scroll it', async () => {
    writeLongFile('src/catalog.ts');
    writeLongFile('src/search.ts');
    await openSession('Paginate the catalog search');
    await conversation().focus();
    await page.keyboard.press(filesChord);
    const tree = page.getByTestId('files-tree');
    await tree.getByText('src', { exact: true }).click();
    await tree.getByText('catalog.ts', { exact: true }).click();
    const code = page.locator('.code-file-content pre');
    await expect(code).toContainText('row40');

    // From the preview's own tab, by Tab alone: nothing clicks the preview.
    await page.getByRole('button', { name: 'Close catalog.ts', exact: true }).focus();
    expect(await tabTo(code)).toBe(true);
    expect(await ringOf(code)).toBe('solid');
    await page.keyboard.press('PageDown');
    await expect.poll(() => scrollTopOf(code)).toBeGreaterThan(0);
    await expectOneStop(code);
    // A click focuses it too, and draws no ring.
    await conversation().focus();
    await code.click({ position: { x: 120, y: 60 } });
    expect(await hasKeyboard(code)).toBe(true);
    expect(await ringOf(code)).toBe('none');

    // A changed file's diff, the same.
    await page.keyboard.press(filesScopeChord);
    await page.keyboard.type('search.ts');
    await expect(page.getByRole('option', { name: /search\.ts/ })).toBeVisible();
    await page.keyboard.press('Enter');
    const diff = page.locator('.diff-unified-content');
    await expect(diff).toContainText('row40');
    await page.getByRole('button', { name: 'Close search.ts', exact: true }).focus();
    expect(await tabTo(diff)).toBe(true);
    expect(await ringOf(diff)).toBe('solid');
    await page.keyboard.press('PageDown');
    await expect.poll(() => scrollTopOf(diff)).toBeGreaterThan(0);
    await expectOneStop(diff);
    await conversation().focus();
    await diff.locator('.diff-unified-line-content').nth(3).click();
    expect(await hasKeyboard(diff)).toBe(true);
    expect(await ringOf(diff)).toBe('none');
  });

  test('at the side panel’s narrowest, Changes keeps room for its diff and Files for both panes', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await expect(page.locator('.git-review-panel')).toContainText('search.ts');

    // The side panel's edge dragged as far toward it as it goes.
    const sidePanel = page.getByTestId('side-panel');
    const separator = page.locator('.resize-handle:has(+ [data-testid="side-panel"])');
    const edge = (await separator.boundingBox())!;
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
    await page.mouse.down();
    await page.mouse.move(edge.x + 600, edge.y + edge.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await sidePanel.boundingBox())!.width).toBeLessThan(282);
    const panel = (await sidePanel.boundingBox())!;

    const files = (await page.locator('.git-review-sidebar').boundingBox())!;
    const diff = (await page.locator('.git-review-main').boundingBox())!;
    expect(files.width).toBeGreaterThan(80);
    expect(diff.width).toBeGreaterThanOrEqual(150);
    expect(diff.x + diff.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);

    // Files, a file open: the tree and the previews both fit.
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const tree = page.getByTestId('files-tree');
    await tree.getByText('src', { exact: true }).click();
    await tree.getByText('search.ts', { exact: true }).click();
    await expect(page.locator('.preview-panel')).toBeVisible();
    const treeBox = (await tree.boundingBox())!;
    const previews = (await page.getByTestId('files-previews').boundingBox())!;
    expect(treeBox.width).toBeGreaterThanOrEqual(119.5);
    expect(previews.width).toBeGreaterThanOrEqual(149.5);
    expect(previews.x + previews.width).toBeLessThanOrEqual(panel.x + panel.width + 0.5);
    // Laid out as its separator says. Minimums that cannot both hold are
    // squeezed on screen instead, while the separator reports, and drags
    // from, a split the screen does not show.
    const said = await page
      .locator('.side-panel [role="separator"][aria-controls="files-tree"]')
      .evaluate((handle) => {
        const room =
          handle.parentElement!.getBoundingClientRect().width -
          handle.getBoundingClientRect().width;
        return (Number(handle.getAttribute('aria-valuenow')) / 100) * room;
      });
    expect(Math.abs(treeBox.width - said)).toBeLessThanOrEqual(1);
  });

  test('the palette opens Changes', async () => {
    await openSession('Paginate the catalog search');
    await expect(page.locator('[data-conversation-terminal]')).toBeVisible();

    await page.keyboard.press(commandPaletteChord());
    await page.keyboard.type('Open Changes');
    await page.keyboard.press('Enter');

    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.git-review-panel')).toContainText('search.ts');
  });

  test('under the Inbox the palette offers no side panel rows, as the chords do nothing there', async () => {
    await openSession('Paginate the catalog search');
    await expect(page.locator('[data-conversation-terminal]')).toBeVisible();
    const search = page.getByRole('combobox');
    const results = page.getByRole('listbox', { name: 'Command palette results' });
    /** The palette's rows for `query` whose label starts with `label`. */
    const rows = async (query: string, label: string) => {
      await search.fill(query);
      await expect(search).toHaveValue(query);
      return results.getByRole('option', { name: new RegExp(`^${label}`) });
    };

    // Beside the session they are there: the control.
    await page.keyboard.press(commandPaletteChord());
    await expect(await rows('side panel', 'Show side panel')).toHaveCount(1);
    await expect(await rows('Open Changes', 'Open Changes')).toHaveCount(1);
    await page.keyboard.press('Escape');

    // The session stays behind the Inbox, but its side panel is not on screen.
    await page.getByRole('button', { name: 'Inbox', exact: true }).click();
    await expect(page.locator('[data-conversation-terminal]')).toHaveCount(0);
    await page.keyboard.press(commandPaletteChord());
    await expect(await rows('side panel', 'Show side panel')).toHaveCount(0);
    for (const title of ['Changes', 'Files', 'Terminal', 'Browser']) {
      await expect(await rows(`Open ${title}`, `Open ${title}`)).toHaveCount(0);
    }
    // The browser's own row is as it was before the side panel.
    await expect(await rows('Open address', 'Open address in browser')).toHaveCount(1);
    await page.keyboard.press('Escape');

    // Nothing changed behind it.
    await page.getByRole('button', { name: 'Home', exact: true }).click();
    await expect(page.locator('.workspace-view-session')).toHaveText('Paginate the catalog search');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
  });

  test('⇧⌘E opens Files and a chosen file opens beside the tree', async () => {
    await openSession('Paginate the catalog search');
    await page.locator('[data-conversation-terminal] .terminal-surface textarea').focus();
    await page.keyboard.press(filesChord);

    await expect(filesTab()).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('files-previews')).toContainText(
      'Choose a file to preview it here.',
    );
    const tree = page.getByTestId('files-tree');
    await tree.getByText('src', { exact: true }).click();
    await tree.getByText('search.ts', { exact: true }).click();
    await expect(page.locator('.preview-panel')).toBeVisible();
    await expect(page.locator('.preview-tab-bar')).toContainText('search.ts');

    // The keyboard is in the tree now; the chord still reaches the window.
    await page.keyboard.press(filesChord);
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
  });

  test('⌘W closes a file preview only with the keyboard in the Files tab', async () => {
    test.skip(process.platform !== 'darwin', '⌘W is a macOS chord; Ctrl+W is a byte');
    await openSession('Paginate the catalog search');
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const tree = page.getByTestId('files-tree');
    await tree.getByText('src', { exact: true }).click();
    await tree.getByText('search.ts', { exact: true }).click();
    const previews = page.locator('.preview-tab');
    await expect(previews).toHaveCount(1);
    await changesShortcut().click();
    await sidePanelTab('Files').click();

    // From the conversation, the side panel's front tab is the nearest
    // thing: the Files tab goes, preview and all, and Changes is left.
    await conversation().focus();
    await page.keyboard.press('Meta+w');
    await expect(sidePanelTab('Files')).toHaveCount(0);
    await expect(sidePanelTab('Changes')).toHaveAttribute('aria-selected', 'true');
    await expect(conversation()).toBeFocused();

    // With the keyboard in the Files tab, the preview goes and the tab stays.
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(previews).toHaveCount(1);
    // A click on the file's text leaves the keyboard on its scroller.
    await page.locator('.code-file-content pre').click({ position: { x: 60, y: 10 } });
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-tab-kind="files"]')))
      .toBe(true);
    await page.keyboard.press('Meta+w');
    await expect(previews).toHaveCount(0);
    await expect(sidePanelTab('Files')).toHaveAttribute('aria-selected', 'true');
    // With no preview left, the next ⌘W closes the Files tab itself.
    await page.keyboard.press('Meta+w');
    await expect(sidePanelTab('Files')).toHaveCount(0);
  });

  test('⌘W closes the front tab of the group the keyboard is in, else of the group last pressed in', async () => {
    test.skip(process.platform !== 'darwin', '⌘W is a macOS chord; Ctrl+W is a byte');
    await storeLayout('Paginate the catalog search', {
      version: 2,
      visible: true,
      root: {
        type: 'split',
        orientation: 'side-by-side',
        children: [
          { type: 'group', id: 'g1', tabs: ['changes', 'files'], active: 'files' },
          { type: 'group', id: 'g2', tabs: ['terminal:1', 'terminal:2'], active: 'terminal:2' },
        ],
      },
      maximized: null,
      lastGroupOf: {},
      lastTabOf: { terminal: 'terminal:2' },
    });
    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    await openSession('Paginate the catalog search');
    const left = tabList('Left group tabs');
    const right = tabList('Right group tabs');
    await expect(left.getByRole('tab')).toHaveText(['Changes', 'Files']);
    await expect(right.getByRole('tab')).toHaveText(['Terminal', 'Terminal 2']);
    const shell = page.locator('[data-testid="session-shell"][data-terminal-id="2"]');
    await untilShellIdle('side-a', '2');

    // Settings open over the terminal last pressed in: ⌘W closes nothing
    // behind it, and Settings stays.
    await shell.locator('.terminal-surface').click();
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
    await page.keyboard.press(settingsChord());
    await expect(settings).toBeVisible();
    await page.keyboard.press('Meta+w');
    await expect(settings).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(right.getByRole('tab')).toHaveText(['Terminal', 'Terminal 2']);
    await expect(left.getByRole('tab')).toHaveText(['Changes', 'Files']);

    // The keyboard in Terminal 2's idle shell: ⌘W closes it, asking nothing,
    // and hands the keyboard to the tab now in front of that group.
    await shell.locator('.terminal-surface').click();
    await expect(shell.locator('textarea')).toBeFocused();
    await page.keyboard.press('Meta+w');
    await expect(right.getByRole('tab')).toHaveText(['Terminal']);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(right.getByRole('tab', { name: 'Terminal', exact: true })).toBeFocused();
    // Terminal, now in front, starts its own shell: idle, its close asks nothing either.
    await untilShellIdle('side-a', '1');

    // From the conversation, the group last pressed in (the right one).
    await conversation().focus();
    await page.keyboard.press('Meta+w');
    await expect(right).toHaveCount(0);
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files']);
    await expect(conversation()).toBeFocused();

    // That group is gone: the first group on screen is next.
    await page.keyboard.press('Meta+w');
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes']);
    await expect(conversation()).toBeFocused();
    // A press in a group makes it the one, even with the keyboard elsewhere.
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');
    await tabList('Top group tabs').getByRole('tab', { name: 'Changes' }).click();
    await conversation().focus();
    await page.keyboard.press('Meta+w');
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Files']);
    // With the side panel hidden, ⌘W closes nothing.
    await sidePanelToggle().click();
    await page.keyboard.press('Meta+w');
    await sidePanelToggle().click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Files']);
  });

  test('a changed file chosen in the palette opens in the Files tab', async () => {
    await openSession('Paginate the catalog search');
    await expect(page.locator('[data-conversation-terminal]')).toBeVisible();

    await page.keyboard.press(filesScopeChord);
    await page.keyboard.type('search.ts');
    // The row appears once git has said what changed.
    await expect(page.getByRole('option', { name: /search\.ts/ })).toBeVisible();
    await page.keyboard.press('Enter');

    await expect(filesTab()).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.preview-tab-bar')).toContainText('search.ts');
  });

  test('showing an empty side panel shows the list of tabs', async () => {
    await openSession('Paginate the catalog search');
    // Last in the header, after the folder's own toggles.
    await expect(page.locator('.workspace-view-header button').last()).toHaveAccessibleName(
      'Show side panel',
    );
    await sidePanelToggle().click();

    await expect(sidePanelTab('New tab')).toHaveAttribute('aria-selected', 'true');
    await expect(newTabList()).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Open in this tab' })).toBeVisible();
    await expect(sidePanelToggle()).toHaveAccessibleName('Hide side panel');
    await expect(sidePanelToggle()).toHaveAttribute('aria-pressed', 'true');

    // Escape closes the only tab, the panel hides, and the keyboard goes
    // back to the conversation.
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(conversation()).toBeFocused();
  });

  test('the list opens a kind by mouse and by key', async () => {
    await openSession('Paginate the catalog search');
    await sidePanelToggle().click();

    // A click turns the placeholder into the kind, in place.
    await newTabList().getByRole('option', { name: 'Files' }).click();
    await expect(sidePanelTab('Files')).toHaveAttribute('aria-selected', 'true');
    await expect(sidePanelTab('New tab')).toHaveCount(0);

    // A letter chooses its kind. A chord with it does not.
    await plusButton().click();
    await expect(newTabList()).toBeFocused();
    await page.keyboard.press('Control+KeyD');
    await expect(sidePanelTab('New tab')).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('d');
    await expect(sidePanelTab('Changes')).toHaveAttribute('aria-selected', 'true');
    await expect(sidePanelTab('New tab')).toHaveCount(0);

    // The first available row is highlighted; the arrows move among them.
    await plusButton().click();
    await expect(newTabList().getByRole('option', { name: 'Changes' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('ArrowDown');
    await expect(newTabList().getByRole('option', { name: 'Files' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await page.keyboard.press('Enter');
    // Files is open already: it comes to the front where it is.
    await expect(sidePanelTab('Files')).toHaveAttribute('aria-selected', 'true');
    await expect(sidePanelTab('New tab')).toHaveCount(0);
    await expect(sidePanelTabs().getByRole('tab')).toHaveCount(2);

    // Escape takes the placeholder away and fronts the tab before it.
    await plusButton().click();
    await expect(newTabList()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(sidePanelTab('New tab')).toHaveCount(0);
    await expect(sidePanelTab('Changes')).toHaveAttribute('aria-selected', 'true');
  });

  test('a kind that does not apply is dimmed and says why', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await plusButton().click();

    const pullRequest = newTabList().getByRole('option', { name: 'Pull request' });
    await expect(pullRequest).toHaveAttribute('aria-disabled', 'true');
    await expect(pullRequest).toContainText(
      'This session is not linked to a pull request or issue.',
    );

    await expect(newTabList()).toBeFocused();
    await page.keyboard.press('p');
    await expect(sidePanelTab('New tab')).toHaveAttribute('aria-selected', 'true');
    await expect(newTabList()).toBeVisible();
  });

  /** The accessible names of the header's side panel controls, in order. */
  const headerControls = () =>
    page
      .locator('.side-panel-controls')
      .getByRole('button')
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')));
  /** What the side panel store has written, as the next launch will read it. */
  const storedUses = () =>
    page.evaluate((key): Record<string, number[]> => {
      const stored = JSON.parse(localStorage.getItem(key) ?? '{}');
      return stored.state?.uses ?? {};
    }, 'consola-side-panel');

  test('the header shows the three most-used kinds, worked out at launch', async () => {
    await openSession('Paginate the catalog search');
    await expect
      .poll(headerControls)
      .toEqual(['Changes', 'Files', 'Terminal', 'Hide info panel', 'Show side panel']);
    const controls = page.locator('.side-panel-controls');
    // One upright separator, between the shortcuts and the toggles.
    const separator = controls.getByRole('separator');
    await expect(separator).toHaveCount(1);
    await expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    const separatorBox = (await separator.boundingBox())!;
    const lastShortcut = (await controls
      .getByRole('button', { name: 'Terminal', exact: true })
      .boundingBox())!;
    const toggleBox = (await sidePanelToggle().boundingBox())!;
    expect(separatorBox.x).toBeGreaterThanOrEqual(lastShortcut.x + lastShortcut.width);
    expect(separatorBox.x + separatorBox.width).toBeLessThanOrEqual(toggleBox.x);
    // Drawn in the stronger border colour, which still shows in dark, where
    // the plain one is a tenth of white.
    const drawn = await separator.evaluate((element) => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--color-border-hover)';
      element.after(probe);
      const want = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { color: getComputedStyle(element).backgroundColor, want };
    });
    expect(drawn.color).toBe(drawn.want);
    // Each says its chord, as main's header toggles did.
    await expect(controls.getByRole('button', { name: 'Files', exact: true })).toHaveAttribute(
      'aria-keyshortcuts',
      process.platform === 'darwin' ? 'Meta+Shift+E' : 'Control+Shift+E',
    );
    await expect(controls.getByRole('button', { name: 'Terminal', exact: true })).toHaveAttribute(
      'aria-keyshortcuts',
      'Control+`',
    );
    await expect(changesShortcut()).not.toHaveAttribute('aria-keyshortcuts');

    // Pull request opened five times today, read at the next launch.
    await page.evaluate((key) => {
      const now = Date.now();
      localStorage.setItem(
        key,
        JSON.stringify({
          state: { uses: { 'pull-request': [now, now, now, now, now] }, rememberLayout: true },
          version: 0,
        }),
      );
    }, 'consola-side-panel');
    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    await openSession('Paginate the catalog search');
    await expect
      .poll(headerControls)
      .toEqual(['Changes', 'Files', 'Pull request', 'Hide info panel', 'Show side panel']);

    // Terminal opened ten times through the "+" list: ten uses today, which
    // would rank it above Files. The header keeps what launch worked out.
    // Each makes a new terminal, Terminal to Terminal 10, every one counted
    // as Terminal.
    await sidePanelToggle().click();
    for (let opened = 0; opened < 10; opened += 1) {
      if (opened > 0) await plusButton().click();
      await newTabList().getByRole('option', { name: 'Terminal' }).click();
      const title = opened === 0 ? 'Terminal' : `Terminal ${opened + 1}`;
      await expect(sidePanelTab(title)).toHaveAttribute('aria-selected', 'true');
    }
    await expect.poll(async () => (await storedUses()).terminal?.length).toBe(10);
    // On this window the info panel has stepped aside for the side panel,
    // and its toggle says so.
    await expect
      .poll(headerControls)
      .toEqual(['Changes', 'Files', 'Pull request', 'Show info panel', 'Hide side panel']);
  });

  test('a shortcut that does not apply is dimmed in place, with its reason', async () => {
    await openSession('Review notes');
    await expect(changesShortcut()).toHaveAttribute('aria-disabled', 'true');
    await expect
      .poll(headerControls)
      .toEqual(['Changes', 'Files', 'Terminal', 'Hide info panel', 'Show side panel']);
    await changesShortcut().hover();
    await expect(page.getByRole('tooltip')).toHaveText('This folder is not a git repository.');
    // Forced: Playwright does not click what says it is disabled.
    await changesShortcut().click({ force: true });
    await expect(page.getByTestId('side-panel')).toHaveCount(0);

    // In front it is pressed and not dimmed, though Changes still does not
    // apply: a side panel stored with Changes in front, as one left from
    // when the folder was in git would be. The tab says why, and pressing
    // the shortcut only hides the side panel.
    await storeLayout('Review notes', showingTabs(['changes']));
    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    await openSession('Review notes');
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');
    await expect(changesShortcut()).toHaveAttribute('aria-pressed', 'true');
    await expect(changesShortcut()).not.toHaveAttribute('aria-disabled');
    await changesShortcut().hover();
    await expect(page.getByRole('tooltip')).toHaveText('This folder is not a git repository.');
    await changesShortcut().click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(changesShortcut()).toHaveAttribute('aria-pressed', 'false');
    await expect(changesShortcut()).toHaveAttribute('aria-disabled', 'true');
  });

  test('the header keeps its shortcuts and side panel toggle for a session with no checkout', async () => {
    // A worktree a cleanup rule removed, which cannot be rebuilt: its
    // repository is gone too. So the session keeps no checkout to show.
    // `removedWorktree` is main's to write (`recordWorktreesRemoved`), so the
    // test seeds it through the profile: the record is written where main
    // keeps it and read at the next launch. Its side panel is stored with
    // it, hidden, as it was left before the worktree went.
    await page.evaluate(
      ([key, value]) => localStorage.setItem(key, value),
      [
        'consola-side-panel-layout:side-d',
        JSON.stringify(showingTabs(['terminal', 'changes', 'files'], false)),
      ],
    );
    await app.close();
    const stateFile = path.join(`${userDataDir} Test`, 'workspaces.json');
    const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as {
      workspaces: Array<{ name: string; sessions: Array<Record<string, unknown>> }>;
    };
    const workspace = saved.workspaces.find((candidate) => candidate.name === 'Sprocket')!;
    const sibling = workspace.sessions.find((session) => session.name === 'Review notes')!;
    const worktree = path.join(root, 'old-experiment');
    workspace.sessions.push({
      ...sibling,
      id: 'side-d',
      name: 'Old experiment',
      instanceId: 'side-d',
      claudeSessionId: randomUUID(),
      cwd: worktree,
      removedWorktree: {
        path: worktree,
        mainRepo: path.join(root, 'gone'),
        commit: 'a'.repeat(40),
        branch: 'consola/old-experiment',
        keepRef: 'refs/consola/worktrees/old-experiment',
        trigger: 'settled',
        removedAt: Date.now(),
      },
    });
    fs.writeFileSync(stateFile, JSON.stringify(saved));
    ({ app, page } = await launchElectron({ userDataDir }));
    await openSession('Old experiment');
    await expect(page.locator('.workspace-view-session')).toHaveText('Old experiment');
    // No folder to show, so no git stats either.
    await expect(page.locator('.path-display-container')).toHaveCount(0);
    await expect
      .poll(headerControls)
      .toEqual(['Changes', 'Files', 'Terminal', 'Hide info panel', 'Show side panel']);
    const removedReason =
      'This session’s worktree was removed. It is rebuilt when the session next starts.';
    await expect(changesShortcut()).toHaveAttribute('aria-disabled', 'true');
    await changesShortcut().hover();
    await expect(page.getByRole('tooltip')).toHaveText(removedReason);

    // Terminal in front on a session with a checkout starts its shell: the
    // control, which shows the probes below see one.
    const shell = page.getByTestId('session-shell');
    await openSession('Paginate the catalog search');
    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await expect(page.locator('.shell-directory')).toHaveText(/^Started in: \//);
    await expect(shell).toHaveCount(1);

    // Its side panel kept Changes, Files and Terminal from before the
    // worktree went, Terminal in front. Shown, Terminal starts no shell, not
    // even for a moment: attaching a shell would rebuild the worktree.
    const shellMounts = await countShellMounts();
    await openSession('Old experiment');
    await expect(page.locator('.workspace-view-session')).toHaveText('Old experiment');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await sidePanelToggle().click();
    await expect(sidePanelTab('Terminal')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('side-panel')).toContainText(removedReason);
    await expect(shell).toHaveCount(0);
    expect(await shellMounts()).toBe(0);

    // Changes and Files, brought to the front there, say why too.
    for (const title of ['Changes', 'Files']) {
      await sidePanelTab(title).click();
      await expect(sidePanelTab(title)).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('.side-panel-unavailable')).toHaveText(removedReason);
    }
    await expect(page.locator('.git-review-panel')).toHaveCount(0);
    await expect(page.getByTestId('files-tree')).toHaveCount(0);
    expect(await shellMounts()).toBe(0);

    // The "+" list says what applies there: Files does not.
    await plusButton().click();
    await expect(newTabList()).toBeFocused();
    await expect(newTabList().getByRole('option', { name: 'Files' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await sidePanelToggle().click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);

    // Back on the session with a checkout, the count sees its shell mount.
    await openSession('Paginate the catalog search');
    await expect(shell).toHaveCount(1);
    expect(await shellMounts()).toBe(1);
  });

  test('⌥⌘B toggles the side panel from the conversation', async () => {
    await openSession('Paginate the catalog search');
    await conversation().focus();
    await page.keyboard.press(sidePanelChord);
    await expect(page.getByTestId('side-panel')).toBeVisible();
    await expect(sidePanelToggle()).toHaveAttribute('aria-pressed', 'true');

    await conversation().focus();
    await page.keyboard.press(sidePanelChord);
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(sidePanelToggle()).toHaveAttribute('aria-pressed', 'false');

    // From the shell, which hands the chord to the window. The side panel
    // takes the keyboard's place with it, so the keyboard goes back to the
    // conversation, never to the page's body.
    await conversation().focus();
    await page.keyboard.press('Control+Backquote');
    const shell = page.getByTestId('session-shell').locator('textarea');
    await expect(shell).toBeFocused();
    await page.keyboard.press(sidePanelChord);
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(conversation()).toBeFocused();

    // Shown again, the Terminal tab comes back in front, but nobody asked
    // for the shell this time, so it leaves the keyboard alone.
    await page.keyboard.press(sidePanelChord);
    await expect(page.locator('.shell-directory')).toHaveText(/^Started in: \//);
    await expect(shell).not.toBeFocused();
    await expect(conversation()).toBeFocused();

    // From the list, which the person just opened, so it takes the keyboard,
    // and which hands a chord pressed in it to the window.
    await plusButton().click();
    await expect(newTabList()).toBeFocused();
    await page.keyboard.press(sidePanelChord);
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(conversation()).toBeFocused();

    // Terminal's own chord in the shell, with its tab in front, the same.
    await page.keyboard.press(sidePanelChord);
    await sidePanelTab('Terminal').click();
    await expect(shell).toBeFocused();
    await page.keyboard.press('Control+Backquote');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(conversation()).toBeFocused();
  });

  test('a Terminal tab behind another tab starts no shell', async () => {
    const shell = page.getByTestId('session-shell');
    await openSession('Paginate the catalog search');
    await conversation().focus();
    await page.keyboard.press('Control+Backquote');
    await expect(shell.locator('textarea')).toBeFocused();
    await changesShortcut().click();
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');
    await expect(shell).toHaveCount(0);

    // Away to another session, whose side panel is its own and hidden, and
    // back: arriving mounts nothing for the tab behind, not even for a
    // moment, since a mount would spawn the session's shell.
    const shellMounts = await countShellMounts();
    await openSession('Fix flaky upload test');
    await expect(page.locator('.workspace-view-session')).toHaveText('Fix flaky upload test');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await openSession('Paginate the catalog search');
    await expect(conversation()).toBeVisible();
    await expect(page.locator('.git-review-panel')).toBeVisible();
    await expect(changesTab()).toHaveAttribute('aria-selected', 'true');
    await expect(shell).toHaveCount(0);
    expect(await shellMounts()).toBe(0);

    // Brought to the front by the person, it starts and takes the keyboard.
    await sidePanelTab('Terminal').click();
    await expect(page.locator('.shell-directory')).toHaveText(
      `Started in: ${path.join(root, 'catalog-portal')}`,
    );
    await expect(shell.locator('textarea')).toBeFocused();
    expect(await shellMounts()).toBe(1);
  });

  test('the conversation keeps its terminal while the Terminal tab opens, closes and moves', async () => {
    // Two groups, with Terminal in front of the bottom one, restored from
    // storage: a mount nobody asked for, so the keyboard stays where it was.
    await openSession('Paginate the catalog search');
    await expect(conversation()).toBeVisible();
    await storeLayout('Paginate the catalog search', {
      version: 1,
      visible: true,
      root: {
        type: 'split',
        orientation: 'stacked',
        children: [
          { type: 'group', id: 'g1', tabs: ['changes'], active: 'changes' },
          { type: 'group', id: 'g2', tabs: ['terminal'], active: 'terminal' },
        ],
      },
      maximized: null,
      lastGroupOf: {},
    });
    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    const shell = page.getByTestId('session-shell');
    await expect(page.locator('.shell-directory')).toHaveText(/^Started in: \//);
    await expect(conversation()).toBeFocused();
    // Loaded again with the recorder in place first: the shell never had the
    // keyboard, not even for a moment.
    await reloadRecordingKeyboardTakers();
    await expect(page.locator('.shell-directory')).toHaveText(/^Started in: \//);
    await expect(conversation()).toBeFocused();
    expect(await keyboardTakers()).toEqual([]);

    // The conversation's xterm, held on to: a remount would replace it.
    const xterm = await page.locator('[data-conversation-terminal] .xterm').elementHandle();
    if (!xterm) throw new Error('the conversation has no terminal');
    const sameConversation = () =>
      xterm.evaluate(
        (element) =>
          element.isConnected &&
          element === document.querySelector('[data-conversation-terminal] .xterm'),
      );

    // Maximizing the other group hides Terminal's, and takes its shell away.
    await group('Top group tabs').getByRole('button', { name: 'Maximize group' }).click();
    await expect(shell).toHaveCount(0);
    expect(await sameConversation()).toBe(true);
    await group('Top group tabs').getByRole('button', { name: 'Restore group' }).click();
    await expect(shell).toHaveCount(1);
    expect(await sameConversation()).toBe(true);
    // Restore asked for no shell, so the one it brings back starts without
    // the keyboard. Nothing else attaches here to take it back, so a shell
    // that took it would still have it.
    await expect(page.locator('.shell-directory')).toHaveText(/^Started in: \//);
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await expect(shell.locator('textarea')).not.toBeFocused();

    // Closed, its group goes with it; opened again, it joins the other.
    await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click();
    await expect(shell).toHaveCount(0);
    await expect(sidePanelTabs().getByRole('tab')).toHaveCount(1);
    expect(await sameConversation()).toBe(true);
    await conversation().focus();
    await page.keyboard.press('Control+Backquote');
    await expect(sidePanelTabs().getByRole('tab')).toHaveCount(2);
    await expect(sidePanelTab('Terminal')).toHaveAttribute('aria-selected', 'true');
    await expect(shell.locator('textarea')).toBeFocused();
    expect(await sameConversation()).toBe(true);

    // Behind another tab and in front again.
    await sidePanelTab('Changes').click();
    await expect(shell).toHaveCount(0);
    await sidePanelTab('Terminal').click();
    await expect(shell.locator('textarea')).toBeFocused();
    expect(await sameConversation()).toBe(true);

    // The panel hidden and shown.
    await page.keyboard.press(sidePanelChord);
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    expect(await sameConversation()).toBe(true);
    await page.keyboard.press(sidePanelChord);
    await expect(shell).toHaveCount(1);
    expect(await sameConversation()).toBe(true);

    // In a hidden panel, arriving on another session starts no shell.
    await page.keyboard.press(sidePanelChord);
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    const shellMounts = await countShellMounts();
    await openSession('Fix flaky upload test');
    await expect(page.locator('.workspace-view-session')).toHaveText('Fix flaky upload test');
    await expect(conversation()).toBeVisible();
    expect(await shellMounts()).toBe(0);
    // Another session's conversation is another terminal: the check above
    // does see a terminal that was replaced.
    expect(await sameConversation()).toBe(false);
  });

  test('a list the person did not just open leaves the keyboard in the conversation', async () => {
    await openSession('Paginate the catalog search');
    await sidePanelToggle().click();
    await expect(newTabList()).toBeFocused();

    // To another session and back: the list is still there, the keyboard is
    // the conversation's and never was the list's on the way, and a kind's
    // letter typed there chooses nothing.
    await page.evaluate(recordKeyboardTakers);
    await openSession('Fix flaky upload test');
    await openSession('Paginate the catalog search');
    await expect(newTabList()).toBeVisible();
    await expect(conversation()).toBeFocused();
    expect(await keyboardTakers()).toEqual([]);
    await page.keyboard.press('d');
    await expect(sidePanelTab('New tab')).toHaveAttribute('aria-selected', 'true');

    // Relaunched, the app comes back on this session and the remembered
    // layout mounts the list afresh, unasked. Nothing is clicked on the way:
    // a click on the session's row would take the keyboard itself.
    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    await expect(newTabList()).toBeVisible();
    await expect(conversation()).toBeFocused();
    await expect(newTabList()).not.toBeFocused();
    // Loaded again with the recorder in place first: the list never had the
    // keyboard, not even for a moment.
    await reloadRecordingKeyboardTakers();
    await expect(newTabList()).toBeVisible();
    await expect(conversation()).toBeFocused();
    expect(await keyboardTakers()).toEqual([]);
    await page.keyboard.press('d');
    await expect(sidePanelTab('New tab')).toHaveAttribute('aria-selected', 'true');
    await expect(sidePanelTab('Changes')).toHaveCount(0);
  });

  test('the list takes the keyboard when its tab is clicked, not when it comes in front by itself', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await plusButton().click();
    await expect(newTabList()).toBeFocused();

    // Clicked from behind another tab: the person asked for the list.
    await sidePanelTab('Changes').click();
    await expect(newTabList()).toHaveCount(0);
    await sidePanelTab('New tab').click();
    await expect(newTabList()).toBeFocused();

    // In front again only because the tab before it closed: nobody asked.
    await sidePanelTab('Changes').click();
    await page.getByRole('button', { name: 'Close Changes tab', exact: true }).click();
    await expect(sidePanelTab('New tab')).toHaveAttribute('aria-selected', 'true');
    await expect(newTabList()).toBeVisible();
    // Two frames, time enough for any deferred focus to land, before saying none did.
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await expect(newTabList()).not.toBeFocused();
    await page.keyboard.press('d');
    await expect(sidePanelTab('New tab')).toHaveAttribute('aria-selected', 'true');
    await expect(sidePanelTab('Changes')).toHaveCount(0);
  });

  test('a tab that comes in front is scrolled into view in a narrow bar', async () => {
    // At the window's default size, where four tabs do not fit in the bar.
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await expect(sidePanelTab('Terminal')).toHaveAttribute('aria-selected', 'true');
    /** Whether the tab, its ✕ included, is inside what its bar shows. */
    const shown = async (title: string) => {
      const tab = await tabBox(sidePanelTab(title));
      const bar = (await sidePanelTabs().boundingBox())!;
      return tab.x >= bar.x - 0.5 && tab.x + tab.width <= bar.x + bar.width + 0.5;
    };

    // A fourth, by its chord.
    await page.keyboard.press(browserChord());
    await expect(sidePanelTab('Browser')).toHaveAttribute('aria-selected', 'true');
    // The bar is narrower than its tabs, or this proves nothing.
    expect(await sidePanelTabs().evaluate((list) => list.scrollWidth > list.clientWidth)).toBe(
      true,
    );
    await expect.poll(() => shown('Browser')).toBe(true);

    // The first, by its shortcut, and the "+" list's placeholder, last of all.
    await changesShortcut().click();
    await expect(sidePanelTab('Changes')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => shown('Changes')).toBe(true);
    await plusButton().click();
    await expect(sidePanelTab('New tab')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => shown('New tab')).toBe(true);
  });

  test('the tab menu splits and moves tabs', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(sidePanelTab('Files')).toHaveAttribute('aria-selected', 'true');

    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');
    await expect(tabList('Top group tabs').getByRole('tab')).toHaveText(['Changes']);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);

    // From the keyboard, the same menu, under the tab. The tab is measured
    // first: an open menu hides the rest of the window from the
    // accessibility tree, and the tab with it.
    const changes = tabList('Top group tabs').getByRole('tab', { name: 'Changes', exact: true });
    const tabBox = (await changes.boundingBox())!;
    await changes.focus();
    await page.keyboard.press('Shift+F10');
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await expect(menu.getByRole('menuitem')).toHaveText(['Close', 'Move to other group']);
    // Its top-left corner at the tab's bottom-left, once it has slid into place.
    const offTab = async () => {
      const box = (await menu.boundingBox())!;
      return Math.max(Math.abs(box.y - (tabBox.y + tabBox.height)), Math.abs(box.x - tabBox.x));
    };
    await expect.poll(offTab).toBeLessThanOrEqual(3);
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: 'Move to other group' })).toBeFocused();
    await page.keyboard.press('Enter');

    // The top group is gone; the keyboard went with the tab, along its new bar.
    await expect(tabList('Top group tabs')).toHaveCount(0);
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Files', 'Changes']);
    await expect(sidePanelTab('Changes')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(sidePanelTab('Files')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(sidePanelTab('Changes')).toBeFocused();

    // Closed from its menu, the keyboard goes to the tab now in front.
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Close', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Files']);
    await expect(sidePanelTab('Files')).toBeFocused();
    await changesShortcut().click();

    // Side by side.
    await chooseFromTabMenu(sidePanelTab('Changes'), 'Split right');
    await expect(tabList('Left group tabs').getByRole('tab')).toHaveText(['Files']);
    await expect(tabList('Right group tabs').getByRole('tab')).toHaveText(['Changes']);
  });

  /** Changes over Files: the split both restart tests arrange. */
  async function splitChangesOverFiles(): Promise<void> {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(sidePanelTab('Files')).toHaveAttribute('aria-selected', 'true');
    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');
    await expect(tabList('Top group tabs').getByRole('tab')).toHaveText(['Changes']);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);
  }
  const settings = () => page.getByRole('dialog', { name: 'Settings', exact: true });
  async function openAppearanceSettings(): Promise<void> {
    await page.keyboard.press(settingsChord());
    await settings().getByRole('button', { name: 'Appearance', exact: true }).click();
  }
  const rememberLayout = () =>
    settings().getByRole('checkbox', { name: 'Remember the side panel’s layout', exact: true });

  test('Settings writes every chord with ⇧ before ⌘, as the header and the palette do', async () => {
    test.skip(process.platform !== 'darwin', 'only macOS writes its chords as symbols');
    await page.keyboard.press(settingsChord());
    await settings().getByRole('button', { name: 'Keyboard shortcuts', exact: true }).click();
    const keys = settings().locator('.settings-modal-shortcut-key');
    await expect(keys.first()).toBeVisible();
    expect((await keys.allTextContents()).filter((key) => key.includes('⌘⇧'))).toEqual([]);
    await expect(
      settings()
        .locator('.settings-modal-shortcut')
        .filter({ hasText: 'Cycle theme' })
        .locator('kbd'),
    ).toHaveText('⇧⌘T');
  });

  /** Gives the window room enough that the side panel's inner sizes can move. */
  async function widenWindow(): Promise<void> {
    const appWindow = await app.browserWindow(page);
    await appWindow.evaluate((browserWindow) => browserWindow.setContentSize(1400, 800));
  }
  /** Drags the separator `handle` by `dx` across and `dy` down. */
  async function dragHandle(handle: Locator, dx: number, dy: number): Promise<void> {
    const box = (await handle.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 6 });
    await page.mouse.up();
  }

  test('the Files tab’s tree keeps its width when hidden, on a session switch and across a relaunch', async () => {
    await widenWindow();
    await openSession('Paginate the catalog search');
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const tree = () => page.getByTestId('files-tree');
    const width = async () => {
      const box = await tree().boundingBox();
      if (!box) throw new Error('the Files tab’s tree is not on screen');
      return box.width;
    };
    await expect(tree()).toBeVisible();
    const before = await width();
    await dragHandle(page.locator('[data-testid="files-tree"] + [role="separator"]'), 60, 0);
    await expect.poll(async () => Math.abs((await width()) - (before + 60))).toBeLessThanOrEqual(1);
    const preferred = await width();
    const kept = async () => Math.abs((await width()) - preferred);

    // The side panel hidden and shown, which mounts the tab afresh.
    await conversation().focus();
    await page.keyboard.press(sidePanelChord);
    await expect(tree()).toHaveCount(0);
    await page.keyboard.press(sidePanelChord);
    await expect(tree()).toBeVisible();
    await expect.poll(kept).toBeLessThanOrEqual(1);

    // Another session, whose own Files tab, opened there, shows at the same
    // width: sizes are the window's, not the session's.
    await openSession('Fix flaky upload test');
    await expect(page.locator('.workspace-view-session')).toHaveText('Fix flaky upload test');
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(tree()).toBeVisible();
    await expect.poll(kept).toBeLessThanOrEqual(1);

    // Relaunched, at the same window size.
    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    await widenWindow();
    await openSession('Paginate the catalog search');
    await expect(tree()).toBeVisible();
    await expect.poll(kept).toBeLessThanOrEqual(1);
  });

  for (const { arrangement, item, first, second, across } of [
    { arrangement: 'stacked', item: 'Split down', first: 'Top', second: 'Bottom', across: false },
    {
      arrangement: 'side by side',
      item: 'Split right',
      first: 'Left',
      second: 'Right',
      across: true,
    },
  ]) {
    test(`a split ${arrangement} keeps its sizes when hidden and across a relaunch`, async () => {
      await widenWindow();
      await openSession('Paginate the catalog search');
      await changesShortcut().click();
      await page.getByRole('button', { name: 'Files', exact: true }).click();
      await chooseFromTabMenu(sidePanelTab('Files'), item);
      await expect(tabList(`${second} group tabs`).getByRole('tab')).toHaveText(['Files']);
      /** The first group's size along the split. */
      const size = async () => {
        const box = await group(`${first} group tabs`).boundingBox();
        if (!box) throw new Error('the first group is not on screen');
        return across ? box.width : box.height;
      };
      const before = await size();
      const handle = page.locator('[data-testid="side-group-g1"] + [role="separator"]');
      await dragHandle(handle, across ? -60 : 0, across ? 0 : 80);
      const moved = across ? -60 : 80;
      await expect
        .poll(async () => Math.abs((await size()) - (before + moved)))
        .toBeLessThanOrEqual(1);
      const preferred = await size();
      const kept = async () => Math.abs((await size()) - preferred);

      // The side panel hidden and shown, which mounts its groups afresh.
      await conversation().focus();
      await page.keyboard.press(sidePanelChord);
      await expect(page.getByTestId('side-panel')).toHaveCount(0);
      await page.keyboard.press(sidePanelChord);
      await expect(tabList(`${second} group tabs`).getByRole('tab')).toHaveText(['Files']);
      await expect.poll(kept).toBeLessThanOrEqual(1);

      // Relaunched, at the same window size.
      await app.close();
      ({ app, page } = await launchElectron({ userDataDir }));
      await widenWindow();
      await openSession('Paginate the catalog search');
      await expect(tabList(`${second} group tabs`).getByRole('tab')).toHaveText(['Files']);
      await expect.poll(kept).toBeLessThanOrEqual(1);
    });
  }

  test('each session keeps its own side panel, through a switch and a relaunch', async () => {
    // Session A: Changes over Files.
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');
    await expect(tabList('Top group tabs').getByRole('tab')).toHaveText(['Changes']);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);

    // Session B has never had its side panel open, so it is hidden there.
    await openSession('Fix flaky upload test');
    await expect(page.locator('.workspace-view-session')).toHaveText('Fix flaky upload test');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(sidePanelToggle()).toHaveAccessibleName('Show side panel');

    // B opens a tab of its own, then closes its side panel.
    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Terminal']);
    await sidePanelToggle().click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);

    // Back on A: nothing changed.
    await openSession('Paginate the catalog search');
    await expect(tabList('Top group tabs').getByRole('tab')).toHaveText(['Changes']);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);
    await expect(page.locator('.git-review-panel')).toBeVisible();

    // A relaunch brings back each session's own.
    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    await openSession('Paginate the catalog search');
    await expect(tabList('Top group tabs').getByRole('tab')).toHaveText(['Changes']);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);
    await openSession('Fix flaky upload test');
    await expect(page.locator('.workspace-view-session')).toHaveText('Fix flaky upload test');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await sidePanelToggle().click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Terminal']);
  });

  test('a drag still under way when the session changes is dropped nowhere', async () => {
    // Session B: Changes alone. Session A: Changes and Files.
    await openSession('Fix flaky upload test');
    await changesShortcut().click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes']);
    const other = await sessionIdOf('Fix flaky upload test');
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files']);

    // Files dragged to the bottom edge, the button still down.
    const area = (await page.locator('.side-panel-group-body').boundingBox())!;
    await dragTab(sidePanelTab('Files'), {
      x: area.x + area.width / 2,
      y: area.y + area.height * 0.9,
    });
    await expect(page.locator('.side-panel-drop-target[data-edge="bottom"]')).toBeVisible();

    // A notification click switches the window to B, then the button comes
    // up over B's side panel, at the same place.
    const appWindow = await app.browserWindow(page);
    await appWindow.evaluate(
      (browserWindow, sessionId) =>
        browserWindow.webContents.send('window:activate-session', sessionId),
      other,
    );
    await expect(page.locator('.workspace-view-session')).toHaveText('Fix flaky upload test');
    await expect(page.locator('.side-panel-drop-target')).toHaveCount(0);
    await page.mouse.move(area.x + area.width / 2, area.y + area.height * 0.92, { steps: 2 });
    await page.mouse.up();

    // Neither session's side panel changed.
    await waitOutDragClickGuard();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes']);
    await expect(page.locator('.side-panel-group')).toHaveCount(1);
    await openSession('Paginate the catalog search');
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files']);
    await expect(page.locator('.side-panel-group')).toHaveCount(1);
  });

  test('another window follows a session’s side panel, so a workspace that moves keeps it', async () => {
    // A second window, opened before anything is arranged, so it reads no
    // layout as it starts: it can only learn of one from the first window.
    const opened = app.waitForEvent('window');
    await page.keyboard.press(newWindowChord());
    const second = await opened;
    await second.waitForLoadState('domcontentloaded');

    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files']);

    // The first window moves to another workspace, which lets Sprocket go.
    await page.evaluate(
      (folder) => window.workspaceAPI.createWorkspace('Field notes', folder, false),
      path.join(root, 'notes'),
    );
    const rail = (target: Page) =>
      target.getByRole('navigation', { name: 'Workspaces', exact: true });
    await rail(page)
      .getByRole('button', { name: /Field notes/ })
      .click();

    // The second window takes Sprocket: the session's side panel is as the
    // first window left it.
    await rail(second)
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await second
      .locator('.session-nav-item')
      .filter({ hasText: 'Paginate the catalog search' })
      .click();
    await expect(
      second.getByRole('tablist', { name: 'Side panel tabs' }).getByRole('tab'),
    ).toHaveText(['Changes', 'Files']);
  });

  test('a split survives a restart', async () => {
    await splitChangesOverFiles();

    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    await openSession('Paginate the catalog search');
    await expect(tabList('Top group tabs').getByRole('tab')).toHaveText(['Changes']);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);
  });

  test('with remembering off, a restart starts from the defaults', async () => {
    await splitChangesOverFiles();

    // A function, so that it finds the window of the app relaunched below.
    const sidePanel = () => page.getByTestId('side-panel');
    const panelWidth = async () => {
      const box = await sidePanel().boundingBox();
      if (!box) throw new Error('the side panel is not on screen');
      return box.width;
    };
    const atDefault = await panelWidth();
    // The side panel's edge dragged 60px into the conversation, so its width
    // is no longer the default one.
    const separator = page.locator('.resize-handle:has(+ [data-testid="side-panel"])');
    const edge = (await separator.boundingBox())!;
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
    await page.mouse.down();
    await page.mouse.move(edge.x + edge.width / 2 - 60, edge.y + edge.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect.poll(panelWidth).toBeGreaterThan(atDefault + 40);
    const widened = await panelWidth();

    await openAppearanceSettings();
    await expect(rememberLayout()).toBeChecked();
    await expect(rememberLayout()).toHaveAccessibleDescription(
      'On: each session’s tabs and splits come back the way you left them. Off: each session’s side panel starts as a single group at every launch, and a shortcut opens its tab there.',
    );
    await rememberLayout().uncheck();
    await expect(rememberLayout()).not.toBeChecked();
    // Off keeps the arrangement on screen for the rest of the run.
    await page.keyboard.press('Escape');
    await expect(settings()).toHaveCount(0);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);

    await app.close();
    ({ app, page } = await launchElectron({ userDataDir }));
    await openSession('Paginate the catalog search');
    await expect(page.locator('.workspace-view-session')).toHaveText('Paginate the catalog search');
    await expect(sidePanelToggle()).toHaveAccessibleName('Show side panel');
    await expect(sidePanel()).toHaveCount(0);

    await sidePanelToggle().click();
    await expect(page.locator('.side-panel-group')).toHaveCount(1);
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['New tab']);
    // Sizes are remembered whatever the setting says.
    await expect.poll(async () => Math.abs((await panelWidth()) - widened)).toBeLessThanOrEqual(2);

    await openAppearanceSettings();
    await expect(rememberLayout()).not.toBeChecked();
  });

  test('a tab closed from the keyboard hands it to a tab still on screen, else the conversation', async () => {
    const bottomFiles = () =>
      tabList('Bottom group tabs').getByRole('tab', { name: 'Files', exact: true });
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');

    // A group's only tab, closed from its menu: its bar goes with it, and the
    // keyboard goes to the group left.
    await bottomFiles().focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Close', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(tabList('Bottom group tabs')).toHaveCount(0);
    await expect(sidePanelTab('Changes')).toBeFocused();

    // The same by Delete.
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');
    await bottomFiles().focus();
    await page.keyboard.press('Delete');
    await expect(tabList('Bottom group tabs')).toHaveCount(0);
    await expect(sidePanelTab('Changes')).toBeFocused();

    // The last tab of all: the side panel hides, and the keyboard goes back
    // to the conversation.
    await page.keyboard.press('Delete');
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await expect(conversation()).toBeFocused();
  });

  test('a right-click on a tab leaves the keyboard in the conversation', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();

    // On its close button, then an item.
    await conversation().focus();
    await page.getByRole('button', { name: 'Close Files tab', exact: true }).click({
      button: 'right',
    });
    await page.getByRole('menuitem', { name: 'Split down', exact: true }).click();
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);
    await expect(conversation()).toBeFocused();

    // On the tab itself, then dismissed.
    await tabList('Top group tabs')
      .getByRole('tab', { name: 'Changes', exact: true })
      .click({ button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(conversation()).toBeFocused();
  });

  test('a Terminal tab in a group hidden by Maximize starts no shell', async () => {
    const shell = page.getByTestId('session-shell');
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await expect(shell).toHaveCount(1);
    await chooseFromTabMenu(sidePanelTab('Terminal'), 'Split down');
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Terminal']);
    await expect(shell).toHaveCount(1);

    await group('Top group tabs').getByRole('button', { name: 'Maximize group' }).click();
    await expect(shell).toHaveCount(0);
    // Away to another session and back: the maximized layout mounts again,
    // and the hidden group's Terminal with it does not.
    const shellMounts = await countShellMounts();
    await openSession('Fix flaky upload test');
    await expect(page.locator('.workspace-view-session')).toHaveText('Fix flaky upload test');
    await openSession('Paginate the catalog search');
    await expect(page.locator('.workspace-view-session')).toHaveText('Paginate the catalog search');
    await expect(page.locator('.git-review-panel')).toBeVisible();
    await expect(shell).toHaveCount(0);
    expect(await shellMounts()).toBe(0);

    await group('Top group tabs').getByRole('button', { name: 'Restore group' }).click();
    await expect(page.locator('.shell-directory')).toHaveText(
      `Started in: ${path.join(root, 'catalog-portal')}`,
    );
    expect(await shellMounts()).toBe(1);
  });

  test('a key held to close the last tab never repeats into the conversation', async () => {
    await openSession('Paginate the catalog search');
    await expect(conversation()).toBeVisible();
    // Every key the conversation's terminal is sent, its repeats marked. On
    // capture, as xterm listens: it stops each key there.
    await conversation().evaluate((element) => {
      const heard: string[] = [];
      (window as unknown as { __heard: string[] }).__heard = heard;
      element.addEventListener(
        'keydown',
        (event) => heard.push(event.repeat ? `${event.key} repeat` : event.key),
        true,
      );
    });
    const heard = () =>
      page.evaluate(() => (window as unknown as { __heard: string[] }).__heard.splice(0));

    // Backspace held on the last tab closes it, and the keyboard goes back
    // to the conversation, where its repeats would delete the person's text.
    await changesShortcut().click();
    await sidePanelTab('Changes').focus();
    await page.keyboard.down('Backspace');
    await expect(conversation()).toBeFocused();
    await page.keyboard.down('Backspace');
    await page.keyboard.down('Backspace');
    await page.keyboard.up('Backspace');
    // Pressed again, the key is the person's, meant for the conversation.
    await page.keyboard.press('Backspace');
    expect(await heard()).toEqual(['Backspace']);

    // Escape held on a lone placeholder: its repeats would interrupt Claude.
    await sidePanelToggle().click();
    await expect(newTabList()).toBeFocused();
    await page.keyboard.down('Escape');
    await expect(conversation()).toBeFocused();
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    expect(await heard()).toEqual([]);

    // Enter held on the menu's Close: its repeats would submit the composer.
    await changesShortcut().click();
    await sidePanelTab('Changes').focus();
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: 'Close', exact: true })).toBeFocused();
    await page.keyboard.down('Enter');
    await expect(conversation()).toBeFocused();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    expect(await heard()).toEqual([]);

    // Escape held in Changes, which closes it from inside: the same.
    await changesShortcut().click();
    await page.getByPlaceholder('Enter commit message...').focus();
    await page.keyboard.down('Escape');
    await expect(conversation()).toBeFocused();
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    expect(await heard()).toEqual([]);
  });

  test('a tab closed by its ✕ takes the keyboard only when the tab had it', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const closeButton = (title: string) =>
      page.getByRole('button', { name: `Close ${title} tab`, exact: true });

    // From the conversation, the keyboard stays there.
    await conversation().focus();
    await closeButton('Changes').click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Files']);
    await expect(conversation()).toBeFocused();

    // On the tab, it goes to the tab now in front, as a close from the keyboard does.
    await changesShortcut().click();
    await sidePanelTab('Changes').focus();
    await closeButton('Changes').click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Files']);
    await expect(sidePanelTab('Files')).toBeFocused();

    // In what the tab shows, the same.
    await changesShortcut().click();
    await sidePanelTab('Files').click();
    await page.getByTestId('files-tree').getByText('src', { exact: true }).click();
    await closeButton('Files').click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes']);
    await expect(sidePanelTab('Changes')).toBeFocused();
  });

  test('a tab moved or closed from its menu takes the keyboard out of its content to a tab', async () => {
    const tree = page.getByTestId('files-tree');
    const keyboardInTree = () =>
      tree.evaluate((element) => element.contains(document.activeElement));
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');

    // Moved: the content goes with the tab, and the keyboard to its trigger
    // in the bar it moved to.
    await tree.getByText('src', { exact: true }).click();
    expect(await keyboardInTree()).toBe(true);
    await chooseFromTabMenu(
      tabList('Bottom group tabs').getByRole('tab', { name: 'Files', exact: true }),
      'Move to other group',
    );
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files']);
    await expect(sidePanelTab('Files')).toBeFocused();

    // Closed: to the tab now in front.
    await tree.getByText('src', { exact: true }).click();
    expect(await keyboardInTree()).toBe(true);
    await chooseFromTabMenu(sidePanelTab('Files'), 'Close');
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes']);
    await expect(sidePanelTab('Changes')).toBeFocused();
  });

  test('Close group hands the keyboard to the group left, and a click on it leaves it alone', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');

    // From the keyboard.
    await group('Bottom group tabs').getByRole('button', { name: 'Close group' }).focus();
    await page.keyboard.press('Enter');
    await expect(tabList('Bottom group tabs')).toHaveCount(0);
    await expect(sidePanelTab('Changes')).toBeFocused();

    // By the pointer, from the conversation.
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');
    await conversation().focus();
    await group('Bottom group tabs').getByRole('button', { name: 'Close group' }).click();
    await expect(tabList('Bottom group tabs')).toHaveCount(0);
    await expect(conversation()).toBeFocused();
  });

  test('dragging a tab to the bottom edge splits the panel', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(sidePanelTab('Files')).toHaveAttribute('aria-selected', 'true');
    // A drag is the pointer's: the keyboard stays in the conversation.
    await conversation().focus();
    const host = page.locator('.browser-host');
    await expect(host).not.toHaveAttribute('data-dragging');

    const area = (await page.locator('.side-panel-group-body').boundingBox())!;
    await dragTab(sidePanelTab('Files'), {
      x: area.x + area.width / 2,
      y: area.y + area.height * 0.9,
    });
    await expect(page.locator('.side-panel-drop-target[data-edge="bottom"]')).toBeVisible();
    // Pages let the pointer through while the tab is dragged, and nothing
    // has moved before the drop.
    await expect(host).toHaveAttribute('data-dragging', '');
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files']);
    // What follows the pointer is drawn opaque, as a menu is, so it reads
    // over a page of any colour, in either theme.
    const preview = page.locator('.side-panel-tab-drag-preview');
    await expect(preview).toHaveText('Files');
    expect(await preview.evaluate((element) => getComputedStyle(element).backgroundColor)).toMatch(
      /^rgb\(/,
    );
    await page.mouse.up();

    await expect(page.locator('.side-panel-drop-target')).toHaveCount(0);
    await expect(host).not.toHaveAttribute('data-dragging');
    await expect(tabList('Top group tabs').getByRole('tab')).toHaveText(['Changes']);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);
    await expect(conversation()).toBeFocused();

    // Back onto the top bar, before Changes: one group again.
    const changes = await tabBox(
      tabList('Top group tabs').getByRole('tab', { name: 'Changes', exact: true }),
    );
    await dragTab(tabList('Bottom group tabs').getByRole('tab', { name: 'Files', exact: true }), {
      x: changes.x + 4,
      y: changes.y + changes.height / 2,
    });
    await expect(page.locator('.side-panel-drop-caret')).toBeVisible();
    await page.mouse.up();
    await expect(tabList('Bottom group tabs')).toHaveCount(0);
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Files', 'Changes']);
    await expect(conversation()).toBeFocused();
  });

  test('a tab dragged along its bar lands where the caret shows, never past the "+"', async () => {
    // Wide enough that the bar has room after its "+".
    const appWindow = await app.browserWindow(page);
    await appWindow.evaluate((browserWindow) => browserWindow.setContentSize(1400, 800));
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await plusButton().click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files', 'New tab']);
    const caret = page.locator('.side-panel-drop-caret');
    const middle = (box: { x: number; width: number }) => box.x + box.width / 2;

    // The placeholder is never dragged: no caret follows it.
    const first = await tabBox(sidePanelTab('Changes'));
    await dragTab(sidePanelTab('New tab'), { x: first.x + 4, y: first.y + first.height / 2 });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await expect(caret).toHaveCount(0);
    await expect(page.locator('.side-panel-tab[data-dragging]')).toHaveCount(0);
    await page.mouse.up();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files', 'New tab']);

    // Past the middle of Files, Changes goes one place along: between Files
    // and the placeholder, counted without Changes itself.
    const files = await tabBox(sidePanelTab('Files'));
    const placeholder = await tabBox(sidePanelTab('New tab'));
    await dragTab(sidePanelTab('Changes'), {
      x: files.x + files.width - 2,
      y: files.y + files.height / 2,
    });
    await expect(caret).toBeVisible();
    const between = middle((await caret.boundingBox())!);
    expect(between).toBeGreaterThanOrEqual(files.x + files.width - 1);
    expect(between).toBeLessThanOrEqual(placeholder.x + 1);
    await page.mouse.up();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Files', 'Changes', 'New tab']);

    // The bar's free space after its "+" is the bar too: a drop there goes
    // at the end, and the caret is drawn before the "+".
    const plus = (await plusButton().boundingBox())!;
    const controls = (await group('Side panel tabs')
      .getByRole('button', { name: 'Close group' })
      .boundingBox())!;
    expect(controls.x - (plus.x + plus.width)).toBeGreaterThan(40);
    await dragTab(sidePanelTab('Changes'), {
      x: (plus.x + plus.width + controls.x) / 2,
      y: plus.y + plus.height / 2,
    });
    await expect(caret).toBeVisible();
    const end = (await caret.boundingBox())!;
    expect(end.x + end.width).toBeLessThanOrEqual(plus.x);
    await page.mouse.up();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Files', 'New tab', 'Changes']);
  });

  test('Escape cancels a drag and reaches nothing else, the conversation included', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    // Every key the conversation's terminal is sent, on capture as xterm listens.
    await conversation().evaluate((element) => {
      const heard: string[] = [];
      (window as unknown as { __heard: string[] }).__heard = heard;
      element.addEventListener(
        'keydown',
        (event) => heard.push(event.repeat ? `${event.key} repeat` : event.key),
        true,
      );
    });
    const heard = () =>
      page.evaluate(() => (window as unknown as { __heard: string[] }).__heard.splice(0));
    // The person is typing to Claude.
    await conversation().focus();
    await page.keyboard.type('hi');
    expect(await heard()).toEqual(['h', 'i']);

    // Dragged by its ✕, which leaves the keyboard in the conversation.
    const area = (await page.locator('.side-panel-group-body').boundingBox())!;
    await dragTab(page.getByRole('button', { name: 'Close Files tab', exact: true }), {
      x: area.x + area.width / 2,
      y: area.y + area.height * 0.9,
    });
    const target = page.locator('.side-panel-drop-target');
    await expect(target).toBeVisible();
    await expect(conversation()).toBeFocused();

    // Escape, held: the drag is cancelled, and neither the key nor its
    // repeats reach the conversation, where Escape interrupts Claude.
    await page.keyboard.down('Escape');
    await expect(target).toHaveCount(0);
    await page.keyboard.down('Escape');
    await page.keyboard.up('Escape');
    await page.mouse.up();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files']);
    await expect(tabList('Bottom group tabs')).toHaveCount(0);
    expect(await heard()).toEqual([]);
    await expect(conversation()).toBeFocused();
    // Pressed once the drag is over, Escape is the conversation's again.
    await page.keyboard.press('Escape');
    expect(await heard()).toEqual(['Escape']);
  });

  test('Escape is held only while a drag lasts, even one that ends before it begins', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await conversation().evaluate((element) => {
      const heard: string[] = [];
      (window as unknown as { __heard: string[] }).__heard = heard;
      element.addEventListener('keydown', (event) => heard.push(event.key), true);
    });
    const heard = () =>
      page.evaluate(() => (window as unknown as { __heard: string[] }).__heard.splice(0));
    await conversation().focus();

    // A press, a move past the 6px that starts a drag, and the release, all
    // in one task: the drag ends before dnd-kit has rendered its start, and
    // so with neither its end nor its cancel.
    await sidePanelTab('Files').evaluate((trigger) => {
      const box = trigger.getBoundingClientRect();
      const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
      const send = (target: EventTarget, type: string, dx: number) =>
        target.dispatchEvent(
          new MouseEvent(type, { bubbles: true, button: 0, ...at, clientX: at.clientX + dx }),
        );
      send(trigger, 'mousedown', 0);
      send(document, 'mousemove', 10);
      send(document, 'mouseup', 10);
    });
    await expect(conversation()).toBeFocused();
    await page.keyboard.press('Escape');
    expect(await heard()).toEqual(['Escape']);
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files']);

    // A drag that does begin holds Escape until it is over, and no longer.
    const area = (await page.locator('.side-panel-group-body').boundingBox())!;
    await dragTab(page.getByRole('button', { name: 'Close Files tab', exact: true }), {
      x: area.x + area.width / 2,
      y: area.y + area.height * 0.9,
    });
    await expect(page.locator('.side-panel-drop-target')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.side-panel-drop-target')).toHaveCount(0);
    await page.mouse.up();
    expect(await heard()).toEqual([]);
    await page.keyboard.press('Escape');
    expect(await heard()).toEqual(['Escape']);
  });

  test('a Ctrl-press on a tab or its ✕, which opens its menu, never drags it', async () => {
    test.skip(
      process.platform !== 'darwin',
      'Ctrl with the main button is the context click on macOS',
    );
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const dragging = page.locator('.side-panel-tab[data-dragging]');
    const twoFrames = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
    /**
     * Presses on `target`, Ctrl held or not, and moves 30px left and up with
     * the button down: away from where the menu opens, below and right of
     * the press, so letting go chooses none of its items.
     */
    const pressAndMove = async (target: Locator, ctrl: boolean) => {
      const box = (await target.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      if (ctrl) await page.keyboard.down('Control');
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 - 30, box.y + box.height / 2 - 8, { steps: 8 });
      await twoFrames();
    };
    const release = async (ctrl: boolean) => {
      await page.mouse.up();
      if (ctrl) await page.keyboard.up('Control');
      // A menu the press opened, shut.
      if (await page.getByRole('menu').count()) await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await waitOutDragClickGuard();
    };

    // Without Ctrl the same press drags: the control.
    await pressAndMove(sidePanelTab('Files'), false);
    await expect(dragging).toHaveCount(1);
    await page.keyboard.press('Escape');
    await release(false);

    for (const target of [
      sidePanelTab('Files'),
      page.getByRole('button', { name: 'Close Files tab', exact: true }),
    ]) {
      await pressAndMove(target, true);
      await expect(dragging).toHaveCount(0);
      await release(true);
      await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Files']);
    }
  });

  test('a tab closed while it is dragged still holds Escape until the drag is over', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    // Every key anything in the window is sent, wherever the keyboard is.
    await page.evaluate(() => {
      const heard: string[] = [];
      (window as unknown as { __heard: string[] }).__heard = heard;
      document.addEventListener(
        'keydown',
        (event) => {
          if (event.isTrusted) heard.push(event.key);
        },
        true,
      );
    });
    const heard = () =>
      page.evaluate(() => (window as unknown as { __heard: string[] }).__heard.splice(0));

    // Pressed, the tab takes the keyboard, so Delete there closes it while
    // it is dragged. The drag goes on without it until the release.
    const area = (await page.locator('.side-panel-group-body').boundingBox())!;
    await dragTab(sidePanelTab('Files'), {
      x: area.x + area.width / 2,
      y: area.y + area.height / 2,
    });
    await expect(page.locator('.side-panel-tab[data-dragging]')).toHaveCount(1);
    await expect(sidePanelTab('Files')).toBeFocused();
    await page.keyboard.press('Delete');
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes']);
    // It carries no tab from here: over a bar no caret says where one would
    // go, and nothing follows the pointer.
    const bar = (await sidePanelTabs().boundingBox())!;
    await page.mouse.move(bar.x + bar.width - 4, bar.y + bar.height / 2, { steps: 4 });
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    await expect(page.locator('.side-panel-drop-caret')).toHaveCount(0);
    await expect(page.locator('.side-panel-tab-drag-preview')).toHaveCount(0);
    await page.mouse.move(area.x + area.width / 2, area.y + area.height / 3, { steps: 2 });
    expect(await heard()).toEqual(['Delete']);

    // Escape cancels it, before the release, and reaches nothing else.
    await page.keyboard.press('Escape');
    await expect(cancelAnnouncement()).toHaveText('The tab was not moved.');
    expect(await heard()).toEqual([]);
    await page.mouse.up();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes']);
    // Pressed once the drag is over, it is heard again.
    await page.keyboard.press('Escape');
    expect(await heard()).toEqual(['Escape']);
  });

  test('a tab closed while it is dragged leaves the keyboard where the close put it', async () => {
    await openSession('Paginate the catalog search');
    await changesShortcut().click();
    const area = (await page.locator('.side-panel-group-body').boundingBox())!;
    /** From the conversation, Files pressed, dragged, and closed by Delete on the way. */
    const closeFilesMidDrag = async () => {
      await page.getByRole('button', { name: 'Files', exact: true }).click();
      await conversation().focus();
      await dragTab(sidePanelTab('Files'), {
        x: area.x + area.width / 2,
        y: area.y + area.height / 2,
      });
      await expect(page.locator('.side-panel-tab[data-dragging]')).toHaveCount(1);
      await page.keyboard.press('Delete');
      await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes']);
      await expect(sidePanelTab('Changes')).toBeFocused();
    };
    const twoFrames = () =>
      page.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );

    // Released: there is no tab to drop, nor a keyboard to give back.
    await closeFilesMidDrag();
    await page.mouse.up();
    await twoFrames();
    await expect(sidePanelTab('Changes')).toBeFocused();

    // Cancelled by Escape, before the release: the same. It begins with a
    // click on Files.
    await waitOutDragClickGuard();
    await closeFilesMidDrag();
    await page.keyboard.press('Escape');
    await expect(cancelAnnouncement()).toHaveText('The tab was not moved.');
    await page.mouse.up();
    await twoFrames();
    await expect(sidePanelTab('Changes')).toBeFocused();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes']);
  });

  test('no layout change remounts the conversation terminal', async () => {
    await openSession('Paginate the catalog search');
    const xterm = page.locator('[data-conversation-terminal] .xterm');
    await expect(xterm).toBeVisible();
    // The conversation's xterm, which a remount would replace, and the
    // browser's host, which lives at the layout's root and which no layout
    // change may touch.
    await page.evaluate(() => {
      const kept = window as unknown as Record<string, Element | null>;
      kept.__conversation = document.querySelector('[data-conversation-terminal] .xterm');
      kept.__browserHost = document.querySelector('.browser-host');
    });
    const same = () =>
      page.evaluate(() => {
        const kept = window as unknown as Record<string, Element | null>;
        const still = (name: string, selector: string) =>
          !!kept[name]?.isConnected && document.querySelector(selector) === kept[name];
        return {
          conversation: still('__conversation', '[data-conversation-terminal] .xterm'),
          browserHost: still('__browserHost', '.browser-host'),
        };
      });
    const untouched = async (after: string) =>
      expect(await same(), after).toEqual({ conversation: true, browserHost: true });
    const width = async () => {
      const box = await xterm.boundingBox();
      if (!box) throw new Error('the conversation has no terminal on screen');
      return box.width;
    };
    const shell = page.getByTestId('session-shell');
    /**
     * Changes' review, behind another tab in its group, held on to: a group
     * that survives a split or an unsplit keeps its views, so a commit
     * message typed there is not lost.
     */
    const holdReview = () =>
      page.evaluate(() => {
        const kept = window as unknown as Record<string, Element | null>;
        kept.__review = document.querySelector('.git-review-panel');
        return kept.__review !== null;
      });
    const sameReview = () =>
      page.evaluate(() => {
        const kept = (window as unknown as Record<string, Element | null>).__review;
        return !!kept?.isConnected && document.querySelector('.git-review-panel') === kept;
      });

    // Shown, the side panel takes its width from the conversation, which
    // only resizes. On this window the info panel steps aside for it
    // (`stepAside.ts`), which only resizes the conversation too, so every
    // step below has the pane to itself, and the side panel's edge drag
    // lands on the conversation.
    const infoPanel = page.getByTestId('info-panel');
    await expect(infoPanel).toBeVisible();
    const withInfo = await width();
    const pane = (await page.locator('.workspace-view-content').boundingBox())?.width ?? 0;
    await sidePanelToggle().click();
    await expect(newTabList()).toBeFocused();
    await expect(infoPanel).toHaveCount(0);
    await untouched('the side panel shown, the info panel stepped aside');
    await newTabList().getByRole('option', { name: 'Changes' }).click();
    await expect(sidePanelTab('Changes')).toHaveAttribute('aria-selected', 'true');
    await expect.poll(width).toBeLessThan(pane - 100);
    await untouched('Changes chosen');

    // Files, Terminal and Browser, each opened in the same group.
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await expect(sidePanelTab('Files')).toHaveAttribute('aria-selected', 'true');
    await untouched('Files opened');
    await page.getByRole('button', { name: 'Terminal', exact: true }).click();
    await expect(shell).toHaveCount(1);
    await untouched('Terminal opened');
    await page.keyboard.press(browserChord());
    await expect(page.getByTestId('browser-panel')).toBeVisible();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText([
      'Changes',
      'Files',
      'Terminal',
      'Browser',
    ]);
    await untouched('Browser opened');
    expect(await holdReview()).toBe(true);

    // Files split down by its menu, its group maximized, then restored.
    await chooseFromTabMenu(sidePanelTab('Files'), 'Split down');
    await expect(tabList('Top group tabs').getByRole('tab')).toHaveText([
      'Changes',
      'Terminal',
      'Browser',
    ]);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files']);
    await untouched('Files split down');
    expect(await sameReview(), 'Changes kept through the split').toBe(true);
    await group('Bottom group tabs').getByRole('button', { name: 'Maximize group' }).click();
    await expect(tabList('Top group tabs')).toHaveCount(0);
    await untouched('the bottom group maximized');
    await group('Bottom group tabs').getByRole('button', { name: 'Restore group' }).click();
    await expect(tabList('Top group tabs')).toHaveCount(1);
    await untouched('the bottom group restored');
    // Maximize took the group hidden behind it off the screen, its views
    // with it, by design: the check above does see a view replaced.
    await expect(page.locator('.git-review-panel')).toHaveCount(1);
    expect(await sameReview(), 'Changes back after Maximize').toBe(false);
    expect(await holdReview()).toBe(true);

    // Terminal dragged onto the bottom bar, after Files.
    const files = await tabBox(
      tabList('Bottom group tabs').getByRole('tab', { name: 'Files', exact: true }),
    );
    // The top bar is scrolled sideways, to show Browser in front: a tab
    // dragged out of it still lands where the pointer lets go.
    expect(await tabList('Top group tabs').evaluate((list) => list.scrollLeft)).toBeGreaterThan(0);
    await dragTab(tabList('Top group tabs').getByRole('tab', { name: 'Terminal', exact: true }), {
      x: files.x + files.width + 20,
      y: files.y + files.height / 2,
    });
    await expect(page.locator('.side-panel-drop-caret')).toBeVisible();
    const caret = (await page.locator('.side-panel-drop-caret').boundingBox())!;
    expect(caret.x).toBeGreaterThanOrEqual(files.x + files.width - 2);
    await untouched('Terminal dragged');
    await page.mouse.up();
    await expect(tabList('Top group tabs').getByRole('tab')).toHaveText(['Changes', 'Browser']);
    await expect(tabList('Bottom group tabs').getByRole('tab')).toHaveText(['Files', 'Terminal']);
    await expect(shell).toHaveCount(1);
    await untouched('Terminal dropped on the bottom bar');
    expect(await sameReview(), 'Changes kept through the drag').toBe(true);

    // The bottom group closed, with its two tabs.
    await waitOutDragClickGuard();
    await group('Bottom group tabs').getByRole('button', { name: 'Close group' }).click();
    await expect(tabList('Bottom group tabs')).toHaveCount(0);
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Browser']);
    await expect(shell).toHaveCount(0);
    await untouched('the bottom group closed');
    expect(await sameReview(), 'Changes kept through Close group').toBe(true);

    // The side panel's edge dragged 80px into the conversation.
    const separator = page.locator('.resize-handle:has(+ [data-testid="side-panel"])');
    const edge = (await separator.boundingBox())!;
    const beside = await width();
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
    await page.mouse.down();
    await page.mouse.move(edge.x + edge.width / 2 - 80, edge.y + edge.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect.poll(width).toBeLessThan(beside - 60);
    await untouched('the side panel widened');

    // Hidden and shown with ⌥⌘B.
    await conversation().focus();
    await page.keyboard.press(sidePanelChord);
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await untouched('the side panel hidden');
    await page.keyboard.press(sidePanelChord);
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Changes', 'Browser']);
    await untouched('the side panel shown again');

    // Every tab closed, until the side panel hides with the last.
    await page.getByRole('button', { name: 'Close Changes tab', exact: true }).click();
    await expect(sidePanelTabs().getByRole('tab')).toHaveText(['Browser']);
    await untouched('Changes closed');
    await page.getByRole('button', { name: 'Close Browser tab', exact: true }).click();
    await expect(page.getByTestId('side-panel')).toHaveCount(0);
    await untouched('Browser closed, and the side panel with it');
    // The width it had beside the info panel again, which is back.
    await expect(infoPanel).toBeVisible();
    await expect.poll(width).toBeGreaterThan(withInfo - 2);
    await untouched('the info panel back');

    // The info panel hidden by its button, shown again by ⌥⌘J, then its edge
    // dragged 40px into the conversation: each only resizes it.
    await page.getByRole('button', { name: 'Hide info panel', exact: true }).click();
    await expect(infoPanel).toHaveCount(0);
    await expect.poll(width).toBeGreaterThan(withInfo + 200);
    await untouched('the info panel hidden');
    const alone = await width();
    await conversation().focus();
    await page.keyboard.press(infoPanelChord());
    await expect(infoPanel).toBeVisible();
    await expect.poll(width).toBeLessThan(alone - 200);
    await untouched('the info panel shown');
    const infoEdge = (await page.locator('.info-panel-resize-handle').boundingBox())!;
    const besideInfo = await width();
    await page.mouse.move(infoEdge.x + infoEdge.width / 2, infoEdge.y + infoEdge.height / 2);
    await page.mouse.down();
    await page.mouse.move(infoEdge.x + infoEdge.width / 2 - 40, infoEdge.y + infoEdge.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    await expect.poll(width).toBeLessThan(besideInfo - 20);
    await untouched('the info panel widened');
  });
});
