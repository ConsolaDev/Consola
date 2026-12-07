import { create } from 'zustand';
import * as Layout from '../sidePanel/layout';
import type { Edge, GroupId, SidePanelLayout, TabId } from '../sidePanel/layout';
import {
  readLayout,
  readLayouts,
  readPreferences,
  removeLayout,
  removeLayouts,
  SIDE_PANEL_STORAGE_KEY,
  sessionOfLayoutKey,
  writeLayout,
  writePreferences,
} from '../sidePanel/sidePanelStorage';
import type { StoredPreferences } from '../sidePanel/sidePanelStorage';
import { TAB_KIND_IDS, tabKindOf } from '../sidePanel/tabKinds';
import type { TabKindId } from '../sidePanel/tabKinds';
import { rankShortcutKinds, recordUse, sanitizeUsage } from '../sidePanel/usage';
import type { UsageLog } from '../sidePanel/usage';

/**
 * Each session's side panel arrangement, how often the person opens each
 * kind of tab, and whether the arrangements are remembered between launches.
 * Components read this store and call its actions; every change to an
 * arrangement is made by a function of `sidePanel/layout.ts`, most of them
 * wrapped in an action of the same name, and an action that does not apply
 * writes nothing.
 *
 * **Each session has its own layout.** Hiding, opening, closing, splitting or
 * maximizing in one session leaves every other session's panel as it was.
 * Every action that reads or changes an arrangement names its session first,
 * and `layoutOf` reads one. A session nothing was arranged in has no entry:
 * it reads `UNTOUCHED`, the default (hidden, one empty group), which is one
 * frozen object, so a selector over it always gets the same one back. The
 * store never decides which session is meant: there is no current session in
 * here, and callers name the one they act for, even after an await, when the
 * person may have moved to another.
 *
 * What stays the window's: the uses and the header's shortcuts, the remember
 * setting, and whether the info panel shows. Sizes are react-resizable-panels'
 * and live apart, window-wide too.
 *
 * Three things are decided here so that nothing happens without the person:
 *
 * - **Only the person bringing a tab to the front counts, and only it asks
 *   for focus.** `openKind`, `openNewTab`, `pressShortcut`, `bringToFront`
 *   and `choosePlaceholder` share one rule: a use of the tab's kind is
 *   recorded and `focusRequest` set for the tab only when it was not in
 *   front in the session's panel before the action and is after it
 *   (`isInFront`). Uses count by kind, so a session's second terminal counts
 *   as Terminal. A tab already in front mounts nothing new, so a request
 *   then would sit unconsumed until some later mount took it. What the person asked for can land in a session that is
 *   no longer on screen (a side chat the host started after they moved on):
 *   it counts and asks the same, and the request names its session, so only
 *   a view of that session can take it, within `FOCUS_REQUEST_TTL_MS`. A
 *   shell in front in another session never takes the keyboard after a
 *   switch. Restoring layouts at launch, switching sessions and following
 *   another window's write call no action, so a view they mount counts
 *   nothing and finds no request. Nor does `showKind`, which fronts a kind
 *   for something other than the person (a page an agent opened,
 *   `revealAgentTab`): it counts no use and asks for no focus, so the
 *   keyboard stays where the person left it.
 * - **The "+" list asks for focus by the same rule, and counts nothing.**
 *   The placeholder is not a kind, so no use is recorded for it, but when
 *   the person's own action brings it on screen in front where it was not
 *   before, a request is set for `NEW_TAB`: `addPlaceholder` (the "+"
 *   button), `bringToFront` (its tab clicked), and `setVisible(true)` or
 *   `toggleVisible` (the header's toggle, its chord, the palette), whether
 *   showing adds the placeholder or finds it already in front. Showing does
 *   this for the placeholder alone: a kind that comes back on screen with
 *   the panel was already in front of its group, and counts and asks
 *   nothing. Closing, moving, splitting and maximizing ask for neither. A
 *   list that mounts at launch, on a session switch or on the way back from
 *   an overlay meets no action, so it leaves the keyboard where it was, and
 *   the letters typed for the conversation never choose a kind.
 * - **The header's shortcut set is fixed for the run.** `shortcutKinds` is
 *   ranked once, when the stored uses are read, and no action touches it, so
 *   nothing moves under the pointer however the counts change.
 *
 * Whether the person wants the info panel sits here too, beside the layouts
 * rather than in them (`layout.ts` is the side panel's arrangement only), and
 * follows the same remember setting. Whether it is on screen also depends on
 * the room (`infoPanelRoomStore`), which is never written here. Showing or
 * hiding it counts nothing and asks for no focus: the panel never takes the
 * keyboard.
 *
 * A row of the info panel with a place in a tab behind it (the checks line,
 * the pull request's merge card) asks with `reveal`: it opens the kind
 * exactly as `openKind` does, counting and asking for focus by the same
 * rule, and leaves a `revealRequest` the kind's view acts on once.
 *
 * **What is stored** (`sidePanel/sidePanelStorage.ts`). Each window shares
 * localStorage with every other window, and each window shows its own
 * workspace's sessions, so each session's layout has a key of its own. A
 * window writes a session's layout only when it changes, only while
 * remembering, and only for a session of the workspace it shows
 * (`writeLayoutsOnlyFor`): any other session may be on screen in another
 * window, which a copy from here would change behind the person's back.
 * Turning remembering on, here or in another window, writes the layouts of
 * the sessions this window shows, never every layout it holds. The window's
 * preferences have one key, written when they change, and the last window to
 * write them wins. A window follows other windows' writes of layouts and of
 * the remember setting (`followStorage`) without writing them back, so a
 * workspace that moves to another window keeps its sessions' panels. A
 * session's layout goes with the session (`forgetSession`, and
 * `keepSessions` at launch), so the keys do not pile up.
 */

/** How long a focus request waits for its view to mount and take it. */
export const FOCUS_REQUEST_TTL_MS = 5000;

/** What a focus request names: a tab (`terminal:2`), or the placeholder, whose "+" list takes the keyboard. */
export type FocusTarget = TabId;

/** The tab, or the "+" list, the person just asked for in a session, which its view may focus once. */
export interface FocusRequest {
  sessionId: string;
  tab: FocusTarget;
  at: number;
}

/**
 * A place inside a kind's view that the person asked to see (the info
 * panel's checks line asks for the pull request's merge card), for one
 * session. Every ask is a new `seq`, which the view acts on once.
 */
export interface RevealRequest {
  kind: TabKindId;
  sessionId: string;
  /** What the kind's view knows the place as. */
  target: string;
  seq: number;
}

type Preferences = Pick<
  SidePanelState,
  'infoVisible' | 'uses' | 'shortcutKinds' | 'rememberLayout'
>;

export interface SidePanelState {
  /** Each session's layout, for the sessions something was arranged in. Read it with `layoutOf`. */
  layouts: Readonly<Record<string, SidePanelLayout>>;
  /** Whether the info panel shows beside the conversation, in every session. */
  infoVisible: boolean;
  uses: UsageLog;
  /** The header's kinds, worked out once when this window's store is created and never again while it runs. */
  shortcutKinds: readonly TabKindId[];
  rememberLayout: boolean;
  /** Not stored: the last focus request. */
  focusRequest: FocusRequest | null;
  /** Not stored: the last place asked for inside a kind's view. */
  revealRequest: RevealRequest | null;
  /** Fronts the kind's tab, a numbered kind's last used, else makes one (`Layout.openKind`). */
  openKind(sessionId: string, kind: TabKindId): void;
  /** Makes a new tab of a numbered kind beside its last used (`Layout.openNewTab`). */
  openNewTab(sessionId: string, kind: TabKindId): void;
  /** openKind(sessionId, kind), then, with a target, a new request the kind's view acts on once. */
  reveal(sessionId: string, kind: TabKindId, target?: string): void;
  /**
   * Fronts the kind's tab and shows the panel as `openKind` does, for
   * something other than the person: no use is counted and no focus asked
   * for, so nothing takes the keyboard. Only this session's panel changes.
   */
  showKind(sessionId: string, kind: TabKindId): void;
  pressShortcut(sessionId: string, kind: TabKindId): void;
  bringToFront(sessionId: string, groupId: GroupId, tab: TabId): void;
  closeTab(sessionId: string, groupId: GroupId, tab: TabId): void;
  closeGroup(sessionId: string, groupId: GroupId): void;
  moveTab(sessionId: string, tab: TabId, toGroupId: GroupId, index: number): void;
  splitWithTab(sessionId: string, groupId: GroupId, tab: TabId, edge: Edge): void;
  toggleMaximize(sessionId: string, groupId: GroupId): void;
  addPlaceholder(sessionId: string, groupId: GroupId): void;
  choosePlaceholder(sessionId: string, groupId: GroupId, kind: TabKindId): void;
  setVisible(sessionId: string, visible: boolean): void;
  toggleVisible(sessionId: string): void;
  /** The person used `tab` (its view took the keyboard), so opening its kind fronts it. */
  noteUsed(sessionId: string, tab: TabId): void;
  /** The person's own show or hide. The toggles go through `toggleInfoPanel`, which knows what is on screen. */
  setInfoVisible(visible: boolean): void;
  /**
   * Off removes every stored layout and keeps what is on screen; on writes
   * the layouts of the sessions this window shows.
   */
  setRememberLayout(remember: boolean): void;
  /** True once, and clears it, when `tab` was requested for this session within the TTL. */
  takeFocusRequest(sessionId: string, tab: FocusTarget): boolean;
  /** Drops a session's layout, from memory and storage: for a session that no longer exists. */
  forgetSession(sessionId: string): void;
  /** Drops the layout of every session not in `sessionIds`, from memory and storage. */
  keepSessions(sessionIds: ReadonlySet<string>): void;
}

/** What a session nothing was arranged in shows: the default, one object for all of them. */
const UNTOUCHED: SidePanelLayout = frozen(Layout.defaultLayout());

/** A session's layout, or the default for a session with none, or for no session. */
export function layoutOf(
  state: Pick<SidePanelState, 'layouts'>,
  sessionId: string | null,
): SidePanelLayout {
  if (sessionId === null || !Object.hasOwn(state.layouts, sessionId)) return UNTOUCHED;
  return state.layouts[sessionId];
}

/** What `SIDE_PANEL_STORAGE_KEY` is given: the info panel only while remembering. */
export function partializeSidePanel(state: SidePanelState): StoredPreferences {
  const { infoVisible, uses, rememberLayout } = state;
  return rememberLayout ? { infoVisible, uses, rememberLayout } : { uses, rememberLayout };
}

/**
 * Reads the window's preferences from what `SIDE_PANEL_STORAGE_KEY` holds.
 * The profile can come from another build or be junk, so each field is read,
 * repaired or defaulted on its own, and nothing found there throws. The info
 * panel shows unless a remembered profile says it was hidden, so a new
 * install and a profile from before it existed both show it. A `layout`
 * there, the one layout for every session an earlier build wrote, is not
 * read: each session starts hidden once.
 */
export function preferencesFrom(saved: unknown, now: number): Preferences {
  const stored: Record<string, unknown> =
    typeof saved === 'object' && saved !== null && !Array.isArray(saved)
      ? (saved as Record<string, unknown>)
      : {};
  const rememberLayout = typeof stored.rememberLayout === 'boolean' ? stored.rememberLayout : true;
  const uses = sanitizeUsage(stored.uses, TAB_KIND_IDS, now);
  return {
    infoVisible:
      rememberLayout && typeof stored.infoVisible === 'boolean' ? stored.infoVisible : true,
    uses,
    shortcutKinds: rankShortcutKinds(uses, TAB_KIND_IDS, now),
    rememberLayout,
  };
}

/**
 * Whether a session is one of the workspace this window shows. A window
 * writes the layouts of those sessions only: another window may show any
 * other session, and a copy written from here, perhaps one read at launch,
 * would change that window's panel with nothing done there. Until it is told
 * (`writeLayoutsOnlyFor`, at startup), a window writes no layout.
 */
let ownSession: (sessionId: string) => boolean = () => false;

/**
 * Says which sessions' layouts this window writes: `hydrateWorkspaceStore`
 * gives the sessions of the workspace on screen (`sessionShownHere`), which
 * this module cannot read itself, since those stores lead back to it.
 */
export function writeLayoutsOnlyFor(isOwnSession: (sessionId: string) => boolean): void {
  ownSession = isOwnSession;
}

/**
 * Writes the layout of every session in `layouts` this window shows: what
 * turning remembering on writes, here or in another window, since turning it
 * off removed them. Never another window's sessions.
 */
function writeOwnLayouts(layouts: SidePanelState['layouts']): void {
  for (const [sessionId, arranged] of Object.entries(layouts)) {
    if (ownSession(sessionId)) writeLayout(sessionId, arranged);
  }
}

export const useSidePanelStore = create<SidePanelState>()((set, get) => {
  const savePreferences = () => writePreferences(partializeSidePanel(get()));
  const saveLayout = (sessionId: string, layout: SidePanelLayout) => {
    if (get().rememberLayout && ownSession(sessionId)) writeLayout(sessionId, layout);
  };
  const withLayout = (sessionId: string, layout: SidePanelLayout) => ({
    ...get().layouts,
    [sessionId]: layout,
  });
  /** Applies a change to a session's arrangement, and writes nothing when it did not apply. */
  const arrange = (sessionId: string, next: SidePanelLayout) => {
    if (next === layoutOf(get(), sessionId)) return;
    set({ layouts: withLayout(sessionId, next) });
    saveLayout(sessionId, next);
  };
  /**
   * The person asked for `target`, a tab or the "+" list, in a session. Only
   * when that brings it on screen in front there is its view asked to take
   * focus, and a use of its kind counted (the placeholder is not a kind, so
   * it counts nothing); otherwise this is any other change to the
   * arrangement.
   */
  const open = (sessionId: string, next: SidePanelLayout, target: FocusTarget) => {
    if (Layout.isInFront(layoutOf(get(), sessionId), target) || !Layout.isInFront(next, target)) {
      arrange(sessionId, next);
      return;
    }
    const now = Date.now();
    const kind = tabKindOf(target)?.id;
    set((state) => ({
      layouts: withLayout(sessionId, next),
      uses: kind ? recordUse(state.uses, kind, now) : state.uses,
      focusRequest: { sessionId, tab: target, at: now },
    }));
    saveLayout(sessionId, next);
    if (kind) savePreferences();
  };
  /**
   * Showing the panel asks on behalf of the "+" list alone: a kind that
   * comes back on screen this way was already its group's front tab, and
   * showing counts and asks nothing for it.
   */
  const show = (sessionId: string, visible: boolean) =>
    open(sessionId, Layout.setVisible(layoutOf(get(), sessionId), visible), Layout.NEW_TAB);
  const layout = (sessionId: string) => layoutOf(get(), sessionId);

  return {
    ...launched(),
    focusRequest: null,
    revealRequest: null,

    openKind: (sessionId, kind) => {
      const current = layout(sessionId);
      open(sessionId, Layout.openKind(current, kind), Layout.tabToOpen(current, kind));
    },
    openNewTab: (sessionId, kind) => {
      const current = layout(sessionId);
      open(sessionId, Layout.openNewTab(current, kind), Layout.newTabOf(current, kind));
    },
    reveal: (sessionId, kind, target) => {
      get().openKind(sessionId, kind);
      if (target === undefined) return;
      set((state) => ({
        revealRequest: { kind, sessionId, target, seq: (state.revealRequest?.seq ?? 0) + 1 },
      }));
    },
    showKind: (sessionId, kind) => arrange(sessionId, Layout.openKind(layout(sessionId), kind)),
    pressShortcut: (sessionId, kind) => {
      const current = layout(sessionId);
      open(sessionId, Layout.pressShortcut(current, kind), Layout.tabToOpen(current, kind));
    },
    bringToFront: (sessionId, groupId, tab) => {
      const next = Layout.bringToFront(layout(sessionId), groupId, tab);
      if (tab === Layout.NEW_TAB || tabKindOf(tab)) open(sessionId, next, tab);
      else arrange(sessionId, next);
    },
    closeTab: (sessionId, groupId, tab) =>
      arrange(sessionId, Layout.closeTab(layout(sessionId), groupId, tab)),
    closeGroup: (sessionId, groupId) =>
      arrange(sessionId, Layout.closeGroup(layout(sessionId), groupId)),
    moveTab: (sessionId, tab, toGroupId, index) =>
      arrange(sessionId, Layout.moveTab(layout(sessionId), tab, toGroupId, index)),
    splitWithTab: (sessionId, groupId, tab, edge) =>
      arrange(sessionId, Layout.splitWithTab(layout(sessionId), groupId, tab, edge)),
    toggleMaximize: (sessionId, groupId) =>
      arrange(sessionId, Layout.toggleMaximize(layout(sessionId), groupId)),
    addPlaceholder: (sessionId, groupId) =>
      open(sessionId, Layout.addPlaceholder(layout(sessionId), groupId), Layout.NEW_TAB),
    choosePlaceholder: (sessionId, groupId, kind) => {
      const current = layout(sessionId);
      open(
        sessionId,
        Layout.choosePlaceholder(current, groupId, kind),
        Layout.newTabOf(current, kind),
      );
    },
    setVisible: show,
    toggleVisible: (sessionId) => show(sessionId, !layout(sessionId).visible),
    noteUsed: (sessionId, tab) => arrange(sessionId, Layout.noteUsed(layout(sessionId), tab)),
    setInfoVisible: (infoVisible) => {
      if (infoVisible === get().infoVisible) return;
      set({ infoVisible });
      savePreferences();
    },
    setRememberLayout: (rememberLayout) => {
      if (rememberLayout === get().rememberLayout) return;
      set({ rememberLayout });
      // The setting first: another window hears of it before the layouts,
      // so it neither drops what it shows nor writes over what comes next.
      savePreferences();
      if (rememberLayout) writeOwnLayouts(get().layouts);
      else removeLayouts(() => true);
    },
    takeFocusRequest: (sessionId, tab) => {
      const request = get().focusRequest;
      if (request?.sessionId !== sessionId || request.tab !== tab) return false;
      set({ focusRequest: null });
      return Date.now() - request.at < FOCUS_REQUEST_TTL_MS;
    },
    forgetSession: (sessionId) => {
      removeLayout(sessionId);
      if (!Object.hasOwn(get().layouts, sessionId)) return;
      const { [sessionId]: _gone, ...rest } = get().layouts;
      set({ layouts: rest });
    },
    keepSessions: (sessionIds) => {
      removeLayouts((sessionId) => !sessionIds.has(sessionId));
      const layouts = get().layouts;
      const kept = Object.entries(layouts).filter(([sessionId]) => sessionIds.has(sessionId));
      if (kept.length < Object.keys(layouts).length) set({ layouts: Object.fromEntries(kept) });
    },
  };
});

/** What a launch reads: the preferences, and each session's layout while remembering. */
function launched(): Preferences & Pick<SidePanelState, 'layouts'> {
  const preferences = preferencesFrom(readPreferences(), Date.now());
  return { ...preferences, layouts: preferences.rememberLayout ? readLayouts() : {} };
}

/**
 * Another window wrote `key`. A session's layout is read again from storage,
 * which holds the latest write by now, and dropped when it is gone; the
 * remember setting is followed. Nothing is written back, except, when
 * remembering comes back on, the layouts of the sessions this window shows
 * (`writeOwnLayouts`): turning it off removed them, and this window is the
 * only one showing them. Uses and whether the info panel shows stay this
 * window's own.
 */
export function followStorage({ key }: { key: string | null }): void {
  const store = useSidePanelStore;
  if (key === SIDE_PANEL_STORAGE_KEY) {
    const { rememberLayout } = preferencesFrom(readPreferences(), Date.now());
    if (rememberLayout === store.getState().rememberLayout) return;
    store.setState({ rememberLayout });
    if (rememberLayout) writeOwnLayouts(store.getState().layouts);
    return;
  }
  const sessionId = sessionOfLayoutKey(key);
  // While not remembering, nothing is shared: a removal then is another
  // window turning remembering off, and what this window shows stays.
  if (sessionId === null || !store.getState().rememberLayout) return;
  const layout = readLayout(sessionId);
  const { layouts } = store.getState();
  if (layout) {
    store.setState({ layouts: { ...layouts, [sessionId]: layout } });
  } else if (Object.hasOwn(layouts, sessionId)) {
    const { [sessionId]: _gone, ...rest } = layouts;
    store.setState({ layouts: rest });
  }
}

if (typeof window !== 'undefined') window.addEventListener('storage', followStorage);

/** `value`, with every object and array in it frozen, so no change can reach it. */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const inner of Object.values(value)) frozen(inner);
    Object.freeze(value);
  }
  return value;
}
