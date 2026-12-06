import { describe, it, expect, vi } from 'vitest';

// navigationStore.ts reads `windowBridge.context` at module load time (it
// seeds the store's initial identity from it), and the real windowBridge
// reaches through `window.windowAPI` -- a global this suite's Node
// environment doesn't have. Mocking the module (hoisted by Vitest above the
// import below) lets the store module load without a DOM.
vi.mock('../services/windowBridge', () => ({
  windowBridge: {
    context: { workspaceId: null, activeSessionId: null, overlay: null },
    activateWorkspace: vi.fn(),
    openWindow: vi.fn(),
    setView: vi.fn(),
    onWorkspaceChanged: vi.fn(() => () => {}),
    onActivateSession: vi.fn(() => () => {}),
    onShowAutomations: vi.fn(() => () => {}),
  },
}));

// Whether this computer shows Automations: on, unless a test hides it.
const labs = vi.hoisted(() => ({ automations: true }));
vi.mock('../services/labsBridge', () => ({ labsBridge: labs }));

const openPanel = vi.fn();
const closePanel = vi.fn();
vi.mock('./automationsStore', () => ({
  useAutomationsStore: { getState: () => ({ openPanel, closePanel }) },
}));

import {
  mergeNavigationState,
  useNavigationStore,
  subscribeToActivateSession,
  subscribeToShowAutomations,
  subscribeToWindowWorkspace,
  clampSidebarWidth,
  SIDEBAR_WIDTH_DEFAULT,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from './navigationStore';
import type { NavigationState } from './navigationStore';
import { windowBridge } from '../services/windowBridge';

/**
 * A minimal, fully-typed NavigationState to use as `current` in merge tests.
 * mergeNavigationState only ever reads data fields off it, never calls an
 * action, so `vi.fn()` stands in for all of them.
 */
function makeCurrent(overrides: Partial<NavigationState> = {}): NavigationState {
  return {
    isSidebarHidden: false,
    sidebarWidth: SIDEBAR_WIDTH_DEFAULT,
    activeWorkspaceId: 'current-workspace',
    activeSessionId: 'current-session',
    overlay: null,
    toggleSidebar: vi.fn(),
    setSidebarHidden: vi.fn(),
    setSidebarWidth: vi.fn(),
    setActiveWorkspace: vi.fn(),
    setActiveSession: vi.fn(),
    openInbox: vi.fn(),
    openAutomations: vi.fn(),
    ...overrides,
  };
}

describe('mergeNavigationState', () => {
  it('keeps current identity and takes only preferences from a v0-shaped blob', () => {
    const current = makeCurrent();
    // Shaped like a blob written by a pre-Task-10 build: identity keys that
    // no longer belong in localStorage, sitting alongside a preference that
    // does and the explorer flag that no longer does either.
    const persisted = {
      activeWorkspaceId: 'stale-workspace',
      activeSessionId: 'stale-session',
      expandedWorkspaces: { 'stale-workspace': true },
      isSidebarHidden: true,
      isExplorerVisible: true,
    };

    const result = mergeNavigationState(persisted, current);

    // Identity comes from `current` (window-context-seeded), never the blob.
    expect(result.activeWorkspaceId).toBe(current.activeWorkspaceId);
    expect(result.activeSessionId).toBe(current.activeSessionId);
    // expandedWorkspaces and isExplorerVisible no longer exist on
    // NavigationState at all, so a blob carrying them must not resurrect them
    // on the merged result.
    expect(result).not.toHaveProperty('expandedWorkspaces');
    expect(result).not.toHaveProperty('isExplorerVisible');
    // The real preference does come from the blob.
    expect(result.isSidebarHidden).toBe(true);
  });

  it('falls back to current when the preference key is not present', () => {
    const current = makeCurrent({ isSidebarHidden: true });

    const result = mergeNavigationState({}, current);

    expect(result.isSidebarHidden).toBe(current.isSidebarHidden);
  });

  it('ignores the retired explorer flag', () => {
    // The explorer is the side panel's Files tab now, which the side panel's
    // own store opens and remembers.
    const result = mergeNavigationState({ isExplorerVisible: true }, makeCurrent());

    expect(result).not.toHaveProperty('isExplorerVisible');
  });

  it('ignores the retired details flag', () => {
    // A linked session's details are the side panel's Pull request tab now,
    // which the side panel's own store opens and remembers.
    const result = mergeNavigationState({ isWorkItemPanelVisible: true }, makeCurrent());

    expect(result).not.toHaveProperty('isWorkItemPanelVisible');
  });

  it('ignores the retired browser flag', () => {
    // The browser is the side panel's Browser tab now, which the side panel's
    // own store opens and remembers. An upgrade starts with it closed.
    expect(mergeNavigationState({ isBrowserVisible: true }, makeCurrent())).not.toHaveProperty(
      'isBrowserVisible',
    );
  });

  it('ignores a non-boolean preference value', () => {
    const current = makeCurrent({ isSidebarHidden: false });

    const result = mergeNavigationState({ isSidebarHidden: 'true' }, current);

    expect(result.isSidebarHidden).toBe(false);
  });

  it('returns current unchanged for null or undefined persisted state, without throwing', () => {
    const current = makeCurrent();

    expect(() => mergeNavigationState(null, current)).not.toThrow();
    expect(mergeNavigationState(null, current)).toEqual(current);

    expect(() => mergeNavigationState(undefined, current)).not.toThrow();
    expect(mergeNavigationState(undefined, current)).toEqual(current);
  });
});

describe('inbox navigation', () => {
  it('opens the inbox', () => {
    useNavigationStore.setState({ overlay: null });
    useNavigationStore.getState().openInbox();
    expect(useNavigationStore.getState().overlay).toBe('inbox');
  });

  it('openAutomations keeps the session and reports the overlay', () => {
    useNavigationStore.setState({
      activeWorkspaceId: 'workspace-1',
      activeSessionId: 'session-1',
      overlay: null,
    });
    useNavigationStore.getState().openAutomations();
    expect(useNavigationStore.getState()).toMatchObject({
      activeSessionId: 'session-1',
      overlay: 'automations',
    });
    expect(windowBridge.setView).toHaveBeenLastCalledWith('workspace-1', {
      activeSessionId: 'session-1',
      overlay: 'automations',
    });
  });

  it('opening the Inbox closes Automations, and vice versa', () => {
    useNavigationStore.setState({ overlay: 'automations' });
    useNavigationStore.getState().openInbox();
    expect(useNavigationStore.getState().overlay).toBe('inbox');
    useNavigationStore.getState().openAutomations();
    expect(useNavigationStore.getState().overlay).toBe('automations');
  });

  it('closes the inbox when a session is activated', () => {
    useNavigationStore.setState({ overlay: 'inbox' });
    useNavigationStore.getState().setActiveSession('session-1');
    expect(useNavigationStore.getState().overlay).toBe(null);
    expect(useNavigationStore.getState().activeSessionId).toBe('session-1');
  });

  it('closes the inbox when a notification click activates a session', () => {
    useNavigationStore.setState({ overlay: 'inbox', activeSessionId: null });
    subscribeToActivateSession();
    const onActivateSession = vi.mocked(windowBridge.onActivateSession);
    const activateCallback = onActivateSession.mock.calls.at(-1)?.[0];
    activateCallback?.('session-2');
    expect(useNavigationStore.getState().activeSessionId).toBe('session-2');
    expect(useNavigationStore.getState().overlay).toBe(null);
  });

  it('closes the inbox when main hands this window a different workspace', () => {
    useNavigationStore.setState({ overlay: 'inbox' });
    subscribeToWindowWorkspace();
    const onWorkspaceChanged = vi.mocked(windowBridge.onWorkspaceChanged);
    const workspaceChangedCallback = onWorkspaceChanged.mock.calls.at(-1)?.[0];
    workspaceChangedCallback?.('workspace-2');
    expect(useNavigationStore.getState().overlay).toBe(null);
    expect(useNavigationStore.getState().activeWorkspaceId).toBe('workspace-2');
  });
});

describe('sidebar width', () => {
  it('clamps to the drag bounds and rounds to whole pixels', () => {
    expect(clampSidebarWidth(SIDEBAR_WIDTH_MIN - 1)).toBe(SIDEBAR_WIDTH_MIN);
    expect(clampSidebarWidth(SIDEBAR_WIDTH_MAX + 1)).toBe(SIDEBAR_WIDTH_MAX);
    expect(clampSidebarWidth(300)).toBe(300);
    expect(clampSidebarWidth(300.6)).toBe(301);
  });

  it('falls back to the default for a value that is not a finite number', () => {
    expect(clampSidebarWidth(Number.NaN)).toBe(SIDEBAR_WIDTH_DEFAULT);
    expect(clampSidebarWidth(Number.POSITIVE_INFINITY)).toBe(SIDEBAR_WIDTH_DEFAULT);
  });

  it('takes an in-range persisted width', () => {
    const result = mergeNavigationState({ sidebarWidth: 320 }, makeCurrent());
    expect(result.sidebarWidth).toBe(320);
  });

  it('clamps an out-of-range persisted width instead of rejecting it', () => {
    // A hand-edited blob, or one written before the bounds changed, still has
    // to land on a width the layout can show.
    expect(mergeNavigationState({ sidebarWidth: 50 }, makeCurrent()).sidebarWidth).toBe(
      SIDEBAR_WIDTH_MIN,
    );
    expect(mergeNavigationState({ sidebarWidth: 9999 }, makeCurrent()).sidebarWidth).toBe(
      SIDEBAR_WIDTH_MAX,
    );
  });

  it('ignores a persisted width that is not a number', () => {
    const current = makeCurrent({ sidebarWidth: 300 });
    expect(mergeNavigationState({ sidebarWidth: '320' }, current).sidebarWidth).toBe(300);
  });

  it('keeps the current width when the key is absent', () => {
    const current = makeCurrent({ sidebarWidth: 300 });
    expect(mergeNavigationState({}, current).sidebarWidth).toBe(300);
  });

  it('clamps a width set through the action', () => {
    useNavigationStore.getState().setSidebarWidth(SIDEBAR_WIDTH_MAX + 100);
    expect(useNavigationStore.getState().sidebarWidth).toBe(SIDEBAR_WIDTH_MAX);
    useNavigationStore.getState().setSidebarWidth(300);
    expect(useNavigationStore.getState().sidebarWidth).toBe(300);
  });

  it('survives hiding and showing the sidebar', () => {
    useNavigationStore.setState({ isSidebarHidden: false });
    useNavigationStore.getState().setSidebarWidth(300);
    useNavigationStore.getState().toggleSidebar();
    useNavigationStore.getState().toggleSidebar();
    expect(useNavigationStore.getState().isSidebarHidden).toBe(false);
    expect(useNavigationStore.getState().sidebarWidth).toBe(300);
  });
});

describe('remembering where each workspace was left', () => {
  it('lands on the session main remembers for the workspace, not the blank composer', async () => {
    vi.mocked(windowBridge.activateWorkspace).mockResolvedValue({
      verdict: 'took',
      view: { activeSessionId: 'session-9', overlay: null },
    });

    await useNavigationStore.getState().setActiveWorkspace('workspace-2');

    expect(useNavigationStore.getState().activeWorkspaceId).toBe('workspace-2');
    expect(useNavigationStore.getState().activeSessionId).toBe('session-9');
    expect(useNavigationStore.getState().overlay).toBe(null);
  });

  it('restores the Inbox, and the session still running behind it', async () => {
    vi.mocked(windowBridge.activateWorkspace).mockResolvedValue({
      verdict: 'took',
      view: { activeSessionId: 'session-9', overlay: 'inbox' },
    });

    await useNavigationStore.getState().setActiveWorkspace('workspace-2');

    expect(useNavigationStore.getState().overlay).toBe('inbox');
    expect(useNavigationStore.getState().activeSessionId).toBe('session-9');
  });

  it('lands on the composer when that is what the workspace was left on', async () => {
    useNavigationStore.setState({ activeSessionId: 'session-1', overlay: 'inbox' });
    vi.mocked(windowBridge.activateWorkspace).mockResolvedValue({
      verdict: 'took',
      view: { activeSessionId: null, overlay: null },
    });

    await useNavigationStore.getState().setActiveWorkspace('workspace-2');

    expect(useNavigationStore.getState().activeSessionId).toBe(null);
    expect(useNavigationStore.getState().overlay).toBe(null);
  });

  it('does not echo the view back to main, which is where it just came from', async () => {
    vi.mocked(windowBridge.activateWorkspace).mockResolvedValue({
      verdict: 'took',
      view: { activeSessionId: 'session-9', overlay: null },
    });
    vi.mocked(windowBridge.setView).mockClear();

    await useNavigationStore.getState().setActiveWorkspace('workspace-2');

    expect(windowBridge.setView).not.toHaveBeenCalled();
  });

  it('keeps a session picked in the workspace on screen while main answered for that workspace', async () => {
    // A press on the rail's own workspace asks main again; the person picks a
    // row before the answer comes. That pick is reported after the ask, so the
    // answer carries the view from before it, which must not take its place.
    useNavigationStore.setState({
      activeWorkspaceId: 'workspace-1',
      activeSessionId: 'session-1',
      overlay: null,
    });
    let answer!: (value: Awaited<ReturnType<typeof windowBridge.activateWorkspace>>) => void;
    vi.mocked(windowBridge.activateWorkspace).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    const activating = useNavigationStore.getState().setActiveWorkspace('workspace-1');
    useNavigationStore.getState().setActiveSession('session-2');
    answer({ verdict: 'took', view: { activeSessionId: 'session-1', overlay: null } });
    await activating;

    expect(useNavigationStore.getState().activeWorkspaceId).toBe('workspace-1');
    expect(useNavigationStore.getState().activeSessionId).toBe('session-2');
  });

  it('keeps the Inbox opened in the workspace on screen while main answered for that workspace', async () => {
    useNavigationStore.setState({
      activeWorkspaceId: 'workspace-1',
      activeSessionId: 'session-1',
      overlay: null,
    });
    let answer!: (value: Awaited<ReturnType<typeof windowBridge.activateWorkspace>>) => void;
    vi.mocked(windowBridge.activateWorkspace).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    const activating = useNavigationStore.getState().setActiveWorkspace('workspace-1');
    useNavigationStore.getState().openInbox();
    answer({ verdict: 'took', view: { activeSessionId: 'session-1', overlay: null } });
    await activating;

    expect(useNavigationStore.getState().overlay).toBe('inbox');
  });

  it('moves to another workspace on its remembered view, whatever was picked in the old one meanwhile', async () => {
    useNavigationStore.setState({
      activeWorkspaceId: 'workspace-1',
      activeSessionId: 'session-1',
      overlay: null,
    });
    let answer!: (value: Awaited<ReturnType<typeof windowBridge.activateWorkspace>>) => void;
    vi.mocked(windowBridge.activateWorkspace).mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );

    const activating = useNavigationStore.getState().setActiveWorkspace('workspace-2');
    useNavigationStore.getState().setActiveSession('session-2');
    answer({ verdict: 'took', view: { activeSessionId: 'session-9', overlay: null } });
    await activating;

    expect(useNavigationStore.getState().activeWorkspaceId).toBe('workspace-2');
    expect(useNavigationStore.getState().activeSessionId).toBe('session-9');
  });

  it('changes nothing when another window already holds the workspace', async () => {
    useNavigationStore.setState({
      activeWorkspaceId: 'workspace-1',
      activeSessionId: 'session-1',
      overlay: null,
    });
    vi.mocked(windowBridge.activateWorkspace).mockResolvedValue({
      verdict: 'focused-elsewhere',
    });

    await useNavigationStore.getState().setActiveWorkspace('workspace-2');

    expect(useNavigationStore.getState().activeWorkspaceId).toBe('workspace-1');
    expect(useNavigationStore.getState().activeSessionId).toBe('session-1');
  });

  it('reports a selected session so it can be returned to', () => {
    vi.mocked(windowBridge.setView).mockClear();

    useNavigationStore.setState({ activeWorkspaceId: 'workspace-1' });

    useNavigationStore.getState().setActiveSession('session-3');

    expect(windowBridge.setView).toHaveBeenCalledWith('workspace-1', {
      activeSessionId: 'session-3',
      overlay: null,
    });
  });

  it('reports backing out to the composer, rather than treating it as nothing', () => {
    // Deliberately opening the composer is a state worth returning to; if this
    // write were skipped, leaving and coming back would resurrect the session.
    vi.mocked(windowBridge.setView).mockClear();

    useNavigationStore.setState({ activeWorkspaceId: 'workspace-1' });

    useNavigationStore.getState().setActiveSession(null);

    expect(windowBridge.setView).toHaveBeenCalledWith('workspace-1', {
      activeSessionId: null,
      overlay: null,
    });
  });

  it('reports the session underneath the Inbox, not just that the Inbox is open', () => {
    useNavigationStore.setState({
      activeWorkspaceId: 'workspace-1',
      activeSessionId: 'session-4',
      overlay: null,
    });
    vi.mocked(windowBridge.setView).mockClear();

    useNavigationStore.getState().openInbox();

    expect(windowBridge.setView).toHaveBeenCalledWith('workspace-1', {
      activeSessionId: 'session-4',
      overlay: 'inbox',
    });
  });

  it('a notification opens Automations with its run in the panel, keeping the session', () => {
    useNavigationStore.setState({ overlay: 'inbox', activeSessionId: 'session-3' });
    subscribeToShowAutomations();
    const callback = vi.mocked(windowBridge.onShowAutomations).mock.calls.at(-1)?.[0];
    callback?.({ workspaceId: 'workspace-1', runId: 'run-9' });
    expect(useNavigationStore.getState().overlay).toBe('automations');
    expect(useNavigationStore.getState().activeSessionId).toBe('session-3');
    expect(openPanel).toHaveBeenCalledWith({ kind: 'run', runId: 'run-9' });
  });

  it('opens nothing of Automations on a computer that hides it (labs)', () => {
    labs.automations = false;
    try {
      useNavigationStore.setState({
        activeWorkspaceId: 'workspace-1',
        activeSessionId: 'session-3',
        overlay: null,
      });
      vi.mocked(windowBridge.setView).mockClear();
      openPanel.mockClear();

      useNavigationStore.getState().openAutomations();
      subscribeToShowAutomations();
      vi.mocked(windowBridge.onShowAutomations).mock.calls.at(-1)?.[0]?.({
        workspaceId: 'workspace-1',
        runId: 'run-9',
      });

      expect(useNavigationStore.getState().overlay).toBeNull();
      expect(windowBridge.setView).not.toHaveBeenCalled();
      expect(openPanel).not.toHaveBeenCalled();
    } finally {
      labs.automations = true;
    }
  });

  it('switching workspace closes the Automations side panel', async () => {
    useNavigationStore.setState({ activeWorkspaceId: 'workspace-1', overlay: 'automations' });
    vi.mocked(windowBridge.activateWorkspace).mockResolvedValue({
      verdict: 'took',
      view: { activeSessionId: null, overlay: 'automations' },
    });
    closePanel.mockClear();

    await useNavigationStore.getState().setActiveWorkspace('workspace-2');

    expect(closePanel).toHaveBeenCalledTimes(1);
  });

  it('keeps the side panel when the workspace stays, or another window takes it', async () => {
    useNavigationStore.setState({ activeWorkspaceId: 'workspace-1', overlay: 'automations' });
    closePanel.mockClear();
    vi.mocked(windowBridge.activateWorkspace).mockResolvedValue({
      verdict: 'took',
      view: { activeSessionId: null, overlay: 'automations' },
    });
    await useNavigationStore.getState().setActiveWorkspace('workspace-1');
    vi.mocked(windowBridge.activateWorkspace).mockResolvedValue({ verdict: 'focused-elsewhere' });
    await useNavigationStore.getState().setActiveWorkspace('workspace-2');

    expect(closePanel).not.toHaveBeenCalled();
  });

  it('main handing this window another workspace closes the side panel', () => {
    useNavigationStore.setState({ activeWorkspaceId: 'workspace-1', overlay: 'automations' });
    closePanel.mockClear();
    subscribeToWindowWorkspace();
    vi.mocked(windowBridge.onWorkspaceChanged).mock.calls.at(-1)?.[0]?.('workspace-2');
    expect(closePanel).toHaveBeenCalledTimes(1);
  });

  it('a notification opening its run leaves the panel open', () => {
    useNavigationStore.setState({ activeWorkspaceId: 'workspace-1', overlay: null });
    closePanel.mockClear();
    subscribeToShowAutomations();
    vi.mocked(windowBridge.onShowAutomations).mock.calls.at(-1)?.[0]?.({
      workspaceId: 'workspace-1',
      runId: 'run-9',
    });
    expect(closePanel).not.toHaveBeenCalled();
  });

  it('a push naming an automation opens its panel', () => {
    openPanel.mockClear();
    useNavigationStore.setState({ overlay: null, activeSessionId: 'session-3' });
    subscribeToShowAutomations();
    vi.mocked(windowBridge.onShowAutomations).mock.calls.at(-1)?.[0]?.({
      workspaceId: 'workspace-1',
      automation: 're-review-on-new-commits',
    });
    expect(useNavigationStore.getState().overlay).toBe('automations');
    expect(useNavigationStore.getState().activeSessionId).toBe('session-3');
    expect(openPanel).toHaveBeenCalledWith({
      kind: 'automation',
      name: 're-review-on-new-commits',
    });
  });

  it('a notification without a run opens Automations and leaves the panel alone', () => {
    openPanel.mockClear();
    useNavigationStore.setState({ overlay: null });
    subscribeToShowAutomations();
    vi.mocked(windowBridge.onShowAutomations).mock.calls.at(-1)?.[0]?.({
      workspaceId: 'workspace-1',
    });
    expect(useNavigationStore.getState().overlay).toBe('automations');
    expect(openPanel).not.toHaveBeenCalled();
  });
});
