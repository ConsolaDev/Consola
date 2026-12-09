import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Node runs these with web storage off (vitest.config.ts), so the store would
// persist nowhere. A Map stands in, as in automationsStore.test.ts, so what
// the store writes can be read back, with the window's `storage` listeners,
// so a test can stand in for another window.
const { storage, storageListeners, failing } = vi.hoisted(() => {
  const data = new Map<string, string>();
  const listeners: Array<(event: { key: string | null }) => void> = [];
  const state = { failing: false };
  const answer = <T>(access: () => T): T => {
    if (state.failing) throw new Error('The storage is full.');
    return access();
  };
  (globalThis as { localStorage?: unknown }).localStorage = {
    get length() {
      return answer(() => data.size);
    },
    key: (index: number) => answer(() => [...data.keys()][index] ?? null),
    getItem: (key: string) => answer(() => data.get(key) ?? null),
    setItem: (key: string, value: string) => answer(() => void data.set(key, value)),
    removeItem: (key: string) => answer(() => void data.delete(key)),
  };
  (globalThis as { window?: unknown }).window = {
    addEventListener: (type: string, listener: (event: { key: string | null }) => void) => {
      if (type === 'storage') listeners.push(listener);
    },
  };
  return { storage: data, storageListeners: listeners, failing: state };
});

import { defaultLayout, groupsOf, isInFront, NEW_TAB } from '../sidePanel/layout';
import type { SidePanelLayout } from '../sidePanel/layout';
import { repairLayout } from '../sidePanel/repairLayout';
import { layoutKey, SIDE_PANEL_STORAGE_KEY } from '../sidePanel/sidePanelStorage';
import { DAY_MS, rankShortcutKinds, sanitizeUsage } from '../sidePanel/usage';
import { TAB_KIND_IDS } from '../sidePanel/tabKinds';
import type { TabKindId } from '../sidePanel/tabKinds';
import {
  FOCUS_REQUEST_TTL_MS,
  layoutOf,
  partializeSidePanel,
  preferencesFrom,
  useSidePanelStore,
  writeLayoutsOnlyFor,
} from './sidePanelStore';

/** Two sessions of the window: what is done to A must not be seen in B. */
const A = 'session-a';
const B = 'session-b';
/** A session of a workspace another window shows. */
const C = 'session-c';
/**
 * The sessions of the workspace this window shows, the only ones whose
 * layouts it writes: A and B unless a test moves one away.
 */
const shown = new Set<string>();

const NOW = Date.UTC(2026, 10, 20, 12);

const state = () => useSidePanelStore.getState();
const usesOf = (kind: TabKindId) => state().uses[kind]?.length ?? 0;
const totalUses = () => Object.values(state().uses).reduce((sum, times) => sum + times.length, 0);
const layout = (sessionId = A) => layoutOf(state(), sessionId);
const firstGroupId = () => groupsOf(layout())[0].id;
/** What the store last wrote for the window's own preferences. */
const written = () => JSON.parse(storage.get(SIDE_PANEL_STORAGE_KEY) ?? 'null');
/** What it last wrote of a session's layout. */
const writtenLayout = (sessionId: string) =>
  JSON.parse(storage.get(layoutKey(sessionId)) ?? 'null');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  failing.failing = false;
  shown.clear();
  shown.add(A);
  shown.add(B);
  writeLayoutsOnlyFor((sessionId) => shown.has(sessionId));
  useSidePanelStore.setState(useSidePanelStore.getInitialState(), true);
  storage.clear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe('preferencesFrom', () => {
  it('starts remembering, with the info panel shown and no uses, when nothing is stored', () => {
    expect(preferencesFrom(undefined, NOW)).toEqual({
      rememberLayout: true,
      infoVisible: true,
      uses: {},
      shortcutKinds: rankShortcutKinds({}, TAB_KIND_IDS, NOW),
    });
  });

  it('gives the defaults for junk, and never throws', () => {
    for (const junk of [null, 'side panel', 42, [], { rememberLayout: 'yes', uses: 'many' }]) {
      const read = preferencesFrom(junk, NOW);
      expect(read.rememberLayout).toBe(true);
      expect(read.infoVisible).toBe(true);
      expect(read.uses).toEqual({});
    }
  });

  it('sanitizes the uses', () => {
    const uses = {
      changes: [NOW - 2 * DAY_MS, 'yesterday', NOW + 1000, NOW - 40 * DAY_MS, NOW - DAY_MS],
      artifacts: [NOW],
    };
    const read = preferencesFrom({ uses, rememberLayout: true }, NOW);
    expect(read.uses).toEqual(sanitizeUsage(uses, TAB_KIND_IDS, NOW));
    expect(read.uses).toEqual({ changes: [NOW - 2 * DAY_MS, NOW - DAY_MS] });
  });

  it('ranks the shortcut kinds from the sanitized uses', () => {
    const uses = { changes: [NOW - DAY_MS, NOW], artifacts: [NOW, NOW] };
    expect(preferencesFrom({ uses, rememberLayout: true }, NOW).shortcutKinds).toEqual(
      rankShortcutKinds(sanitizeUsage(uses, TAB_KIND_IDS, NOW), TAB_KIND_IDS, NOW),
    );
  });

  it('offers Changes, Files and Terminal on a fresh store', () => {
    const fresh = ['changes', 'files', 'terminal'];
    expect(useSidePanelStore.getInitialState().shortcutKinds).toEqual(fresh);
    expect(preferencesFrom(undefined, NOW).shortcutKinds).toEqual(fresh);
  });

  it('a hidden info panel is remembered only while the layouts are', () => {
    const infoVisible = (saved: unknown) => preferencesFrom(saved, NOW).infoVisible;
    expect(infoVisible({ uses: {}, rememberLayout: true, infoVisible: false })).toBe(false);
    expect(infoVisible({ uses: {}, rememberLayout: false, infoVisible: false })).toBe(true);
    // Anything but a boolean is no answer.
    expect(infoVisible({ uses: {}, rememberLayout: true, infoVisible: 'no' })).toBe(true);
  });
});

describe('partializeSidePanel', () => {
  it('keeps the uses and the setting always, the info panel only while remembering, and no layout', () => {
    state().openKind(A, 'changes');
    state().setInfoVisible(false);
    expect(partializeSidePanel(state())).toEqual({
      infoVisible: false,
      uses: state().uses,
      rememberLayout: true,
    });

    state().setRememberLayout(false);
    expect(partializeSidePanel(state())).toEqual({ uses: state().uses, rememberLayout: false });
  });
});

describe('layoutOf', () => {
  it('is one and the same default for every session nothing was arranged in', () => {
    const untouched = layout(A);
    expect(untouched).toEqual(defaultLayout());
    expect(layout(B)).toBe(untouched);
    expect(layoutOf(state(), null)).toBe(untouched);

    // Still the same one once another session has a layout of its own.
    state().openKind(A, 'changes');
    expect(layout(B)).toBe(untouched);
    expect(layout(A)).not.toBe(untouched);
  });

  it('gives a default no change can reach', () => {
    const untouched = layout(A);
    expect(Object.isFrozen(untouched)).toBe(true);
    expect(Object.isFrozen(untouched.root)).toBe(true);
    expect(Object.isFrozen(groupsOf(untouched)[0].tabs)).toBe(true);
    expect(Object.isFrozen(untouched.lastGroupOf)).toBe(true);
  });
});

describe('each session has its own layout', () => {
  /** Changes over Files, with Files in front of its own group. */
  function arrange(sessionId: string) {
    state().openKind(sessionId, 'changes');
    state().openKind(sessionId, 'files');
    const [group] = groupsOf(layout(sessionId));
    state().splitWithTab(sessionId, group.id, 'files', 'bottom');
  }

  it('leaves every other session as it was, whatever is done in one', () => {
    arrange(B);
    const before = layout(B);

    state().openKind(A, 'browser');
    state().pressShortcut(A, 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().choosePlaceholder(A, firstGroupId(), 'files');
    state().bringToFront(A, firstGroupId(), 'browser');
    state().splitWithTab(A, firstGroupId(), 'files', 'right');
    state().moveTab(A, 'browser', groupsOf(layout(A))[1].id, 0);
    state().toggleMaximize(A, firstGroupId());
    state().closeTab(A, firstGroupId(), 'changes');
    state().reveal(A, 'pull-request', 'merge');
    state().closeGroup(A, firstGroupId());
    state().toggleVisible(A);
    state().setVisible(A, false);

    expect(layout(B)).toBe(before);
  });

  it('closes and hides one session’s panel, and leaves another’s open', () => {
    arrange(A);
    arrange(B);
    const before = layout(B);
    for (const group of groupsOf(layout(A))) state().closeGroup(A, group.id);
    expect(layout(A).visible).toBe(false);
    expect(layout(B)).toBe(before);
    expect(layout(B).visible).toBe(true);
  });

  it('starts a new session hidden, with one empty group, whatever the others show', () => {
    arrange(A);
    expect(layout('session-new')).toEqual(defaultLayout());
    expect(state().layouts).not.toHaveProperty('session-new');
  });

  it('writes nothing for an action that does not apply', () => {
    const before = state();
    state().setVisible(A, false);
    state().closeTab(A, 'g1', 'changes');
    state().closeGroup(A, 'g9');
    state().toggleMaximize(A, 'g1');
    state().moveTab(A, 'files', 'g1', 0);
    expect(state()).toBe(before);
    expect(storage.size).toBe(0);
  });
});

describe('the info panel', () => {
  it('shows and hides', () => {
    expect(state().infoVisible).toBe(true);
    state().setInfoVisible(false);
    expect(state().infoVisible).toBe(false);
    state().setInfoVisible(true);
    expect(state().infoVisible).toBe(true);
  });

  it('setInfoVisible counts nothing and asks for no focus', () => {
    state().openKind(A, 'changes');
    state().takeFocusRequest(A, 'changes');
    const uses = state().uses;
    const arranged = layout();

    state().setInfoVisible(false);
    state().setInfoVisible(true);
    state().setInfoVisible(false);
    expect(state().uses).toBe(uses);
    expect(layout()).toBe(arranged);
    expect(state().focusRequest).toBeNull();
  });
});

describe('counts what the person opens, and nothing else', () => {
  it('counts openKind, and asks for focus', () => {
    state().openKind(A, 'changes');
    expect(usesOf('changes')).toBe(1);
    expect(state().focusRequest?.tab).toBe('changes');
  });

  it('counts a shortcut that opens, not one that hides', () => {
    state().pressShortcut(A, 'changes');
    expect(usesOf('changes')).toBe(1);
    expect(state().focusRequest?.tab).toBe('changes');
    expect(layout().visible).toBe(true);

    state().pressShortcut(A, 'changes');
    expect(layout().visible).toBe(false);
    expect(usesOf('changes')).toBe(1);
  });

  it('counts choosing a kind in the placeholder', () => {
    state().addPlaceholder(A, firstGroupId());
    expect(totalUses()).toBe(0);
    expect(state().focusRequest?.tab).toBe(NEW_TAB);

    state().choosePlaceholder(A, firstGroupId(), 'changes');
    expect(usesOf('changes')).toBe(1);
    expect(state().focusRequest?.tab).toBe('changes');
  });

  it('counts bringing a kind to the front, but not the tab already there or the placeholder', () => {
    state().openKind(A, 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().bringToFront(A, firstGroupId(), NEW_TAB);
    expect(usesOf('changes')).toBe(1);

    state().bringToFront(A, firstGroupId(), 'changes');
    expect(usesOf('changes')).toBe(2);

    state().bringToFront(A, firstGroupId(), 'changes');
    expect(usesOf('changes')).toBe(2);
  });

  it('counts nothing, and asks for no focus, for openKind on a kind already in front on screen', () => {
    state().openKind(A, 'changes');
    state().takeFocusRequest(A, 'changes');

    state().openKind(A, 'changes');
    expect(usesOf('changes')).toBe(1);
    // Nothing mounts, so a request here would wait for a later mount to take it.
    expect(state().focusRequest).toBeNull();
  });

  it('counts openKind on a kind behind another tab, once, and asks for focus', () => {
    state().openKind(A, 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().takeFocusRequest(A, 'changes');

    state().openKind(A, 'changes');
    expect(usesOf('changes')).toBe(2);
    expect(state().focusRequest?.tab).toBe('changes');
  });

  it('counts openKind on a kind in a hidden panel, once, and asks for focus', () => {
    state().openKind(A, 'changes');
    state().setVisible(A, false);
    state().takeFocusRequest(A, 'changes');

    state().openKind(A, 'changes');
    expect(layout().visible).toBe(true);
    expect(usesOf('changes')).toBe(2);
    expect(state().focusRequest?.tab).toBe('changes');
  });

  it('counts openKind on a kind in a group Maximize hides, once, and asks for focus', () => {
    state().openKind(A, 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().splitWithTab(A, firstGroupId(), 'changes', 'right');
    state().toggleMaximize(A, firstGroupId());
    state().takeFocusRequest(A, 'changes');

    state().openKind(A, 'changes');
    expect(layout().maximized).toBeNull();
    expect(usesOf('changes')).toBe(2);
    expect(state().focusRequest?.tab).toBe('changes');
  });

  it('counts nothing for bringToFront while the panel is hidden, though the tab is fronted', () => {
    state().openKind(A, 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().setVisible(A, false);
    state().takeFocusRequest(A, NEW_TAB);

    state().bringToFront(A, firstGroupId(), 'changes');
    expect(groupsOf(layout())[0].active).toBe('changes');
    expect(usesOf('changes')).toBe(1);
    expect(state().focusRequest).toBeNull();
  });

  it('counts nothing for choosing, in a placeholder, a kind in front in the other group', () => {
    state().openKind(A, 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().splitWithTab(A, firstGroupId(), 'changes', 'right');
    const [placeholderGroup, changesGroup] = groupsOf(layout());
    expect(placeholderGroup.active).toBe(NEW_TAB);
    expect(changesGroup.active).toBe('changes');
    state().takeFocusRequest(A, NEW_TAB);

    state().choosePlaceholder(A, placeholderGroup.id, 'changes');
    expect(groupsOf(layout())).toHaveLength(1);
    expect(usesOf('changes')).toBe(1);
    expect(state().focusRequest).toBeNull();
  });

  it('counts none of closing, moving, splitting, maximizing or showing', () => {
    state().openKind(A, 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().bringToFront(A, firstGroupId(), 'changes');
    const counted = totalUses();
    state().takeFocusRequest(A, 'changes');

    state().splitWithTab(A, firstGroupId(), 'changes', 'right');
    const [placeholderGroup, changesGroup] = groupsOf(layout());
    expect(changesGroup.tabs).toEqual(['changes']);
    state().toggleMaximize(A, changesGroup.id);
    expect(layout().maximized).toBe(changesGroup.id);
    state().toggleMaximize(A, changesGroup.id);
    state().moveTab(A, 'changes', placeholderGroup.id, 0);
    expect(groupsOf(layout())).toHaveLength(1);
    state().setVisible(A, false);
    state().setVisible(A, true);
    state().toggleVisible(A);
    state().closeTab(A, firstGroupId(), 'changes');
    state().closeGroup(A, firstGroupId());

    expect(totalUses()).toBe(counted);
    expect(state().focusRequest).toBeNull();
  });
});

describe('reveal', () => {
  it('reveal opens the kind and leaves one request per click', () => {
    const openKind = vi.spyOn(state(), 'openKind');
    try {
      state().reveal(A, 'pull-request', 'merge');
      const first = state().revealRequest;
      expect(first).toMatchObject({ kind: 'pull-request', sessionId: A, target: 'merge' });
      expect(openKind).toHaveBeenCalledTimes(1);
      expect(openKind).toHaveBeenLastCalledWith(A, 'pull-request');
      expect(isInFront(layout(), 'pull-request')).toBe(true);

      // The same place twice is two requests: each click is acted on once.
      state().reveal(A, 'pull-request', 'merge');
      expect(state().revealRequest).toEqual({ ...first, seq: (first?.seq ?? 0) + 1 });
      state().reveal(B, 'pull-request', 'files');
      expect(state().revealRequest).toEqual({
        kind: 'pull-request',
        sessionId: B,
        target: 'files',
        seq: (first?.seq ?? 0) + 2,
      });
      expect(openKind).toHaveBeenCalledTimes(3);
    } finally {
      openKind.mockRestore();
    }
  });

  it('without a target it only opens the kind, and sets no request', () => {
    state().reveal(A, 'pull-request');
    expect(isInFront(layout(), 'pull-request')).toBe(true);
    expect(state().revealRequest).toBeNull();

    state().reveal(A, 'pull-request', 'files');
    const request = state().revealRequest;
    state().reveal(A, 'pull-request');
    expect(state().revealRequest).toBe(request);
  });

  it('counts a use and asks for focus exactly as openKind would', () => {
    state().reveal(A, 'pull-request', 'merge');
    expect(usesOf('pull-request')).toBe(1);
    expect(state().focusRequest?.tab).toBe('pull-request');
    state().takeFocusRequest(A, 'pull-request');

    // Already in front on screen: nothing mounts, so nothing counts or asks.
    state().reveal(A, 'pull-request', 'files');
    expect(usesOf('pull-request')).toBe(1);
    expect(state().focusRequest).toBeNull();

    // Behind another tab: brought forward, counted once more.
    state().openKind(A, 'changes');
    state().takeFocusRequest(A, 'changes');
    state().reveal(A, 'pull-request', 'merge');
    expect(usesOf('pull-request')).toBe(2);
    expect(state().focusRequest?.tab).toBe('pull-request');
  });

  it('is never written', () => {
    state().reveal(A, 'pull-request', 'merge');
    expect(partializeSidePanel(state())).not.toHaveProperty('revealRequest');
    expect([...storage.values()].join()).not.toContain('merge');
  });
});

describe('showKind, for something other than the person', () => {
  it('shows the panel with the kind in front, counting nothing and asking for no focus', () => {
    state().showKind(A, 'browser');
    expect(layout().visible).toBe(true);
    expect(isInFront(layout(), 'browser')).toBe(true);
    expect(totalUses()).toBe(0);
    expect(state().focusRequest).toBeNull();
    // Remembered like any arrangement.
    expect(writtenLayout(A)).toEqual(layout(A));
  });

  it('brings the kind forward from behind another tab, and leaves the person’s request alone', () => {
    state().openKind(A, 'changes');
    const request = state().focusRequest;
    expect(request?.tab).toBe('changes');
    state().showKind(A, 'browser');
    expect(isInFront(layout(), 'browser')).toBe(true);
    expect(groupsOf(layout())[0].tabs).toEqual(['changes', 'browser']);
    expect(state().focusRequest).toBe(request);
    expect(usesOf('browser')).toBe(0);
  });

  it('changes that session’s panel alone, and nothing when the kind is in front already', () => {
    state().openKind(B, 'files');
    const other = layout(B);
    state().showKind(A, 'browser');
    expect(layout(B)).toBe(other);

    const before = layout();
    state().showKind(A, 'browser');
    expect(layout()).toBe(before);
  });
});

describe('the shortcut set does not change while the app runs', () => {
  it('keeps the same set through any number of uses', () => {
    const before = state().shortcutKinds;
    for (let i = 0; i < 20; i += 1) {
      state().openKind(A, 'changes');
      state().closeTab(A, firstGroupId(), 'changes');
    }
    expect(usesOf('changes')).toBe(20);
    expect(state().shortcutKinds).toBe(before);
  });
});

describe('the "+" list asks for focus only when the person opens it', () => {
  it('asks when "+" opens the placeholder, and counts no use', () => {
    state().openKind(A, 'changes');
    state().takeFocusRequest(A, 'changes');
    const counted = totalUses();

    state().addPlaceholder(A, firstGroupId());
    expect(state().focusRequest).toEqual({ sessionId: A, tab: NEW_TAB, at: NOW });
    expect(totalUses()).toBe(counted);
  });

  it('asks when "+" fronts a placeholder behind another tab', () => {
    state().addPlaceholder(A, firstGroupId());
    state().choosePlaceholder(A, firstGroupId(), 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().bringToFront(A, firstGroupId(), 'changes');
    state().takeFocusRequest(A, 'changes');

    state().addPlaceholder(A, firstGroupId());
    expect(state().focusRequest?.tab).toBe(NEW_TAB);
  });

  it('does not ask when "+" finds the list already in front, which mounts nothing', () => {
    state().addPlaceholder(A, firstGroupId());
    state().takeFocusRequest(A, NEW_TAB);

    state().addPlaceholder(A, firstGroupId());
    expect(state().focusRequest).toBeNull();
  });

  it('asks when showing an empty panel adds the placeholder', () => {
    state().setVisible(A, true);
    expect(groupsOf(layout())[0].active).toBe(NEW_TAB);
    expect(state().focusRequest).toEqual({ sessionId: A, tab: NEW_TAB, at: NOW });
    expect(totalUses()).toBe(0);
  });

  it('asks when toggling shows an empty panel, as the header button and its chord do', () => {
    state().toggleVisible(A);
    expect(layout().visible).toBe(true);
    expect(state().focusRequest?.tab).toBe(NEW_TAB);
  });

  it('asks when showing a hidden panel whose front tab is the placeholder', () => {
    state().openKind(A, 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().setVisible(A, false);
    state().takeFocusRequest(A, NEW_TAB);
    const counted = totalUses();

    state().toggleVisible(A);
    expect(isInFront(layout(), NEW_TAB)).toBe(true);
    expect(state().focusRequest).toEqual({ sessionId: A, tab: NEW_TAB, at: NOW });
    expect(totalUses()).toBe(counted);
  });

  it('asks nothing, and counts nothing, when showing a hidden panel whose front tab is a kind', () => {
    state().openKind(A, 'changes');
    state().setVisible(A, false);
    state().takeFocusRequest(A, 'changes');

    state().setVisible(A, true);
    expect(isInFront(layout(), 'changes')).toBe(true);
    expect(usesOf('changes')).toBe(1);
    expect(state().focusRequest).toBeNull();
  });

  it('asks when its tab is clicked while behind another tab', () => {
    state().addPlaceholder(A, firstGroupId());
    state().choosePlaceholder(A, firstGroupId(), 'changes');
    state().addPlaceholder(A, firstGroupId());
    state().bringToFront(A, firstGroupId(), 'changes');
    state().takeFocusRequest(A, 'changes');
    const counted = totalUses();

    state().bringToFront(A, firstGroupId(), NEW_TAB);
    expect(state().focusRequest).toEqual({ sessionId: A, tab: NEW_TAB, at: NOW });
    expect(totalUses()).toBe(counted);
  });

  it('does not ask when its tab is clicked while already in front on screen', () => {
    state().addPlaceholder(A, firstGroupId());
    state().takeFocusRequest(A, NEW_TAB);

    state().bringToFront(A, firstGroupId(), NEW_TAB);
    expect(state().focusRequest).toBeNull();
  });

  it('does not ask when hiding', () => {
    state().setVisible(A, true);
    state().takeFocusRequest(A, NEW_TAB);
    state().toggleVisible(A);
    expect(layout().visible).toBe(false);
    expect(state().focusRequest).toBeNull();
  });

  it('does not ask for a layout another window wrote with the placeholder in front', () => {
    writeFromAnotherWindow(A, {
      ...defaultLayout(),
      visible: true,
      root: { type: 'group', id: 'g1', tabs: ['changes', NEW_TAB], active: NEW_TAB },
    });
    expect(isInFront(layout(), NEW_TAB)).toBe(true);
    expect(state().focusRequest).toBeNull();
    expect(state().takeFocusRequest(A, NEW_TAB)).toBe(false);
  });
});

describe('takeFocusRequest', () => {
  it('is true once for the requested kind, then false', () => {
    state().openKind(A, 'changes');
    expect(state().takeFocusRequest(A, 'changes')).toBe(true);
    expect(state().takeFocusRequest(A, 'changes')).toBe(false);
    expect(state().focusRequest).toBeNull();
  });

  it('is false for another kind, which leaves the request in place', () => {
    useSidePanelStore.setState({ focusRequest: { sessionId: A, tab: 'changes', at: NOW } });
    const other = 'browser' as TabKindId; // stands in for a second kind, whatever the registry holds
    expect(state().takeFocusRequest(A, other)).toBe(false);
    expect(state().focusRequest).toEqual({ sessionId: A, tab: 'changes', at: NOW });
    expect(state().takeFocusRequest(A, 'changes')).toBe(true);
  });

  it('is false for another session, which leaves the request in place', () => {
    state().openKind(A, 'terminal');
    // B's shell, in front there, mounts as the person switches to it.
    expect(state().takeFocusRequest(B, 'terminal:1')).toBe(false);
    expect(state().focusRequest).toEqual({ sessionId: A, tab: 'terminal:1', at: NOW });
    expect(state().takeFocusRequest(A, 'terminal:1')).toBe(true);
  });

  it('never lets one session’s "+" list take the keyboard for another’s', () => {
    state().setVisible(A, true);
    expect(state().takeFocusRequest(B, NEW_TAB)).toBe(false);
    expect(state().takeFocusRequest(A, NEW_TAB)).toBe(true);
  });

  it('is true once for the placeholder, then false', () => {
    state().addPlaceholder(A, firstGroupId());
    expect(state().takeFocusRequest(A, NEW_TAB)).toBe(true);
    expect(state().takeFocusRequest(A, NEW_TAB)).toBe(false);
    expect(state().focusRequest).toBeNull();
  });

  it('never lets a kind’s request and the placeholder’s answer for each other', () => {
    state().openKind(A, 'changes');
    expect(state().takeFocusRequest(A, NEW_TAB)).toBe(false);
    expect(state().focusRequest?.tab).toBe('changes');

    state().addPlaceholder(A, firstGroupId());
    expect(state().takeFocusRequest(A, 'changes')).toBe(false);
    expect(state().focusRequest?.tab).toBe(NEW_TAB);
    expect(state().takeFocusRequest(A, NEW_TAB)).toBe(true);
  });

  it('is true just inside the time to live', () => {
    state().openKind(A, 'changes');
    vi.setSystemTime(NOW + FOCUS_REQUEST_TTL_MS - 1);
    expect(state().takeFocusRequest(A, 'changes')).toBe(true);
  });

  it('is false once the time to live has passed', () => {
    state().openKind(A, 'changes');
    vi.setSystemTime(NOW + FOCUS_REQUEST_TTL_MS);
    expect(state().takeFocusRequest(A, 'changes')).toBe(false);
    expect(state().focusRequest).toBeNull();
  });

  it('is false when nothing was asked for, as after a restored layout', () => {
    expect(state().focusRequest).toBeNull();
    expect(state().takeFocusRequest(A, 'changes')).toBe(false);
  });
});

/** What a session's panel showing `tabs` in one group is stored as. */
const showing = (...tabs: string[]): SidePanelLayout => ({
  ...defaultLayout(),
  visible: true,
  root: { type: 'group', id: 'g1', tabs, active: tabs[0] },
});

/** A key another window just wrote or removed, as the browser tells this one. */
function hearOf(key: string | null) {
  storageListeners.at(-1)!({ key });
}
function writeFromAnotherWindow(sessionId: string, value: SidePanelLayout | string) {
  storage.set(layoutKey(sessionId), typeof value === 'string' ? value : JSON.stringify(value));
  hearOf(layoutKey(sessionId));
}
function rememberFromAnotherWindow(rememberLayout: boolean) {
  storage.set(
    SIDE_PANEL_STORAGE_KEY,
    JSON.stringify({ state: { uses: {}, rememberLayout }, version: 0 }),
  );
  hearOf(SIDE_PANEL_STORAGE_KEY);
}

describe('what is written', () => {
  it('writes a session’s layout under its own key, and the window’s preferences under theirs', () => {
    state().openKind(A, 'changes');
    expect(writtenLayout(A)).toEqual(layout(A));
    expect(written()).toEqual({
      state: { infoVisible: true, uses: state().uses, rememberLayout: true },
      version: 0,
    });
  });

  it('touches only the key of the session that changed', () => {
    state().openKind(A, 'changes');
    state().openKind(B, 'files');
    const before = new Map(storage);

    // Nothing here counts as a use, so the preferences do not change either.
    state().setVisible(A, false);
    expect(writtenLayout(A).visible).toBe(false);
    const changed = [...storage].filter(([key, value]) => before.get(key) !== value);
    expect(changed.map(([key]) => key)).toEqual([layoutKey(A)]);

    // A key is only written when its session changes, so what another
    // window wrote of B's meanwhile is not written over.
    storage.set(layoutKey(B), 'what another window wrote');
    storage.set(SIDE_PANEL_STORAGE_KEY, 'what another window wrote');
    state().setVisible(A, true);
    expect(storage.get(layoutKey(B))).toBe('what another window wrote');
    expect(storage.get(SIDE_PANEL_STORAGE_KEY)).toBe('what another window wrote');
  });

  it('writes no key for a session only looked at', () => {
    layout(A);
    state().takeFocusRequest(A, 'changes');
    state().setVisible(A, false);
    expect(storage.size).toBe(0);
  });

  it('never throws when storage does, and keeps the change on screen', () => {
    failing.failing = true;
    state().openKind(A, 'changes');
    state().setInfoVisible(false);
    state().setRememberLayout(false);
    state().setRememberLayout(true);
    state().forgetSession(B);
    state().keepSessions(new Set([A]));
    expect(() => hearOf(layoutKey(A))).not.toThrow();
    expect(() => hearOf(SIDE_PANEL_STORAGE_KEY)).not.toThrow();
    failing.failing = false;
    expect(state().infoVisible).toBe(false);
  });
});

describe('remembering turned off and on', () => {
  it('off removes every stored layout, and keeps what is on screen', () => {
    state().openKind(A, 'changes');
    state().openKind(B, 'files');
    const [a, b] = [layout(A), layout(B)];

    state().setRememberLayout(false);
    expect(layout(A)).toBe(a);
    expect(layout(B)).toBe(b);
    expect(storage.has(layoutKey(A))).toBe(false);
    expect(storage.has(layoutKey(B))).toBe(false);
    expect(written()).toEqual({ state: { uses: state().uses, rememberLayout: false }, version: 0 });

    // And nothing is written while it is off.
    state().openKind(A, 'browser');
    expect(storage.has(layoutKey(A))).toBe(false);
  });

  it('on writes, at once, the layouts of the sessions this window shows', () => {
    state().openKind(A, 'changes');
    state().setRememberLayout(false);
    state().openKind(B, 'files');

    // Not at the next change: a launch right after must find them.
    state().setRememberLayout(true);
    expect(writtenLayout(A)).toEqual(layout(A));
    expect(writtenLayout(B)).toEqual(layout(B));
    expect(written().state.rememberLayout).toBe(true);
  });
});

describe('another window’s writes', () => {
  it('brings a session’s layout up to date, and writes nothing back', () => {
    state().openKind(A, 'changes');
    state().openKind(B, 'files');
    const b = layout(B);
    const before = new Map(storage);

    writeFromAnotherWindow(A, showing('browser'));
    expect(layout(A)).toEqual(showing('browser'));
    expect(layout(B)).toBe(b);
    before.set(layoutKey(A), JSON.stringify(showing('browser')));
    expect(new Map(storage)).toEqual(before);
  });

  it('takes a session this window never arranged', () => {
    writeFromAnotherWindow(B, showing('files'));
    expect(layout(B)).toEqual(showing('files'));
  });

  it('drops a layout another window removed', () => {
    state().openKind(A, 'changes');
    state().openKind(B, 'files');
    storage.delete(layoutKey(A));
    hearOf(layoutKey(A));
    expect(state().layouts).not.toHaveProperty(A);
    expect(isInFront(layout(B), 'files')).toBe(true);
  });

  it('repairs what it reads, and takes junk for no layout', () => {
    writeFromAnotherWindow(A, showing('artifacts', 'files'));
    expect(layout(A)).toEqual(repairLayout(showing('artifacts', 'files'), TAB_KIND_IDS));
    for (const junk of ['{"version":', '"files"', 'null', '{}']) {
      writeFromAnotherWindow(A, junk);
      expect(layout(A)).toEqual(defaultLayout());
      expect(state().layouts).not.toHaveProperty(A);
    }
  });

  it('ignores every other key', () => {
    state().openKind(A, 'changes');
    const before = state();
    for (const key of [null, 'consola-navigation', 'consola-side-panel-layouts', 'layout:x']) {
      hearOf(key);
    }
    expect(state()).toBe(before);
  });

  it('counts nothing, asks for no focus, and leaves the info panel as it is', () => {
    storage.set(
      SIDE_PANEL_STORAGE_KEY,
      JSON.stringify({
        state: { uses: { files: [NOW] }, infoVisible: false, rememberLayout: true },
        version: 0,
      }),
    );
    hearOf(SIDE_PANEL_STORAGE_KEY);
    writeFromAnotherWindow(A, showing('terminal:1'));
    expect(state().uses).toEqual({});
    expect(state().infoVisible).toBe(true);
    expect(state().focusRequest).toBeNull();
  });

  it('turning remembering off leaves this window’s panels on screen, and stops its writing', () => {
    state().openKind(A, 'changes');
    const a = layout(A);
    // The other window writes the setting first, then removes the layouts.
    rememberFromAnotherWindow(false);
    storage.delete(layoutKey(A));
    hearOf(layoutKey(A));
    expect(state().rememberLayout).toBe(false);
    expect(layout(A)).toBe(a);

    state().openKind(A, 'files');
    expect(storage.has(layoutKey(A))).toBe(false);
  });

  it('turning it back on, this window writes the layouts of the sessions it shows, as it shows them', () => {
    state().openKind(B, 'changes');
    rememberFromAnotherWindow(false);
    // The other window removes every layout as it turns remembering off.
    storage.delete(layoutKey(B));
    state().openKind(A, 'files');
    expect(storage.has(layoutKey(A))).toBe(false);

    rememberFromAnotherWindow(true);
    expect(state().rememberLayout).toBe(true);
    // A, changed while nothing was written, and B, which was not but whose
    // stored layout went: both are this window's to show, and so to write.
    expect(writtenLayout(A)).toEqual(layout(A));
    expect(writtenLayout(B)).toEqual(layout(B));
  });
});

describe('a window writes only the layouts of the workspace it shows', () => {
  it('keeps a change to another workspace’s session in memory, and writes nothing for it', () => {
    state().openKind(C, 'files');
    expect(isInFront(layout(C), 'files')).toBe(true);
    expect(storage.has(layoutKey(C))).toBe(false);
    state().openKind(A, 'changes');
    expect(writtenLayout(A)).toEqual(layout(A));
  });

  it('turning remembering on writes no layout of a session another window shows', () => {
    // C's layout, followed from the window that shows C while remembering.
    writeFromAnotherWindow(C, showing('terminal:1'));
    state().openKind(A, 'changes');
    state().setRememberLayout(false);

    // Writing C's copy here would open C's side panel, Terminal in front, in
    // the window that shows C, with nothing done there.
    state().setRememberLayout(true);
    expect(writtenLayout(A)).toEqual(layout(A));
    expect(storage.has(layoutKey(C))).toBe(false);
  });

  it('following remembering back on writes nothing for a session whose workspace moved away', () => {
    const moved = 'session-moved';
    shown.add(moved);
    state().setRememberLayout(false);
    state().openKind(moved, 'changes');

    // Its workspace moves to the other window, which arranges it there and
    // turns remembering on: the setting first, then its layouts.
    shown.delete(moved);
    rememberFromAnotherWindow(true);
    expect(storage.has(layoutKey(moved))).toBe(false);
    writeFromAnotherWindow(moved, showing('browser'));
    expect(layout(moved)).toEqual(showing('browser'));
    expect(writtenLayout(moved)).toEqual(showing('browser'));
  });
});

describe('a session that goes takes its layout with it', () => {
  it('forgetSession drops it from memory and storage, and no other', () => {
    state().openKind(A, 'changes');
    state().openKind(B, 'files');
    const b = layout(B);
    state().forgetSession(A);
    expect(state().layouts).not.toHaveProperty(A);
    expect(storage.has(layoutKey(A))).toBe(false);
    expect(layout(B)).toBe(b);
    expect(writtenLayout(B)).toEqual(b);

    const before = state();
    state().forgetSession(A);
    expect(state()).toBe(before);
  });

  it('keepSessions drops every layout of a session not named, one only in storage included', () => {
    state().openKind(A, 'changes');
    state().openKind(B, 'files');
    storage.set(layoutKey('session-gone'), JSON.stringify(showing('files')));
    storage.set(layoutKey('session-junk'), 'side panel');
    storage.set('consola-navigation', 'kept');
    const a = layout(A);

    state().keepSessions(new Set([A]));
    expect(Object.keys(state().layouts)).toEqual([A]);
    expect(layout(A)).toBe(a);
    expect([...storage.keys()].sort()).toEqual(
      ['consola-navigation', SIDE_PANEL_STORAGE_KEY, layoutKey(A)].sort(),
    );
  });

  it('keepSessions changes nothing while every session is still there', () => {
    state().openKind(A, 'changes');
    const before = state();
    state().keepSessions(new Set([A, B]));
    expect(state()).toBe(before);
  });
});

describe('a launch', () => {
  /**
   * The store as a launch creates it: a fresh module, so a fresh store that
   * reads storage as it is created, and nothing set on it before.
   */
  async function launch(stored: Record<string, string>) {
    storage.clear();
    for (const [key, value] of Object.entries(stored)) storage.set(key, value);
    vi.resetModules();
    const fresh = await import('./sidePanelStore');
    return fresh.useSidePanelStore;
  }
  const launchWith = (preferences: string) => launch({ [SIDE_PANEL_STORAGE_KEY]: preferences });
  const preferences = (kept: Record<string, unknown>) =>
    JSON.stringify({ state: { uses: {}, rememberLayout: true, ...kept }, version: 0 });
  const expectDefaults = (launched: ReturnType<typeof state>) => {
    expect(launched.layouts).toEqual({});
    expect(launched.infoVisible).toBe(true);
    expect(launched.uses).toEqual({});
    expect(launched.rememberLayout).toBe(true);
    expect(launched.shortcutKinds).toEqual(rankShortcutKinds({}, TAB_KIND_IDS, NOW));
    expect(launched.focusRequest).toBeNull();
  };

  it('brings back each session’s own layout, and the preferences', async () => {
    const launched = await launch({
      [SIDE_PANEL_STORAGE_KEY]: preferences({
        infoVisible: false,
        uses: { changes: [NOW - DAY_MS, NOW + DAY_MS] },
      }),
      [layoutKey(A)]: JSON.stringify(showing('changes')),
      [layoutKey(B)]: JSON.stringify({ ...showing('files', NEW_TAB), visible: false }),
    });
    expect(launched.getState().layouts).toEqual({
      [A]: showing('changes'),
      [B]: { ...showing('files', NEW_TAB), visible: false },
    });
    expect(launched.getState().infoVisible).toBe(false);
    expect(launched.getState().uses).toEqual({ changes: [NOW - DAY_MS] });
    expect(launched.getState().focusRequest).toBeNull();
  });

  it('repairs what it finds, and holds no layout for a session whose stored one is junk', async () => {
    const launched = await launch({
      [layoutKey(A)]: JSON.stringify(showing('artifacts', 'changes')),
      [layoutKey(B)]: '{"version":1,',
      [layoutKey('session-c')]: '"side panel"',
      [layoutKey('session-d')]: JSON.stringify({ ...showing('changes'), root: 'g1' }),
      [layoutKey('')]: JSON.stringify(showing('changes')),
    });
    expect(launched.getState().layouts).toEqual({ [A]: showing('changes') });
  });

  it('reads no layout while not remembering', async () => {
    const launched = await launch({
      [SIDE_PANEL_STORAGE_KEY]: preferences({ rememberLayout: false }),
      [layoutKey(A)]: JSON.stringify(showing('changes')),
    });
    expect(launched.getState().rememberLayout).toBe(false);
    expect(launched.getState().layouts).toEqual({});
  });

  it('ignores the one layout for every session an earlier build wrote', async () => {
    const launched = await launchWith(
      preferences({ layout: showing('changes'), uses: { changes: [NOW] }, infoVisible: false }),
    );
    expect(launched.getState().layouts).toEqual({});
    expect(layoutOf(launched.getState(), A)).toEqual(defaultLayout());
    // What else the profile holds is read as ever.
    expect(launched.getState().infoVisible).toBe(false);
    expect(launched.getState().uses).toEqual({ changes: [NOW] });

    // And the next write leaves it out.
    launched.getState().setInfoVisible(true);
    expect(written().state).not.toHaveProperty('layout');
  });

  it('starts from the defaults over preferences that are not JSON, and writes over them', async () => {
    for (const unreadable of ['{"state":{"uses":', 'side panel', '']) {
      const launched = await launchWith(unreadable);
      expectDefaults(launched.getState());
      launched.getState().openKind(A, 'files');
      expect(written()).toEqual({
        state: { infoVisible: true, uses: { files: [NOW] }, rememberLayout: true },
        version: 0,
      });
    }
  });

  it('starts from the defaults over JSON of the wrong shape', async () => {
    const wrongShapes: unknown[] = [
      null,
      [1, 2],
      'side panel',
      42,
      true,
      { uses: { changes: [NOW] }, rememberLayout: false },
      { state: 'side panel', version: 0 },
      { state: [NOW], version: 0 },
      { state: { uses: ['changes'], rememberLayout: 'no', infoVisible: 0 }, version: 0 },
      // A version this build does not know is not read at all.
      { state: { uses: { changes: [NOW] }, rememberLayout: false }, version: 3 },
    ];
    for (const shape of wrongShapes) {
      const launched = await launchWith(JSON.stringify(shape));
      expectDefaults(launched.getState());
    }
  });

  it('starts from the defaults when storage cannot be read at all', async () => {
    failing.failing = true;
    vi.resetModules();
    const fresh = await import('./sidePanelStore');
    expectDefaults(fresh.useSidePanelStore.getState());
  });
});

describe('a session’s terminals, each a tab of its own', () => {
  it('openKind makes the first, then fronts the last used rather than making another', () => {
    state().openKind(A, 'terminal');
    expect(layout().root).toMatchObject({ tabs: ['terminal:1'], active: 'terminal:1' });
    expect(state().focusRequest?.tab).toBe('terminal:1');
    state().openKind(A, 'files');
    state().openKind(A, 'terminal');
    expect(layout().root).toMatchObject({ tabs: ['terminal:1', 'files'], active: 'terminal:1' });
  });

  it('openNewTab makes another beside the last used, counts Terminal, and asks for its focus', () => {
    state().openKind(A, 'terminal');
    state().openKind(A, 'files');
    state().openNewTab(A, 'terminal');
    expect(layout().root).toMatchObject({
      tabs: ['terminal:1', 'terminal:2', 'files'],
      active: 'terminal:2',
    });
    expect(usesOf('terminal')).toBe(2);
    expect(state().focusRequest?.tab).toBe('terminal:2');
    expect(state().takeFocusRequest(A, 'terminal:1')).toBe(false);
    expect(state().takeFocusRequest(A, 'terminal:2')).toBe(true);
  });

  it('the "+" list always makes a new one, in the placeholder’s place', () => {
    state().openKind(A, 'terminal');
    state().addPlaceholder(A, firstGroupId());
    state().choosePlaceholder(A, firstGroupId(), 'terminal');
    expect(layout().root).toMatchObject({
      tabs: ['terminal:1', 'terminal:2'],
      active: 'terminal:2',
    });
    expect(state().focusRequest?.tab).toBe('terminal:2');
  });

  it('bringing one in front counts Terminal and asks for that tab', () => {
    state().openKind(A, 'terminal');
    state().openNewTab(A, 'terminal');
    state().bringToFront(A, firstGroupId(), 'terminal:1');
    expect(usesOf('terminal')).toBe(3);
    expect(state().focusRequest?.tab).toBe('terminal:1');
  });

  it('noteUsed makes a terminal the one its chord fronts, and counts nothing', () => {
    state().openKind(A, 'terminal');
    state().openNewTab(A, 'terminal');
    state().splitWithTab(A, firstGroupId(), 'terminal:2', 'right');
    const uses = state().uses;
    state().noteUsed(A, 'terminal:1');
    expect(state().uses).toBe(uses);
    expect(layout().lastTabOf).toEqual({ terminal: 'terminal:1' });
    state().setVisible(A, false);
    state().pressShortcut(A, 'terminal');
    expect(layout().visible).toBe(true);
    expect(state().focusRequest?.tab).toBe('terminal:1');
  });

  it('the header shortcut hides the panel while any terminal is in front', () => {
    state().openKind(A, 'terminal');
    state().openNewTab(A, 'terminal');
    state().pressShortcut(A, 'terminal');
    expect(layout().visible).toBe(false);
  });
});
