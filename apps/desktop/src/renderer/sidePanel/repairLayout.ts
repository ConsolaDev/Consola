/**
 * Turns whatever storage holds into a layout the functions in `layout.ts` can
 * act on. A profile can come from another build, one that knows a kind this
 * one does not or allowed more groups, or be junk: nothing in it is trusted.
 * What cannot be kept is dropped, what cannot be read at all is the default,
 * and nothing found there throws.
 *
 * Two versions are read. Version 1 named every tab by its kind, one tab per
 * kind; a kind numbered since then (Terminal) reads as its first tab,
 * `terminal:1`. Version 2 names a numbered kind's tabs `<kind>:<n>`, and
 * keeps each of them once; a numbered kind's bare id, or a one-tab kind's
 * numbered one, is dropped there. Every layout comes out as version 2.
 */
import { defaultLayout, firstFreeId, MAX_GROUPS, NEW_TAB } from './layout';
import { kindOfTab, numberedTab, tabNumber } from './tabIds';
import type {
  GroupId,
  LayoutNode,
  SidePanelLayout,
  SplitOrientation,
  TabGroupNode,
  TabId,
} from './layout';

type Stored = Record<string, unknown>;

/**
 * `raw` is what JSON parsing gave back, so it holds no cycles. `knownKinds`
 * are the kinds this build lists, and `numberedKinds` those of them whose
 * tabs are numbered.
 */
export function repairLayout(
  raw: unknown,
  knownKinds: readonly string[],
  numberedKinds: readonly string[] = [],
): SidePanelLayout {
  if (!isRecord(raw) || (raw.version !== 1 && raw.version !== 2)) return defaultLayout();
  const known = new Set(knownKinds);
  const numbered = new Set(numberedKinds);
  const readTab = raw.version === 1 ? fromVersion1(known, numbered) : fromVersion2(known, numbered);

  // Tabs are deduplicated before empty groups go, and empty groups go before
  // the cap, so a group emptied by the repair does not cost a later one its place.
  const opened = new Set<string>();
  const kept: Array<{ stored: Stored; tabs: TabId[] }> = [];
  for (const stored of storedGroups(raw.root)) {
    const tabs = keptTabs(stored.tabs, readTab, opened);
    if (tabs.length > 0) kept.push({ stored, tabs });
    if (kept.length === MAX_GROUPS) break;
  }
  // The root always holds a group, since the layout module acts on the first
  // one. With none left, the panel is the default: hidden, one empty group.
  if (kept.length === 0) return defaultLayout();

  // The ids the kept groups were stored with, first occurrence winning. Only
  // these are what `maximized` and `lastGroupOf` were written about.
  const storedIds = new Set<GroupId>();
  const ownIds = kept.map(({ stored: { id } }) => {
    if (typeof id !== 'string' || id === '' || storedIds.has(id)) return undefined;
    storedIds.add(id);
    return id;
  });
  const taken = new Set(storedIds);
  const groups = kept.map(({ stored, tabs }, index): TabGroupNode => {
    const id = ownIds[index] ?? firstFreeId(taken);
    taken.add(id);
    const read = readTab(stored.active);
    const active = read !== undefined && tabs.includes(read) ? read : tabs[0];
    return { type: 'group', id, tabs, active };
  });

  const root: LayoutNode =
    groups.length === 1
      ? groups[0]
      : { type: 'split', orientation: orientationOf(raw.root), children: groups };
  const maximized =
    groups.length > 1 && typeof raw.maximized === 'string' && storedIds.has(raw.maximized)
      ? raw.maximized
      : null;
  return {
    version: 2,
    visible: raw.visible === true,
    root,
    maximized,
    lastGroupOf: rememberedGroups(raw.lastGroupOf, known, storedIds),
    lastTabOf:
      raw.version === 2 ? rememberedTabs(raw.lastTabOf, numbered, opened) : {},
  };
}

/** What a stored tab is in this build, or undefined when it cannot be kept. */
type TabReader = (stored: unknown) => TabId | undefined;

/** Version 1's tabs are kind ids; a kind that is numbered now reads as its first tab. */
function fromVersion1(known: ReadonlySet<string>, numbered: ReadonlySet<string>): TabReader {
  return (stored) => {
    if (stored === NEW_TAB) return NEW_TAB;
    if (typeof stored !== 'string' || !known.has(stored)) return undefined;
    return numbered.has(stored) ? numberedTab(stored, 1) : stored;
  };
}

/** Version 2's: a one-tab kind's own id, or a numbered kind's `<kind>:<n>`. */
function fromVersion2(known: ReadonlySet<string>, numbered: ReadonlySet<string>): TabReader {
  return (stored) => {
    if (stored === NEW_TAB) return NEW_TAB;
    if (typeof stored !== 'string') return undefined;
    const kind = kindOfTab(stored);
    if (!known.has(kind)) return undefined;
    if (numbered.has(kind)) return tabNumber(stored) === undefined ? undefined : stored;
    return stored === kind ? stored : undefined;
  };
}

/**
 * Every node marked as a group, in document order. It keeps its own stack
 * rather than recursing, because parsing accepts nesting far deeper than a
 * recursive walk can follow.
 */
function* storedGroups(root: unknown): Generator<Stored> {
  const pending: unknown[] = [root];
  while (pending.length > 0) {
    const node = pending.pop();
    if (!isRecord(node)) continue;
    if (node.type === 'group') yield node;
    else if (node.type === 'split' && Array.isArray(node.children)) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        pending.push(node.children[index]);
      }
    }
  }
}

/** The tabs this build can show: each one no earlier group opened, and one placeholder. */
function keptTabs(stored: unknown, readTab: TabReader, opened: Set<string>): TabId[] {
  if (!Array.isArray(stored)) return [];
  const tabs: TabId[] = [];
  for (const each of stored) {
    const tab = readTab(each);
    if (tab === NEW_TAB) {
      if (!tabs.includes(NEW_TAB)) tabs.push(NEW_TAB);
    } else if (tab !== undefined && !opened.has(tab)) {
      opened.add(tab);
      tabs.push(tab);
    }
  }
  return tabs;
}

function orientationOf(root: unknown): SplitOrientation {
  if (isRecord(root) && root.orientation === 'stacked') return 'stacked';
  return 'side-by-side';
}

function rememberedGroups(
  stored: unknown,
  known: ReadonlySet<string>,
  storedIds: ReadonlySet<GroupId>,
): Record<string, GroupId> {
  if (!isRecord(stored)) return {};
  return Object.fromEntries(
    Object.entries(stored).filter(
      (entry): entry is [string, GroupId] =>
        known.has(entry[0]) && typeof entry[1] === 'string' && storedIds.has(entry[1]),
    ),
  );
}

/** Each numbered kind's last used tab, kept only while that tab is in the repaired layout. */
function rememberedTabs(
  stored: unknown,
  numbered: ReadonlySet<string>,
  kept: ReadonlySet<TabId>,
): Record<string, TabId> {
  if (!isRecord(stored)) return {};
  return Object.fromEntries(
    Object.entries(stored).filter(
      (entry): entry is [string, TabId] =>
        numbered.has(entry[0]) &&
        typeof entry[1] === 'string' &&
        kindOfTab(entry[1]) === entry[0] &&
        kept.has(entry[1]),
    ),
  );
}

function isRecord(value: unknown): value is Stored {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
