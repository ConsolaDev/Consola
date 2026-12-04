/**
 * The side panel's arrangement: its groups, how they are split, the tabs each
 * holds and which one is in front. This module is the only code that changes
 * it. The store wraps each function below that changes the layout in an
 * action of the same name, and components change it only through those. The
 * queries (`groupsOf`, `isInFront`, `canSplit` and the like) are called
 * directly.
 *
 * The layout is a tree, a group or a split of nodes, so the format already
 * allows deeper splits: allowing them is a change of rule, not of format. The
 * rule today is at most `MAX_GROUPS` groups, and `canSplit` is the one place
 * a change checks that cap. Nothing else here counts groups before adding
 * one; `repairLayout` applies the cap to what storage holds.
 *
 * Every function is pure, and returns its input by reference when the action
 * does not apply, so a caller can tell that nothing happened with `===`.
 *
 * A kind holds one tab or many (`TabKind.tabs`). A one-tab kind's tab is
 * named by the kind; a numbered kind's tabs are `<kind>:<n>` (`tabIds.ts`),
 * and a new one takes the lowest number its layout does not use. Opening a
 * numbered kind fronts the tab of it last used (`lastTabOf`), else makes one;
 * `openNewTab` always makes one, beside the last used. Everything a kind
 * remembers (`lastGroupOf`, `lastTabOf`) is keyed by kind, never by tab.
 */
import { isNumberedKind } from './tabKinds';
import { kindOfTab, numberedTab, tabNumber } from './tabIds';

/** The "+" list's tab, which becomes a kind once one is chosen. At most one per group. */
export const NEW_TAB = 'new-tab';
export const MAX_GROUPS = 2;

/** A one-tab kind's id, a numbered kind's `<kind>:<n>`, or NEW_TAB. */
export type TabId = string;
export type GroupId = string;
export type Edge = 'top' | 'bottom' | 'left' | 'right';
export type SplitOrientation = 'stacked' | 'side-by-side';
export interface TabGroupNode {
  type: 'group';
  id: GroupId;
  tabs: TabId[];
  active: TabId | null;
}
export interface SplitNode {
  type: 'split';
  orientation: SplitOrientation;
  children: LayoutNode[];
}
export type LayoutNode = TabGroupNode | SplitNode;
export interface SidePanelLayout {
  version: 2;
  visible: boolean;
  root: LayoutNode;
  /** The group filling the panel while the other is hidden. */
  maximized: GroupId | null;
  /** The group each kind's tab was in when one of them was last closed, by kind. */
  lastGroupOf: Record<string, GroupId>;
  /**
   * For each numbered kind, the tab of it the person last brought in front
   * or used (`noteUsed`), by kind: what opening the kind fronts, and what a
   * new tab of it opens beside. Forgotten when that tab closes.
   */
  lastTabOf: Record<string, TabId>;
}
export type GroupPosition = 'only' | 'top' | 'bottom' | 'left' | 'right';

export function defaultLayout(): SidePanelLayout {
  return {
    version: 2,
    visible: false,
    root: emptyGroup('g1'),
    maximized: null,
    lastGroupOf: {},
    lastTabOf: {},
  };
}

/** Every group, in document order: top before bottom, left before right. */
export function groupsOf(layout: SidePanelLayout): TabGroupNode[] {
  const groups: TabGroupNode[] = [];
  const walk = (node: LayoutNode) => {
    if (node.type === 'group') groups.push(node);
    else node.children.forEach(walk);
  };
  walk(layout.root);
  return groups;
}

/** The groups on screen: none while the panel is hidden, only the maximized one while maximized. */
export function visibleGroups(layout: SidePanelLayout): TabGroupNode[] {
  if (!layout.visible) return [];
  const groups = groupsOf(layout);
  const maximized = groups.find((group) => group.id === layout.maximized);
  return maximized ? [maximized] : groups;
}

export function groupOfTab(layout: SidePanelLayout, tab: TabId): TabGroupNode | undefined {
  return groupsOf(layout).find((group) => group.tabs.includes(tab));
}

/** Whether `tab` is the front tab of a group on screen, the only place its view is mounted. */
export function isInFront(layout: SidePanelLayout, tab: TabId): boolean {
  return visibleGroups(layout).some((group) => group.active === tab);
}

/** Whether any tab of `kind` is the front tab of a group on screen. */
export function isKindInFront(layout: SidePanelLayout, kind: string): boolean {
  return visibleGroups(layout).some(
    (group) =>
      group.active !== null && group.active !== NEW_TAB && kindOfTab(group.active) === kind,
  );
}

/** Every tab of `kind` the layout holds, in document order. */
export function tabsOfKind(layout: SidePanelLayout, kind: string): TabId[] {
  return groupsOf(layout).flatMap((group) =>
    group.tabs.filter((tab) => tab !== NEW_TAB && kindOfTab(tab) === kind),
  );
}

/** The id a new tab of a numbered kind takes: the lowest number the layout does not use. */
export function nextNumberedTab(layout: SidePanelLayout, kind: string): TabId {
  const used = new Set(tabsOfKind(layout, kind).map(tabNumber));
  let n = 1;
  while (used.has(n)) n += 1;
  return numberedTab(kind, n);
}

/**
 * The tab of a numbered kind the person last used: the one `lastTabOf`
 * remembers, else the front tab of the first group showing one in front,
 * else the last in document order. Undefined while the kind has no tab.
 */
export function lastUsedTab(layout: SidePanelLayout, kind: string): TabId | undefined {
  const tabs = tabsOfKind(layout, kind);
  if (tabs.length === 0) return undefined;
  const remembered = layout.lastTabOf[kind];
  if (remembered !== undefined && tabs.includes(remembered)) return remembered;
  const front = groupsOf(layout).find(
    (group) => group.active !== null && tabs.includes(group.active),
  );
  return front?.active ?? tabs[tabs.length - 1];
}

/**
 * The tab `openKind` shows: a one-tab kind's own, or a numbered kind's last
 * used, else the new one it would make.
 */
export function tabToOpen(layout: SidePanelLayout, kind: string): TabId {
  if (!isNumberedKind(kind)) return kind;
  return lastUsedTab(layout, kind) ?? nextNumberedTab(layout, kind);
}

/**
 * The tab a new tab of `kind` is: a numbered kind's next, or a one-tab
 * kind's own, which may be open already. What `openNewTab` and
 * `choosePlaceholder` show.
 */
export function newTabOf(layout: SidePanelLayout, kind: string): TabId {
  return isNumberedKind(kind) ? nextNumberedTab(layout, kind) : kind;
}

/** Where a group sits in its split, which names its tab list. */
export function groupPosition(layout: SidePanelLayout, groupId: GroupId): GroupPosition {
  const place = parentOf(layout.root, groupId);
  if (!place) return 'only';
  const first = place.index === 0;
  if (place.split.orientation === 'stacked') return first ? 'top' : 'bottom';
  return first ? 'left' : 'right';
}

/** The two-group cap lives here and nowhere else. A group's only tab cannot split from itself. */
export function canSplit(layout: SidePanelLayout, groupId: GroupId, tab: TabId): boolean {
  if (tab === NEW_TAB) return false;
  const groups = groupsOf(layout);
  if (groups.length >= MAX_GROUPS) return false;
  const group = groups.find((candidate) => candidate.id === groupId);
  return group !== undefined && group.tabs.length > 1 && group.tabs.includes(tab);
}

/** The one group beside `groupId`, which a tab's "Move to other group" goes to. Only with two groups. */
export function otherGroup(layout: SidePanelLayout, groupId: GroupId): TabGroupNode | undefined {
  const groups = groupsOf(layout);
  if (groups.length !== 2 || !groups.some((group) => group.id === groupId)) return undefined;
  return groups.find((group) => group.id !== groupId);
}

export type TabMenuItem = 'close' | 'move' | 'split-down' | 'split-right';

/**
 * What a tab's menu offers: Close always; Move to the other group's end when
 * there is one; Split down and Split right while `canSplit` allows. The
 * placeholder is only ever closed, never moved or split.
 */
export function tabMenuItems(layout: SidePanelLayout, groupId: GroupId, tab: TabId): TabMenuItem[] {
  if (tab === NEW_TAB) return ['close'];
  const items: TabMenuItem[] = ['close'];
  if (otherGroup(layout, groupId)) items.push('move');
  if (canSplit(layout, groupId, tab)) items.push('split-down', 'split-right');
  return items;
}

/**
 * Shows `kind` (`tabToOpen`): fronts its tab where it is when it is open, and
 * otherwise adds one to the group a tab of it was last closed in, else the
 * first group, taking the place of a placeholder in front there. A numbered
 * kind fronts the tab of it last used, and makes one only when it has none.
 * Shows the panel.
 */
export function openKind(layout: SidePanelLayout, kind: string): SidePanelLayout {
  return openTab(layout, tabToOpen(layout, kind));
}

/**
 * Makes a new tab of a numbered kind and fronts it: right after the tab of
 * it last used, in that tab's group, or, with none open, where `openKind`
 * would put it. Shows the panel. A one-tab kind is opened as `openKind`
 * opens it, since it has no second tab to make.
 */
export function openNewTab(layout: SidePanelLayout, kind: string): SidePanelLayout {
  if (!isNumberedKind(kind)) return openKind(layout, kind);
  return openTab(layout, nextNumberedTab(layout, kind), lastUsedTab(layout, kind));
}

/** Notes that the person used `tab`, a numbered kind's, so opening its kind fronts it. */
export function noteUsed(layout: SidePanelLayout, tab: TabId): SidePanelLayout {
  return groupOfTab(layout, tab) ? fronted(layout, tab) : layout;
}

export function bringToFront(
  layout: SidePanelLayout,
  groupId: GroupId,
  tab: TabId,
): SidePanelLayout {
  const group = findGroup(layout, groupId);
  if (!group?.tabs.includes(tab)) return layout;
  if (group.active === tab && !hiddenByMaximize(layout, groupId)) return layout;
  return fronted(reveal(withGroup(layout, { ...group, active: tab }), groupId), tab);
}

/**
 * Closes a tab, handing the front to the tab before it, else the one after.
 * A group left empty goes, and the other fills the panel; the last group left
 * empty stays, and the panel hides.
 */
export function closeTab(layout: SidePanelLayout, groupId: GroupId, tab: TabId): SidePanelLayout {
  const group = findGroup(layout, groupId);
  if (!group?.tabs.includes(tab)) return layout;
  const left = withoutTab(group, tab);
  if (left.tabs.length === 0) return withoutGroup(layout, groupId, [tab]);
  const lastGroupOf =
    tab === NEW_TAB ? layout.lastGroupOf : { ...layout.lastGroupOf, [kindOfTab(tab)]: groupId };
  return {
    ...withGroup(layout, left),
    lastGroupOf,
    lastTabOf: forgetTabs(layout.lastTabOf, [tab]),
  };
}

/** Closes every tab in the group. */
export function closeGroup(layout: SidePanelLayout, groupId: GroupId): SidePanelLayout {
  const group = findGroup(layout, groupId);
  if (!group || group.tabs.length === 0) return layout;
  return withoutGroup(layout, groupId, group.tabs);
}

/**
 * Moves an open tab to `index` in a group, counted after the tab has left
 * its place, and fronts it there. A group it leaves empty goes. The
 * placeholder does not move: it is only ever where the person opened it.
 */
export function moveTab(
  layout: SidePanelLayout,
  tab: TabId,
  toGroupId: GroupId,
  index: number,
): SidePanelLayout {
  if (tab === NEW_TAB) return layout;
  const from = groupOfTab(layout, tab);
  const to = findGroup(layout, toGroupId);
  if (!from || !to) return layout;
  if (from.id === to.id) {
    const tabs = insertAt(withoutTab(from, tab).tabs, index, tab);
    const unchanged = from.active === tab && tabs.every((t, i) => t === from.tabs[i]);
    if (unchanged && !hiddenByMaximize(layout, to.id)) return layout;
    return fronted(reveal(withGroup(layout, { ...from, tabs, active: tab }), to.id), tab);
  }
  const arrived = withGroup(layout, { ...to, tabs: insertAt(to.tabs, index, tab), active: tab });
  const left = withoutTab(from, tab);
  const departed =
    left.tabs.length === 0 ? withoutGroup(arrived, from.id, []) : withGroup(arrived, left);
  return fronted(reveal(departed, to.id), tab);
}

/** Takes `tab` out of its group into a new group on the side of `edge`. */
export function splitWithTab(
  layout: SidePanelLayout,
  groupId: GroupId,
  tab: TabId,
  edge: Edge,
): SidePanelLayout {
  const group = findGroup(layout, groupId);
  if (!group || !canSplit(layout, groupId, tab)) return layout;
  const kept = withoutTab(group, tab);
  const taken = new Set(groupsOf(layout).map((each) => each.id));
  const added: TabGroupNode = { type: 'group', id: firstFreeId(taken), tabs: [tab], active: tab };
  const split: SplitNode = {
    type: 'split',
    orientation: edge === 'top' || edge === 'bottom' ? 'stacked' : 'side-by-side',
    children: edge === 'top' || edge === 'left' ? [added, kept] : [kept, added],
  };
  return fronted({ ...layout, root: replaceGroup(layout.root, groupId, split) }, tab);
}

/** Lets a group fill the panel, hiding the other without closing it; again, restores the split. */
export function toggleMaximize(layout: SidePanelLayout, groupId: GroupId): SidePanelLayout {
  const groups = groupsOf(layout);
  if (groups.length < 2 || !groups.some((group) => group.id === groupId)) return layout;
  return { ...layout, maximized: layout.maximized === groupId ? null : groupId };
}

/** Fronts the group's placeholder, adding it at the end if the group has none, and shows the panel. */
export function addPlaceholder(layout: SidePanelLayout, groupId: GroupId): SidePanelLayout {
  const group = findGroup(layout, groupId);
  if (!group) return layout;
  if (group.active === NEW_TAB && layout.visible && !hiddenByMaximize(layout, groupId)) {
    return layout;
  }
  const tabs = group.tabs.includes(NEW_TAB) ? group.tabs : [...group.tabs, NEW_TAB];
  return show(reveal(withGroup(layout, { ...group, tabs, active: NEW_TAB }), groupId));
}

/**
 * Turns the group's placeholder into a tab of `kind`, in place. A numbered
 * kind always makes a new tab there. A one-tab kind that is open already is
 * fronted where it is instead, and the placeholder closes.
 */
export function choosePlaceholder(
  layout: SidePanelLayout,
  groupId: GroupId,
  kind: string,
): SidePanelLayout {
  const group = findGroup(layout, groupId);
  if (!group?.tabs.includes(NEW_TAB)) return layout;
  const chosen = newTabOf(layout, kind);
  if (groupOfTab(layout, chosen)) return closeTab(openKind(layout, kind), groupId, NEW_TAB);
  const tabs = group.tabs.map((tab) => (tab === NEW_TAB ? chosen : tab));
  return fronted(
    show(reveal(withGroup(layout, { ...group, tabs, active: chosen }), groupId)),
    chosen,
  );
}

/** Shows or hides the panel, keeping its tabs. Showing a panel with no tabs opens the placeholder. */
export function setVisible(layout: SidePanelLayout, visible: boolean): SidePanelLayout {
  const groups = groupsOf(layout);
  if (visible && groups.every((group) => group.tabs.length === 0)) {
    return addPlaceholder(layout, groups[0].id);
  }
  return layout.visible === visible ? layout : { ...layout, visible };
}

/**
 * A kind's shortcut hides the panel while a tab of that kind is in front on
 * screen, and opens the kind otherwise (`openKind`).
 */
export function pressShortcut(layout: SidePanelLayout, kind: string): SidePanelLayout {
  return isKindInFront(layout, kind) ? setVisible(layout, false) : openKind(layout, kind);
}

/** The lowest group id not taken: what a new group is called, here and in a repaired layout. */
export function firstFreeId(taken: ReadonlySet<GroupId>): GroupId {
  let n = 1;
  while (taken.has(`g${n}`)) n += 1;
  return `g${n}`;
}

function emptyGroup(id: GroupId): TabGroupNode {
  return { type: 'group', id, tabs: [], active: null };
}

function findGroup(layout: SidePanelLayout, groupId: GroupId): TabGroupNode | undefined {
  return groupsOf(layout).find((group) => group.id === groupId);
}

function show(layout: SidePanelLayout): SidePanelLayout {
  return layout.visible ? layout : { ...layout, visible: true };
}

/**
 * Shows `tab`: fronts it where it is when it is open; otherwise adds it
 * right after `beside`, when that is open, or else to the group a tab of its
 * kind was last closed in, else the first group, taking the place of a
 * placeholder in front there. Shows the panel.
 */
function openTab(layout: SidePanelLayout, tab: TabId, beside?: TabId): SidePanelLayout {
  const open = groupOfTab(layout, tab);
  if (open) return show(bringToFront(layout, open.id, tab));
  const besideGroup = beside === undefined ? undefined : groupOfTab(layout, beside);
  if (besideGroup && beside !== undefined) {
    const tabs = insertAt(besideGroup.tabs, besideGroup.tabs.indexOf(beside) + 1, tab);
    return added(layout, { ...besideGroup, tabs, active: tab }, tab);
  }
  const groups = groupsOf(layout);
  const target =
    groups.find((group) => group.id === layout.lastGroupOf[kindOfTab(tab)]) ?? groups[0];
  const tabs =
    target.active === NEW_TAB
      ? target.tabs.map((each) => (each === NEW_TAB ? tab : each))
      : [...target.tabs, tab];
  return added(layout, { ...target, tabs, active: tab }, tab);
}

/** The layout with `group` changed to hold `tab` in front, shown. */
function added(layout: SidePanelLayout, group: TabGroupNode, tab: TabId): SidePanelLayout {
  return fronted(show(reveal(withGroup(layout, group), group.id)), tab);
}

/** Remembers `tab` as its kind's last used, when it is a numbered kind's. */
function fronted(layout: SidePanelLayout, tab: TabId): SidePanelLayout {
  if (tabNumber(tab) === undefined) return layout;
  const kind = kindOfTab(tab);
  if (layout.lastTabOf[kind] === tab) return layout;
  return { ...layout, lastTabOf: { ...layout.lastTabOf, [kind]: tab } };
}

/** `lastTabOf` without the entries naming any of `tabs`. */
function forgetTabs(
  lastTabOf: Record<string, TabId>,
  tabs: readonly TabId[],
): Record<string, TabId> {
  if (!Object.values(lastTabOf).some((tab) => tabs.includes(tab))) return lastTabOf;
  return Object.fromEntries(Object.entries(lastTabOf).filter(([, tab]) => !tabs.includes(tab)));
}

function hiddenByMaximize(layout: SidePanelLayout, groupId: GroupId): boolean {
  return layout.maximized !== null && layout.maximized !== groupId;
}

/** Restores the split when `groupId` is the group Maximize hides. */
function reveal(layout: SidePanelLayout, groupId: GroupId): SidePanelLayout {
  return hiddenByMaximize(layout, groupId) ? { ...layout, maximized: null } : layout;
}

/** The group without `tab`, its front handed to the tab before it, else the one after. */
function withoutTab(group: TabGroupNode, tab: TabId): TabGroupNode {
  const index = group.tabs.indexOf(tab);
  const tabs = group.tabs.filter((candidate) => candidate !== tab);
  if (group.active !== tab) return { ...group, tabs };
  return { ...group, tabs, active: tabs[index - 1] ?? tabs[index] ?? null };
}

function insertAt(tabs: TabId[], index: number, tab: TabId): TabId[] {
  const at = Math.max(0, Math.min(index, tabs.length));
  return [...tabs.slice(0, at), tab, ...tabs.slice(at)];
}

function withGroup(layout: SidePanelLayout, group: TabGroupNode): SidePanelLayout {
  return { ...layout, root: replaceGroup(layout.root, group.id, group) };
}

function replaceGroup(node: LayoutNode, groupId: GroupId, replacement: LayoutNode): LayoutNode {
  if (node.type === 'group') return node.id === groupId ? replacement : node;
  return {
    ...node,
    children: node.children.map((child) => replaceGroup(child, groupId, replacement)),
  };
}

/**
 * Removes a group, and everything `lastGroupOf` remembers of it, so a later
 * group reusing the id inherits nothing. The kinds of the tabs `closed` with
 * it forget where they were closed before, too: the group they were last
 * closed in is gone, so they open in the first group, not in one they left
 * long ago. A tab `closed` is no longer its kind's last used. A split left
 * with one child becomes that child. The last group stays, emptied, under
 * its own id, and the panel hides.
 */
function withoutGroup(
  layout: SidePanelLayout,
  groupId: GroupId,
  closed: readonly TabId[],
): SidePanelLayout {
  const closedKinds = new Set(closed.map(kindOfTab));
  const lastGroupOf = Object.fromEntries(
    Object.entries(layout.lastGroupOf).filter(
      ([kind, id]) => id !== groupId && !closedKinds.has(kind),
    ),
  );
  const lastTabOf = forgetTabs(layout.lastTabOf, closed);
  const root = removeGroup(layout.root, groupId);
  if (root === null) {
    return {
      ...layout,
      visible: false,
      root: emptyGroup(groupId),
      maximized: null,
      lastGroupOf,
      lastTabOf,
    };
  }
  const next = { ...layout, root, lastGroupOf, lastTabOf };
  const groups = groupsOf(next);
  const keepsMaximized = groups.length > 1 && groups.some((group) => group.id === layout.maximized);
  return keepsMaximized ? next : { ...next, maximized: null };
}

function removeGroup(node: LayoutNode, groupId: GroupId): LayoutNode | null {
  if (node.type === 'group') return node.id === groupId ? null : node;
  const children = node.children
    .map((child) => removeGroup(child, groupId))
    .filter((child): child is LayoutNode => child !== null);
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  return { ...node, children };
}

function parentOf(
  node: LayoutNode,
  groupId: GroupId,
): { split: SplitNode; index: number } | undefined {
  if (node.type === 'group') return undefined;
  const index = node.children.findIndex((child) => child.type === 'group' && child.id === groupId);
  if (index !== -1) return { split: node, index };
  for (const child of node.children) {
    const found = parentOf(child, groupId);
    if (found) return found;
  }
  return undefined;
}
