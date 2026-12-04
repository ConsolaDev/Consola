import { describe, expect, it } from 'vitest';
import {
  addPlaceholder,
  bringToFront,
  canSplit,
  choosePlaceholder,
  closeGroup,
  closeTab,
  defaultLayout,
  firstFreeId,
  groupOfTab,
  groupPosition,
  groupsOf,
  isInFront,
  isKindInFront,
  lastUsedTab,
  moveTab,
  NEW_TAB,
  nextNumberedTab,
  noteUsed,
  openKind,
  openNewTab,
  otherGroup,
  pressShortcut,
  setVisible,
  splitWithTab,
  tabMenuItems,
  tabsOfKind,
  toggleMaximize,
  visibleGroups,
} from './layout';
import type { Edge, LayoutNode, SidePanelLayout, SplitOrientation } from './layout';

const group = (id: string, tabs: string[], active: string | null = tabs[0] ?? null) =>
  ({ type: 'group', id, tabs, active }) as const;
const split = (orientation: SplitOrientation, ...children: LayoutNode[]) =>
  ({ type: 'split', orientation, children }) as const;
const shown = (root: LayoutNode, extra: Partial<SidePanelLayout> = {}): SidePanelLayout => ({
  ...defaultLayout(),
  visible: true,
  root,
  ...extra,
});

describe('defaultLayout', () => {
  it('is hidden with one empty group', () => {
    expect(defaultLayout()).toEqual({
      version: 2,
      visible: false,
      root: group('g1', [], null),
      maximized: null,
      lastGroupOf: {},
      lastTabOf: {},
    });
  });
});

describe('openKind', () => {
  it('opens into the first group and shows the panel', () => {
    expect(openKind(defaultLayout(), 'changes')).toEqual(shown(group('g1', ['changes'])));
  });

  it('brings an open kind to the front where it is', () => {
    const hidden = {
      ...shown(split('stacked', group('g1', ['changes', 'files']), group('g2', ['browser']))),
      visible: false,
    };
    expect(openKind(hidden, 'files')).toEqual(
      shown(
        split('stacked', group('g1', ['changes', 'files'], 'files'), group('g2', ['browser'])),
      ),
    );
  });

  it('returns a kind to the group it was last closed in', () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', ['browser'])), {
      lastGroupOf: { files: 'g2' },
    });
    expect(openKind(layout, 'files').root).toEqual(
      split('stacked', group('g1', ['changes']), group('g2', ['browser', 'files'], 'files')),
    );
  });

  it('falls back to the first group', () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', ['browser'])), {
      lastGroupOf: { files: 'g9' },
    });
    expect(openKind(layout, 'files').root).toEqual(
      split('stacked', group('g1', ['changes', 'files'], 'files'), group('g2', ['browser'])),
    );
  });

  it('replaces the placeholder in front', () => {
    const layout = shown(group('g1', ['changes', NEW_TAB], NEW_TAB));
    expect(openKind(layout, 'files')).toEqual(shown(group('g1', ['changes', 'files'], 'files')));
  });

  it('keeps a placeholder that is behind another tab', () => {
    const layout = shown(group('g1', [NEW_TAB, 'changes'], 'changes'));
    expect(openKind(layout, 'files').root).toEqual(
      group('g1', [NEW_TAB, 'changes', 'files'], 'files'),
    );
  });

  it('restores the split to show a kind in the hidden group', () => {
    const layout = shown(
      split('stacked', group('g1', ['changes']), group('g2', ['files', 'browser'])),
      { maximized: 'g1' },
    );
    const next = openKind(layout, 'browser');
    expect(next.maximized).toBeNull();
    expect(groupOfTab(next, 'browser')).toEqual(group('g2', ['files', 'browser'], 'browser'));
  });
});

describe('bringToFront', () => {
  it('fronts a tab in its group', () => {
    const layout = shown(group('g1', ['changes', 'files']));
    expect(bringToFront(layout, 'g1', 'files')).toEqual(
      shown(group('g1', ['changes', 'files'], 'files')),
    );
  });

  it('restores the split to front a tab in the hidden group', () => {
    const layout = shown(
      split('stacked', group('g1', ['changes']), group('g2', ['files', 'browser'])),
      { maximized: 'g1' },
    );
    const next = bringToFront(layout, 'g2', 'browser');
    expect(next.maximized).toBeNull();
    expect(groupOfTab(next, 'browser')?.active).toBe('browser');
  });
});

describe('closeTab', () => {
  it('hands the front to the tab before, else after', () => {
    const tabs = ['changes', 'files', 'browser'];
    expect(closeTab(shown(group('g1', tabs, 'files')), 'g1', 'files').root).toEqual(
      group('g1', ['changes', 'browser'], 'changes'),
    );
    expect(closeTab(shown(group('g1', tabs, 'changes')), 'g1', 'changes').root).toEqual(
      group('g1', ['files', 'browser'], 'files'),
    );
  });

  it('leaves the front alone when closing a tab behind it', () => {
    const layout = shown(group('g1', ['changes', 'files', 'browser'], 'browser'));
    expect(closeTab(layout, 'g1', 'changes').root).toEqual(
      group('g1', ['files', 'browser'], 'browser'),
    );
  });

  it('removes an emptied group and the other fills the panel', () => {
    const layout = shown(split('side-by-side', group('g1', ['changes']), group('g2', ['files'])), {
      maximized: 'g2',
    });
    expect(closeTab(layout, 'g2', 'files')).toEqual(
      shown(group('g1', ['changes']), { maximized: null, lastGroupOf: {} }),
    );
  });

  it('forgets what it remembered of a removed group, so a group reusing its id inherits nothing', () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', ['files'])), {
      lastGroupOf: { terminal: 'g2', 'pull-request': 'g1' },
    });
    expect(closeTab(layout, 'g2', 'files').lastGroupOf).toEqual({ 'pull-request': 'g1' });
  });

  it('remembers the group a closed kind was in', () => {
    const layout = shown(
      split('stacked', group('g1', ['changes']), group('g2', ['files', 'browser'])),
    );
    expect(closeTab(layout, 'g2', 'files').lastGroupOf).toEqual({ files: 'g2' });
  });

  it('remembers nothing for a closed placeholder', () => {
    const layout = shown(group('g1', ['changes', NEW_TAB], NEW_TAB));
    expect(closeTab(layout, 'g1', NEW_TAB)).toEqual(shown(group('g1', ['changes'])));
  });

  it('hides the panel when the last tab of the last group closes', () => {
    expect(closeTab(shown(group('g1', ['changes'])), 'g1', 'changes')).toEqual({
      ...defaultLayout(),
      visible: false,
    });
  });

  it('the last group keeps its own id when it empties, and forgets what it remembered', () => {
    const layout = shown(group('g2', ['files']), { lastGroupOf: { changes: 'g2' } });
    expect(closeTab(layout, 'g2', 'files')).toEqual({
      ...defaultLayout(),
      root: group('g2', [], null),
    });
  });

  it('closing the last tab of a group forgets where that kind was closed before', () => {
    // Files was closed in g1 once, and is open in g2 now.
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', ['files'])), {
      lastGroupOf: { files: 'g1' },
    });
    expect(closeTab(layout, 'g2', 'files').lastGroupOf).toEqual({});
  });

  it('returns the same layout for a tab that is not there', () => {
    const layout = shown(group('g1', ['changes']));
    expect(closeTab(layout, 'g1', 'files')).toBe(layout);
    expect(closeTab(layout, 'g2', 'changes')).toBe(layout);
  });
});

describe('closeGroup', () => {
  it('closes every tab in the group and the other fills the panel', () => {
    const layout = shown(
      split('stacked', group('g1', ['changes']), group('g2', ['files', 'browser'])),
    );
    expect(closeGroup(layout, 'g2')).toEqual(shown(group('g1', ['changes'])));
  });

  it('closing the only group hides the panel', () => {
    expect(closeGroup(shown(group('g1', ['changes', 'files'])), 'g1')).toEqual(defaultLayout());
  });

  it('forgets where the kinds it closes were closed before', () => {
    const layout = shown(
      split('stacked', group('g1', ['changes']), group('g2', ['files', 'browser'])),
      { lastGroupOf: { files: 'g1', browser: 'g1', 'pull-request': 'g1' } },
    );
    expect(closeGroup(layout, 'g2').lastGroupOf).toEqual({ 'pull-request': 'g1' });
  });

  it('returns the same layout for a group that is not there, or holds nothing', () => {
    const layout = shown(group('g1', ['changes']));
    expect(closeGroup(layout, 'g2')).toBe(layout);
    const empty = defaultLayout();
    expect(closeGroup(empty, 'g1')).toBe(empty);
  });
});

describe('moveTab', () => {
  it('reorders within a group', () => {
    const layout = shown(group('g1', ['changes', 'files', 'browser']));
    expect(moveTab(layout, 'browser', 'g1', 0).root).toEqual(
      group('g1', ['browser', 'changes', 'files'], 'browser'),
    );
  });

  it('counts the index after the tab has left its place', () => {
    const layout = shown(group('g1', ['changes', 'files', 'browser']));
    expect(moveTab(layout, 'changes', 'g1', 1).root).toEqual(
      group('g1', ['files', 'changes', 'browser'], 'changes'),
    );
    expect(moveTab(layout, 'changes', 'g1', 2).root).toEqual(
      group('g1', ['files', 'browser', 'changes'], 'changes'),
    );
  });

  it('moves to the other group at an index and fronts it there', () => {
    const layout = shown(
      split('stacked', group('g1', ['changes', 'files'], 'files'), group('g2', ['browser'])),
    );
    expect(moveTab(layout, 'files', 'g2', 0).root).toEqual(
      split(
        'stacked',
        group('g1', ['changes'], 'changes'),
        group('g2', ['files', 'browser'], 'files'),
      ),
    );
  });

  it("moving a group's only tab away removes the group", () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', ['browser'])));
    expect(moveTab(layout, 'changes', 'g2', 1)).toEqual(
      shown(group('g2', ['browser', 'changes'], 'changes')),
    );
  });

  it('restores the split when a tab moves into the hidden group', () => {
    const layout = shown(
      split('stacked', group('g1', ['changes', 'files']), group('g2', ['browser'])),
      { maximized: 'g1' },
    );
    expect(moveTab(layout, 'files', 'g2', 1).maximized).toBeNull();
  });

  it('returns the same layout when there is nothing to move', () => {
    const layout = shown(group('g1', ['changes', 'files', NEW_TAB], 'files'));
    expect(moveTab(layout, 'files', 'g1', 1)).toBe(layout);
    expect(moveTab(layout, 'browser', 'g1', 0)).toBe(layout);
    expect(moveTab(layout, 'files', 'g2', 0)).toBe(layout);
    expect(moveTab(layout, NEW_TAB, 'g1', 0)).toBe(layout);
  });
});

describe('split', () => {
  it('canSplit needs room for a group, a tab with company, and never the placeholder', () => {
    const two = shown(
      split('stacked', group('g1', ['changes', 'files']), group('g2', ['browser'])),
    );
    expect(canSplit(two, 'g1', 'files')).toBe(false);
    expect(canSplit(shown(group('g1', ['changes'])), 'g1', 'changes')).toBe(false);
    expect(canSplit(shown(group('g1', ['changes', NEW_TAB])), 'g1', NEW_TAB)).toBe(false);
    expect(canSplit(shown(group('g1', ['changes', 'files'])), 'g1', 'files')).toBe(true);
  });

  it.each<[Edge, SplitOrientation, 'kept-first' | 'new-first']>([
    ['bottom', 'stacked', 'kept-first'],
    ['top', 'stacked', 'new-first'],
    ['right', 'side-by-side', 'kept-first'],
    ['left', 'side-by-side', 'new-first'],
  ])('splits toward the %s edge', (edge, orientation, order) => {
    const kept = group('g1', ['changes']);
    const added = group('g2', ['files'], 'files');
    const layout = shown(group('g1', ['changes', 'files'], 'files'));
    expect(splitWithTab(layout, 'g1', 'files', edge)).toEqual(
      shown(split(orientation, ...(order === 'kept-first' ? [kept, added] : [added, kept]))),
    );
  });

  it('refuses a third group', () => {
    const layout = shown(
      split('stacked', group('g1', ['changes', 'files']), group('g2', ['browser'])),
    );
    expect(splitWithTab(layout, 'g1', 'files', 'bottom')).toBe(layout);
  });

  it('names a new group with the first free id', () => {
    const layout = shown(group('g2', ['changes', 'files']));
    expect(splitWithTab(layout, 'g2', 'files', 'right').root).toEqual(
      split('side-by-side', group('g2', ['changes']), group('g1', ['files'])),
    );
  });

  it('firstFreeId is the lowest id not taken', () => {
    expect(firstFreeId(new Set())).toBe('g1');
    expect(firstFreeId(new Set(['g1', 'g3']))).toBe('g2');
    expect(firstFreeId(new Set(['g2', 'g1']))).toBe('g3');
  });
});

describe('the tab menu', () => {
  const two = shown(split('stacked', group('g1', ['changes', NEW_TAB]), group('g2', ['files'])));

  it('tabMenuItems offers what applies', () => {
    expect(tabMenuItems(shown(group('g1', ['changes', 'files'])), 'g1', 'files')).toEqual([
      'close',
      'split-down',
      'split-right',
    ]);
    expect(tabMenuItems(shown(group('g1', ['changes'])), 'g1', 'changes')).toEqual(['close']);
    expect(tabMenuItems(two, 'g2', 'files')).toEqual(['close', 'move']);
    expect(tabMenuItems(two, 'g1', 'changes')).toEqual(['close', 'move']);
  });

  it('offers the placeholder only Close', () => {
    expect(tabMenuItems(shown(group('g1', ['changes', NEW_TAB], NEW_TAB)), 'g1', NEW_TAB)).toEqual([
      'close',
    ]);
    expect(tabMenuItems(two, 'g1', NEW_TAB)).toEqual(['close']);
  });

  it('otherGroup is the group a tab moves to, only with two groups', () => {
    expect(otherGroup(two, 'g1')?.id).toBe('g2');
    expect(otherGroup(two, 'g2')?.id).toBe('g1');
    expect(otherGroup(two, 'g3')).toBeUndefined();
    expect(otherGroup(shown(group('g1', ['changes', 'files'])), 'g1')).toBeUndefined();
  });
});

describe('toggleMaximize', () => {
  it('maximizes a group and restores it', () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', ['files'])));
    const maximized = toggleMaximize(layout, 'g2');
    expect(maximized.maximized).toBe('g2');
    expect(toggleMaximize(maximized, 'g2')).toEqual(layout);
  });

  it('does nothing with one group', () => {
    const layout = shown(group('g1', ['changes', 'files']));
    expect(toggleMaximize(layout, 'g1')).toBe(layout);
  });
});

describe('visibility', () => {
  const tree = split(
    'stacked',
    group('g1', ['changes']),
    group('g2', ['files', 'browser'], 'browser'),
  );

  it('visibleGroups is empty while hidden and only the maximized group while maximized', () => {
    expect(visibleGroups({ ...shown(tree), visible: false })).toEqual([]);
    expect(visibleGroups(shown(tree, { maximized: 'g1' }))).toEqual([group('g1', ['changes'])]);
    expect(visibleGroups(shown(tree))).toEqual(groupsOf(shown(tree)));
  });

  it('isInFront only for the front tab of a group on screen', () => {
    expect(isInFront(shown(tree, { maximized: 'g1' }), 'browser')).toBe(false);
    expect(isInFront({ ...shown(tree), visible: false }, 'browser')).toBe(false);
    expect(isInFront(shown(tree), 'files')).toBe(false);
    expect(isInFront(shown(tree), 'browser')).toBe(true);
    expect(isInFront(shown(tree, { maximized: 'g2' }), 'browser')).toBe(true);
  });

  it('groupPosition names where a group sits', () => {
    expect(groupPosition(shown(group('g1', ['changes'])), 'g1')).toBe('only');
    const stacked = shown(split('stacked', group('g1', ['changes']), group('g2', ['files'])));
    expect(groupPosition(stacked, 'g1')).toBe('top');
    expect(groupPosition(stacked, 'g2')).toBe('bottom');
    const sideBySide = shown(
      split('side-by-side', group('g1', ['changes']), group('g2', ['files'])),
    );
    expect(groupPosition(sideBySide, 'g1')).toBe('left');
    expect(groupPosition(sideBySide, 'g2')).toBe('right');
  });
});

describe('placeholder', () => {
  it('addPlaceholder opens a new tab in front, never a second one', () => {
    const once = addPlaceholder(defaultLayout(), 'g1');
    expect(once).toEqual(shown(group('g1', [NEW_TAB], NEW_TAB)));
    expect(addPlaceholder(once, 'g1')).toBe(once);
    const behind = shown(group('g1', ['changes', NEW_TAB], 'changes'));
    expect(addPlaceholder(behind, 'g1')).toEqual(shown(group('g1', ['changes', NEW_TAB], NEW_TAB)));
  });

  it('addPlaceholder in the hidden group restores the split', () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', ['files'])), {
      maximized: 'g1',
    });
    expect(addPlaceholder(layout, 'g2').maximized).toBeNull();
  });

  it('choosePlaceholder turns it into the kind in place', () => {
    const layout = shown(group('g1', ['changes', NEW_TAB, 'browser'], NEW_TAB));
    expect(choosePlaceholder(layout, 'g1', 'files')).toEqual(
      shown(group('g1', ['changes', 'files', 'browser'], 'files')),
    );
  });

  it('choosing a kind open elsewhere fronts it there and drops the placeholder', () => {
    const layout = shown(
      split(
        'stacked',
        group('g1', ['changes', NEW_TAB], NEW_TAB),
        group('g2', ['files', 'browser'], 'browser'),
      ),
    );
    expect(choosePlaceholder(layout, 'g1', 'files')).toEqual(
      shown(
        split('stacked', group('g1', ['changes']), group('g2', ['files', 'browser'], 'files')),
      ),
    );
  });

  it('choosing a kind open elsewhere removes the group the placeholder leaves empty', () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', [NEW_TAB])));
    expect(choosePlaceholder(layout, 'g2', 'changes')).toEqual(shown(group('g1', ['changes'])));
  });

  it('choosing a kind open beside the placeholder fronts it and drops the placeholder', () => {
    const layout = shown(group('g1', ['changes', 'files', NEW_TAB], NEW_TAB));
    expect(choosePlaceholder(layout, 'g1', 'changes')).toEqual(
      shown(group('g1', ['changes', 'files'], 'changes')),
    );
  });

  it('choosePlaceholder does nothing in a group without one', () => {
    const layout = shown(group('g1', ['changes']));
    expect(choosePlaceholder(layout, 'g1', 'files')).toBe(layout);
  });
});

describe('setVisible', () => {
  it('showing a panel with no tabs opens the placeholder', () => {
    expect(setVisible(defaultLayout(), true)).toEqual(shown(group('g1', [NEW_TAB], NEW_TAB)));
  });

  it('hiding keeps every tab, and showing brings them back', () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', ['files'])), {
      maximized: 'g2',
    });
    const hidden = setVisible(layout, false);
    expect(hidden).toEqual({ ...layout, visible: false });
    expect(setVisible(hidden, true)).toEqual(layout);
  });

  it('returns the same layout when nothing changes', () => {
    const layout = shown(group('g1', ['changes']));
    expect(setVisible(layout, true)).toBe(layout);
    const hidden = { ...layout, visible: false };
    expect(setVisible(hidden, false)).toBe(hidden);
  });
});

describe('pressShortcut', () => {
  it('hides the panel, keeping the tabs, when the kind is in front and visible', () => {
    const layout = shown(group('g1', ['changes', 'files'], 'files'));
    expect(pressShortcut(layout, 'files')).toEqual({ ...layout, visible: false });
  });

  it('otherwise opens the kind', () => {
    const tree = split(
      'stacked',
      group('g1', ['changes', 'files'], 'files'),
      group('g2', ['browser']),
    );
    const cases: Array<[SidePanelLayout, string]> = [
      [shown(tree), 'changes'],
      [{ ...shown(tree), visible: false }, 'files'],
      [shown(tree), 'pull-request'],
      [shown(tree, { maximized: 'g1' }), 'browser'],
    ];
    for (const [layout, kind] of cases) {
      expect(pressShortcut(layout, kind)).toEqual(openKind(layout, kind));
    }
  });
});

describe('returns its input when the action does not apply', () => {
  const layout = shown(
    split('stacked', group('g1', ['changes', 'files']), group('g2', ['browser'])),
  );

  it.each<[string, (l: SidePanelLayout) => SidePanelLayout]>([
    ['opening the kind in front', (l) => openKind(l, 'changes')],
    ['fronting the tab in front', (l) => bringToFront(l, 'g1', 'changes')],
    ['fronting a tab the group does not hold', (l) => bringToFront(l, 'g2', 'changes')],
    ['splitting from a group that is not there', (l) => splitWithTab(l, 'g3', 'files', 'top')],
    ['maximizing a group that is not there', (l) => toggleMaximize(l, 'g3')],
    ['adding a placeholder to a group that is not there', (l) => addPlaceholder(l, 'g3')],
    ['choosing a placeholder in a group that is not there', (l) => choosePlaceholder(l, 'g3', 'x')],
  ])('%s', (_, act) => {
    expect(act(layout)).toBe(layout);
  });
});

describe('a numbered kind (Terminal)', () => {
  const t1 = 'terminal:1';
  const t2 = 'terminal:2';
  const t3 = 'terminal:3';

  it('opening it with none open makes its first tab, Terminal', () => {
    expect(openKind(defaultLayout(), 'terminal')).toEqual(
      shown(group('g1', [t1]), { lastTabOf: { terminal: t1 } }),
    );
  });

  it('opening it fronts the tab of it last used, and makes none', () => {
    const layout = shown(group('g1', [t1, 'files', t2], 'files'), {
      lastTabOf: { terminal: t1 },
    });
    expect(openKind(layout, 'terminal').root).toEqual(group('g1', [t1, 'files', t2], t1));
  });

  it('a new tab takes the lowest number its layout does not use', () => {
    expect(nextNumberedTab(defaultLayout(), 'terminal')).toBe(t1);
    expect(nextNumberedTab(shown(group('g1', [t1, t3])), 'terminal')).toBe(t2);
    expect(nextNumberedTab(shown(group('g1', [t2, t3])), 'terminal')).toBe(t1);
  });

  it('openNewTab makes one beside the last used, in its group, and fronts it', () => {
    const layout = shown(
      split('side-by-side', group('g1', ['changes', t1, 'files'], 'changes'), group('g2', [t2])),
      { lastTabOf: { terminal: t1 } },
    );
    const next = openNewTab(layout, 'terminal');
    expect(next.root).toEqual(
      split(
        'side-by-side',
        group('g1', ['changes', t1, t3, 'files'], t3),
        group('g2', [t2]),
      ),
    );
    expect(next.lastTabOf).toEqual({ terminal: t3 });
  });

  it('openNewTab with none open opens where openKind would, replacing a placeholder in front', () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', [NEW_TAB])), {
      lastGroupOf: { terminal: 'g2' },
    });
    expect(openNewTab(layout, 'terminal').root).toEqual(
      split('stacked', group('g1', ['changes']), group('g2', [t1])),
    );
  });

  it('openNewTab of a one-tab kind opens it as openKind does', () => {
    const layout = shown(group('g1', ['changes']));
    expect(openNewTab(layout, 'files')).toEqual(openKind(layout, 'files'));
  });

  it('choosing it in the "+" list always makes a new tab, in place', () => {
    const layout = shown(group('g1', [t1, NEW_TAB, 'files'], NEW_TAB));
    expect(choosePlaceholder(layout, 'g1', 'terminal')).toEqual(
      shown(group('g1', [t1, t2, 'files'], t2), { lastTabOf: { terminal: t2 } }),
    );
  });

  it('bringing a tab of it in front, moving or splitting it, makes it the last used', () => {
    const layout = shown(group('g1', [t1, t2, 'files'], t1), { lastTabOf: { terminal: t1 } });
    expect(bringToFront(layout, 'g1', t2).lastTabOf).toEqual({ terminal: t2 });
    expect(moveTab(layout, t2, 'g1', 0).lastTabOf).toEqual({ terminal: t2 });
    expect(splitWithTab(layout, 'g1', t2, 'right').lastTabOf).toEqual({ terminal: t2 });
    // A one-tab kind is never remembered: there is only the one.
    expect(bringToFront(layout, 'g1', 'files').lastTabOf).toEqual({ terminal: t1 });
  });

  it('noteUsed remembers a tab the person used, and nothing for a tab not there', () => {
    const layout = shown(group('g1', [t1, t2], t1), { lastTabOf: { terminal: t1 } });
    expect(noteUsed(layout, t2).lastTabOf).toEqual({ terminal: t2 });
    expect(noteUsed(layout, t1)).toBe(layout);
    expect(noteUsed(layout, t3)).toBe(layout);
  });

  it('closing the last used forgets it; the front tab of it stands in', () => {
    const layout = shown(group('g1', [t1, 'files', t2], t2), { lastTabOf: { terminal: t2 } });
    const closed = closeTab(layout, 'g1', t2);
    expect(closed.lastTabOf).toEqual({});
    expect(closed.lastGroupOf).toEqual({ terminal: 'g1' });
    expect(lastUsedTab(closed, 'terminal')).toBe(t1);
  });

  it('closing a group forgets the last used among its tabs', () => {
    const layout = shown(split('stacked', group('g1', ['changes']), group('g2', [t1, t2])), {
      lastTabOf: { terminal: t2 },
    });
    expect(closeGroup(layout, 'g2').lastTabOf).toEqual({});
  });

  it('lastUsedTab falls back to a front tab of it, else the last in document order', () => {
    const tree = split('stacked', group('g1', ['changes', t2], 'changes'), group('g2', [t1, 'files'], t1));
    expect(lastUsedTab(shown(tree), 'terminal')).toBe(t1);
    const behind = split('stacked', group('g1', [t1, 'changes'], 'changes'), group('g2', [t3, 'files'], 'files'));
    expect(lastUsedTab(shown(behind), 'terminal')).toBe(t3);
    expect(lastUsedTab(shown(group('g1', ['changes'])), 'terminal')).toBeUndefined();
  });

  it('tabsOfKind lists its tabs in document order, and isKindInFront sees any of them', () => {
    const layout = shown(
      split('stacked', group('g1', [t2, 'changes'], 'changes'), group('g2', [t1, NEW_TAB], t1)),
    );
    expect(tabsOfKind(layout, 'terminal')).toEqual([t2, t1]);
    expect(isKindInFront(layout, 'terminal')).toBe(true);
    expect(isInFront(layout, t2)).toBe(false);
    expect(isKindInFront({ ...layout, visible: false }, 'terminal')).toBe(false);
    expect(isKindInFront(layout, 'files')).toBe(false);
  });

  it('its shortcut hides the panel while any tab of it is in front, else opens the last used', () => {
    const layout = shown(group('g1', [t1, t2, 'files'], t2), { lastTabOf: { terminal: t1 } });
    expect(pressShortcut(layout, 'terminal')).toEqual({ ...layout, visible: false });
    const behind = bringToFront(layout, 'g1', 'files');
    expect(pressShortcut(behind, 'terminal').root).toEqual(group('g1', [t1, t2, 'files'], t1));
  });

  it('each of its tabs drags, splits and moves like any tab', () => {
    const layout = shown(group('g1', [t1, t2], t1));
    const split2 = splitWithTab(layout, 'g1', t2, 'bottom');
    expect(split2.root).toEqual(split('stacked', group('g1', [t1]), group('g2', [t2])));
    expect(moveTab(split2, t2, 'g1', 0).root).toEqual(group('g1', [t2, t1], t2));
  });
});
