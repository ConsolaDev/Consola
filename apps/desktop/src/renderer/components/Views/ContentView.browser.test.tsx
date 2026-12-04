/**
 * A session's pane keeps its conversation through every change of the side
 * panel and the info panel (AGENTS.md, "The Side Panel Holds Tabs"): the
 * conversation's panel stays the unconditional first child of `ContentView`'s
 * group, so showing, hiding, opening, splitting, maximizing and closing beside
 * it only resizes it. A remount would reattach the terminal at a captured size
 * and could lose the prompt's frame ("Terminals Outlive Their Views"). The
 * layout's root keeps the pages (`BrowserHost`), which no change may touch
 * either. And a shell mounts only in front, so a Terminal tab behind another,
 * hidden by Maximize, or for a removed worktree starts nothing.
 */
import { describe, expect, it } from 'vitest';
import { groupsOf } from '../../sidePanel/layout';
import { useSidePanelStore } from '../../stores/sidePanelStore';
import { fake } from '../../testing/bridge';
import { REPOSITORY_PATH, workspaceWithSessions } from '../../testing/builders';
import { renderContentView } from '../../testing/mount';
import { frames } from '../../testing/render';

const sidePanel = () => useSidePanelStore.getState();

/** The side panel's groups, top or left first. */
function groups() {
  const found = groupsOf(sidePanel().layout);
  if (found.length === 0) throw new Error('The side panel has no group.');
  return found;
}

/** Takes the elements a remount would replace, and says after each change whether they stayed. */
function holdOn(selectors: Record<string, string>) {
  const held = Object.fromEntries(
    Object.entries(selectors).map(([name, selector]) => {
      const element = document.querySelector(selector);
      if (!element) throw new Error(`Nothing to hold on to: ${selector}`);
      return [name, element];
    }),
  );
  return async (after: string) => {
    await frames();
    const replaced = Object.entries(selectors)
      .filter(([name, selector]) => document.querySelector(selector) !== held[name])
      .map(([name]) => name);
    expect(replaced, `replaced once ${after}`).toEqual([]);
  };
}

/** The conversation's width on screen. */
const widthOf = (selector: string) =>
  document.querySelector(selector)?.getBoundingClientRect().width ?? 0;

describe('a session’s pane', () => {
  it('never remounts the conversation’s terminal, or the pages, as the panels beside it change', async () => {
    await renderContentView();
    const terminal = '[data-conversation-terminal] .xterm';
    await expect.poll(() => document.querySelector(terminal)).not.toBeNull();
    await expect.poll(() => document.querySelector('.info-panel')).not.toBeNull();
    const untouched = holdOn({ terminal, pages: '.browser-host' });
    const alone = widthOf('.workspace-view-content');

    sidePanel().openKind('changes');
    await expect.poll(() => document.querySelector('.git-review-panel')).not.toBeNull();
    // Real layout: the side panel takes its width from the conversation, which only resizes.
    await expect.poll(() => widthOf(terminal)).toBeLessThan(alone - 300);
    await untouched('the side panel shows Changes');

    sidePanel().openKind('files');
    sidePanel().openKind('terminal');
    await expect.poll(() => document.querySelector('[data-testid="session-shell"]')).not.toBeNull();
    await untouched('Files and Terminal opened');

    sidePanel().splitWithTab(groups()[0].id, 'files', 'bottom');
    await expect.poll(() => groups().length).toBe(2);
    await untouched('Files split down');

    sidePanel().toggleMaximize(groups()[1].id);
    await expect.poll(() => document.querySelectorAll('.side-panel-group').length).toBe(1);
    await untouched('the bottom group maximized');
    sidePanel().toggleMaximize(groups()[1].id);
    await expect.poll(() => document.querySelectorAll('.side-panel-group').length).toBe(2);
    await untouched('the bottom group restored');

    sidePanel().closeGroup(groups()[1].id);
    await expect.poll(() => document.querySelectorAll('.side-panel-group').length).toBe(1);
    await untouched('the bottom group closed');

    sidePanel().setInfoVisible(false);
    await expect.poll(() => document.querySelector('.info-panel')).toBeNull();
    await untouched('the info panel hidden');
    sidePanel().setInfoVisible(true);
    await expect.poll(() => document.querySelector('.info-panel')).not.toBeNull();
    await untouched('the info panel shown');

    sidePanel().toggleVisible();
    await expect.poll(() => document.querySelector('.side-panel')).toBeNull();
    await expect.poll(() => widthOf(terminal)).toBeGreaterThan(alone - 400);
    await untouched('the side panel hidden');
    sidePanel().toggleVisible();
    await expect.poll(() => document.querySelector('.side-panel')).not.toBeNull();
    await untouched('the side panel shown again');

    // One terminal view, attached once and never let go.
    expect(fake.calls('terminalAPI', 'create')).toHaveLength(1);
    expect(fake.calls('terminalAPI', 'detach')).toHaveLength(0);
  });

  it('never remounts a conversation session’s pane, nor lets its conversation go', async () => {
    const view = await renderContentView({
      world: { workspaces: [workspaceWithSessions([{ onMachineHost: true, hasStarted: false }])] },
    });
    const pane = '[data-conversation-pane]';
    await expect.poll(() => document.querySelector(pane)).not.toBeNull();
    const untouched = holdOn({ pane, pages: '.browser-host' });

    sidePanel().openKind('changes');
    await expect.poll(() => document.querySelector('.git-review-panel')).not.toBeNull();
    await untouched('the side panel shows Changes');
    sidePanel().splitWithTab(groups()[0].id, 'changes', 'right');
    sidePanel().setInfoVisible(false);
    sidePanel().toggleVisible();
    await expect.poll(() => document.querySelector('.side-panel')).toBeNull();
    await untouched('the panels changed and hid');

    const conversation = view.conversations.get(view.session().id);
    expect(conversation?.closed).toBe(false);
    expect(fake.calls('terminalAPI', 'create')).toHaveLength(0);
  });
});

describe('a shell in the side panel', () => {
  it('starts only once its Terminal tab is in front, on screen', async () => {
    await renderContentView();
    await expect
      .poll(() => document.querySelector('[data-conversation-terminal] .xterm'))
      .not.toBeNull();

    // Behind another tab: nothing.
    sidePanel().openKind('terminal');
    sidePanel().openKind('changes');
    await expect.poll(() => document.querySelector('.git-review-panel')).not.toBeNull();
    await frames();
    expect(fake.calls('shellAPI', 'attach')).toHaveLength(0);

    // In a group Maximize hides: nothing.
    sidePanel().splitWithTab(groups()[0].id, 'changes', 'bottom');
    sidePanel().toggleMaximize(groups()[1].id);
    await expect.poll(() => document.querySelectorAll('.side-panel-group').length).toBe(1);
    await frames();
    expect(fake.calls('shellAPI', 'attach')).toHaveLength(0);

    // Restored, it is in front of a group on screen: one shell.
    sidePanel().toggleMaximize(groups()[1].id);
    await expect.poll(() => document.querySelector('[data-testid="session-shell"]')).not.toBeNull();
    await expect.poll(() => fake.calls('shellAPI', 'attach').length).toBe(1);
  });

  it('starts nothing for a session whose worktree a rule removed', async () => {
    const path = '/work/sprocket/worktrees/catalog-portal-fix';
    await renderContentView({
      world: {
        workspaces: [
          workspaceWithSessions([
            {
              cwd: path,
              removedWorktree: {
                path,
                mainRepo: REPOSITORY_PATH,
                commit: 'abc1234',
                branch: 'fix/search',
                keepRef: 'refs/consola/worktrees/catalog-portal-fix',
                trigger: 'settled',
                removedAt: 0,
              },
            },
          ]),
        ],
      },
    });
    sidePanel().openKind('terminal');
    await expect.poll(() => document.querySelector('.side-panel')).not.toBeNull();
    // The tab says why there is nothing, where a shell would be.
    await expect
      .poll(() => document.querySelector('.side-panel')?.textContent)
      .toMatch(/worktree/i);
    await frames();
    expect(document.querySelector('[data-testid="session-shell"]')).toBeNull();
    expect(fake.calls('shellAPI', 'attach')).toHaveLength(0);
  });
});
