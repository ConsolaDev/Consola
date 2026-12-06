import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitFileStatus } from '../../types/electron';
import { isInFront } from '../../sidePanel/layout';
import { layoutOf, useSidePanelStore } from '../../stores/sidePanelStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { REPOSITORY_PATH, sessionFixture, workspaceFixture } from '../../testing/builders';
import { OPEN_IN_SHORTCUT_LABEL } from '../../utils/openInShortcut';
import { buildActionItems, buildFileItems } from './buildItems';
import type { PaletteContext } from './buildItems';
import type { ActionPaletteItem } from './types';

/**
 * The palette's rows (`buildItems.ts`): what is offered depends on where the
 * window is, and choosing a row does what it says. Rows that only exist
 * beside a session (the side panel's, the info panel's, the browser's, Open
 * in) go under the Inbox or Automations, as those parts' chords do nothing
 * there.
 */

// The stores read the window's identity as they load (`windowBridge.context`), which a Node
// test has no window for.
vi.mock('../../services/windowBridge', () => ({
  windowBridge: {
    context: { workspaceId: null, activeSessionId: null, overlay: null },
    setView: vi.fn(),
  },
}));
vi.mock('../../services/openInBridge', () => ({
  openInBridge: { list: vi.fn(async () => []), open: vi.fn(async () => ({ ok: true })) },
}));

const workspace = workspaceFixture();
const session = sessionFixture(workspace);

/** The window on `session`, with nothing open beside it, as `CommandPalette` reads it. */
function context(overrides: Partial<PaletteContext> = {}): PaletteContext {
  return {
    workspaces: [workspace],
    activeWorkspace: workspace,
    activeSession: session,
    selectableHarnesses: [],
    allSessions: [{ session, workspace }],
    exitedSessions: [],
    statuses: {},
    fileStatuses: new Map(),
    gitStatusRootPath: REPOSITORY_PATH,
    stagedCount: 0,
    commitMessage: '',
    tabKinds: [
      { id: 'changes', title: 'Changes', available: true },
      { id: 'files', title: 'Files', available: true },
      { id: 'pull-request', title: 'Pull request', available: false },
    ],
    isSidePanelVisible: false,
    isInfoPanelVisible: true,
    isOverlayOpen: false,
    terminalFontSize: 13,
    localServers: [],
    openInTargets: [],
    openInFavouriteId: undefined,
    openSettings: vi.fn(),
    ...overrides,
  };
}

const labels = (items: ActionPaletteItem[]) => items.map((item) => item.label);

function row(items: ActionPaletteItem[], label: string): ActionPaletteItem {
  const found = items.find((item) => item.label === label);
  if (!found) throw new Error(`No "${label}" row in: ${labels(items).join(', ')}`);
  return found;
}

beforeEach(() => {
  useSidePanelStore.setState(useSidePanelStore.getInitialState(), true);
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
});

describe('the side panel’s rows', () => {
  it('offer each kind that applies to the session, and choosing one brings it in front', async () => {
    const items = buildActionItems(context());
    expect(labels(items)).toEqual(expect.arrayContaining(['Open Changes', 'Open Files']));
    expect(labels(items)).not.toContain('Open Pull request');

    await row(items, 'Open Changes').run?.();
    const layout = layoutOf(useSidePanelStore.getState(), session.id);
    expect(layout.visible).toBe(true);
    expect(isInFront(layout, 'changes')).toBe(true);
  });

  it('say what choosing them will do', () => {
    expect(labels(buildActionItems(context()))).toEqual(
      expect.arrayContaining(['Show side panel', 'Hide info panel']),
    );
    expect(
      labels(buildActionItems(context({ isSidePanelVisible: true, isInfoPanelVisible: false }))),
    ).toEqual(expect.arrayContaining(['Hide side panel', 'Show info panel']));
  });

  it('are not offered under the Inbox or Automations, where their chords do nothing', () => {
    // Under an overlay the palette hands no tab kinds in (`currentTabFacts` is null there).
    const items = labels(buildActionItems(context({ isOverlayOpen: true, tabKinds: [] })));
    for (const label of ['Show side panel', 'Hide info panel', 'Open Changes', 'Open Files']) {
      expect(items).not.toContain(label);
    }
    // The browser's row stays: it opens the session's Browser tab, the person's own action.
    expect(items).toContain('Open address in browser…');
  });

  it('are not offered with no session open', () => {
    const items = labels(buildActionItems(context({ activeSession: null, tabKinds: [] })));
    expect(items).not.toContain('Show side panel');
    expect(items).not.toContain('Open address in browser…');
  });
});

describe('the browser’s rows', () => {
  it('offer the address, and each server the session’s folder started', () => {
    const items = labels(
      buildActionItems(
        context({
          localServers: [{ port: 5173, command: 'node', url: 'http://localhost:5173/' }],
        }),
      ),
    );
    expect(items).toEqual(
      expect.arrayContaining(['Open address in browser…', 'Open localhost:5173 — node']),
    );
  });
});

describe('Open in', () => {
  const targets = [
    { id: 'vscode', label: 'VS Code', kind: 'app' as const },
    { id: 'finder', label: 'Finder', kind: 'file-manager' as const },
  ];

  it('offers each app main found for the session’s folder, the favourite with its chord', () => {
    const items = buildActionItems(
      context({ openInTargets: targets, openInFavouriteId: 'finder' }),
    );
    expect(row(items, 'Open folder in VS Code').shortcutHint).toBeUndefined();
    expect(row(items, 'Open folder in Finder').shortcutHint).toBe(OPEN_IN_SHORTCUT_LABEL);
  });

  it('makes the app chosen the favourite', async () => {
    const items = buildActionItems(context({ openInTargets: targets }));
    await row(items, 'Open folder in VS Code').run?.();
    expect(useSettingsStore.getState().openInFavourite).toBe('vscode');
  });

  it('offers nothing for a removed worktree, which has no folder, nor under an overlay', () => {
    const path = '/work/sprocket/worktrees/catalog-portal-fix';
    const removed = sessionFixture(workspace, {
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
    });
    const gone = labels(
      buildActionItems(context({ activeSession: removed, openInTargets: targets })),
    );
    expect(gone).not.toContain('Open folder in VS Code');
    const covered = labels(
      buildActionItems(context({ isOverlayOpen: true, openInTargets: targets })),
    );
    expect(covered).not.toContain('Open folder in VS Code');
  });
});

describe('Workspace settings…', () => {
  it('opens Settings on the window’s workspace’s General section', async () => {
    const openSettings = vi.fn();
    await row(buildActionItems(context({ openSettings })), 'Workspace settings…').run?.();
    expect(openSettings).toHaveBeenCalledWith('general');
  });

  it('is not offered with no workspace open', () => {
    const items = labels(buildActionItems(context({ activeWorkspace: null, activeSession: null })));
    expect(items).not.toContain('Workspace settings…');
  });
});

describe('the git rows', () => {
  it('offer generating and committing only for a status read from the session’s checkout', () => {
    const fresh = context({ stagedCount: 2, commitMessage: 'fix: paginate the search' });
    expect(labels(buildActionItems(fresh))).toEqual(
      expect.arrayContaining(['Generate commit message', 'Commit staged changes']),
    );
    const stale = context({ ...fresh, gitStatusRootPath: '/work/sprocket/another-repo' });
    expect(labels(buildActionItems(stale))).not.toContain('Generate commit message');
    expect(labels(buildActionItems(stale))).toContain('Refresh git status');
  });

  it('offer committing only once there is a message', () => {
    const items = labels(buildActionItems(context({ stagedCount: 2 })));
    expect(items).toContain('Generate commit message');
    expect(items).not.toContain('Commit staged changes');
  });
});

describe('buildFileItems', () => {
  const changed = new Map<string, GitFileStatus>([
    ['src/search/results.ts', 'modified'],
    ['src/search/results.test.ts', 'untracked'],
  ]);

  it('lists the changed files of the session’s checkout', () => {
    const items = buildFileItems(context({ fileStatuses: changed }));
    expect(items.map((item) => [item.label, item.context, item.status, item.rootPath])).toEqual([
      ['results.ts', 'src/search/results.ts', 'modified', REPOSITORY_PATH],
      ['results.test.ts', 'src/search/results.test.ts', 'untracked', REPOSITORY_PATH],
    ]);
  });

  it('lists none from a status read for another checkout, nor with no session', () => {
    expect(
      buildFileItems(context({ fileStatuses: changed, gitStatusRootPath: '/work/elsewhere' })),
    ).toEqual([]);
    expect(buildFileItems(context({ fileStatuses: changed, activeSession: null }))).toEqual([]);
  });
});
