/**
 * The kinds of tab the side panel can hold. This is the one list of them: the
 * session header's shortcuts, the "+" list, the command palette and the layout
 * all read it, and its order is canonical, so wherever kinds are listed they
 * are listed in this order. Adding a kind is adding its id to `TabKindId` and
 * its entry to `TAB_KINDS`.
 *
 * What a kind can show depends on the session it is for, which each kind reads
 * from `TabFacts`. Nothing here looks at the layout: whether a tab is in front
 * is the caller's to work out, from `isInFront` and `visibleGroups`, and
 * `bodyFor` takes the answer.
 *
 * No components and no stores, so the node test environment can import it.
 */
import {
  Diff,
  FolderTree,
  GitPullRequest,
  Globe,
  MessagesSquare,
  TerminalSquare,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { CheckoutInfo } from '../../shared/sessionCheckout';
import type { WorkItemRef } from '../../shared/workItems';
import { checkoutPathForSession } from '../../shared/workspace';
import type { Session, Workspace } from '../../shared/workspace';
import { BROWSER_SHORTCUT_LABEL, FILES_SHORTCUT_LABEL, isMac } from '../utils/platform';
import { SHELL_SHORTCUT_LABEL } from '../utils/shellShortcut';
import { kindOfTab, tabNumber } from './tabIds';

export type TabKindId =
  | 'changes'
  | 'files'
  | 'terminal'
  | 'browser'
  | 'pull-request'
  | 'side-chats';

export interface TabFacts {
  workspace: Workspace;
  session: Session;
  /** checkoutPathForSession(workspace, session); undefined while the worktree is removed. */
  checkoutPath: string | undefined;
  /** What git says the checkout is; undefined until it has been read. */
  checkout: CheckoutInfo | undefined;
  /**
   * The pull request found from the checkout's branch, while the checkout is
   * still on it: only for an unlinked session, since a link always wins.
   */
  foundPullRequest?: WorkItemRef;
}

export type Availability = { available: true } | { available: false; reason: string };

export interface TabKind {
  id: TabKindId;
  /** One uppercase letter, unique: the kind's key in the "+" list. */
  key: string;
  icon: LucideIcon;
  /** Shown beside the title in tooltips, when the kind has a chord. */
  chord?: string;
  /** The same chord in `aria-keyshortcuts` form, for assistive tech. Set exactly when `chord` is. */
  keyshortcuts?: string;
  title(facts: TabFacts): string;
  /** The tab bar's label, when it is shorter than the title. */
  tabTitle?(facts: TabFacts): string;
  availability(facts: TabFacts): Availability;
  /** 'keep': stays mounted behind another tab in a visible group. 'front': mounted only while in front. */
  mount: 'keep' | 'front';
  /**
   * How many of its tabs a session's side panel holds. 'one': at most one,
   * whose id is the kind's own. 'numbered': any number, each `<kind>:<n>`
   * (`tabIds.ts`), titled by its number after the first: Terminal, Terminal
   * 2, Terminal 3. A kind moves from one to the other by this field alone:
   * the layout, its repair, the tab bar and the views read it, never an id.
   */
  tabs: 'one' | 'numbered';
}

const REMOVED_WORKTREE =
  'This session’s worktree was removed. It is rebuilt when the session next starts.';
const NOT_A_REPOSITORY = 'This folder is not a git repository.';
const NO_FOLDER = 'This session has no folder.';
const NOT_LINKED = 'This session is not linked to a pull request or issue.';
const NO_ACCOUNT = 'This workspace has no account to read it with. Add one in Workspace settings.';
const NOT_A_CONVERSATION =
  'Side chats belong to a conversation, and this session runs in a terminal.';

const unavailable = (reason: string): Availability => ({ available: false, reason });

/** The Pull request kind's title: the session's item, or the kind's own name without one. */
function workItemTitle(item: WorkItemRef | undefined): string {
  if (!item) return 'Pull request';
  return `${item.type === 'pr' ? 'Pull request' : 'Issue'} #${item.number}`;
}

/** The item the Pull request kind shows: the linked one, else one found from the branch. */
export function sessionItemOf(facts: TabFacts): WorkItemRef | undefined {
  return facts.session.workItem ?? facts.foundPullRequest;
}

/**
 * For a kind that shows the session's folder: available whenever there is
 * one. `checkoutPath` is undefined while the worktree is removed, and also
 * for a session with no folder of its own whose workspace has no scope left
 * to fall back to, so a view never has to assume it.
 */
function folderAvailability(facts: TabFacts): Availability {
  if (facts.session.removedWorktree) return unavailable(REMOVED_WORKTREE);
  if (facts.checkoutPath === undefined) return unavailable(NO_FOLDER);
  return { available: true };
}

export const TAB_KINDS: readonly TabKind[] = [
  {
    id: 'changes',
    key: 'D',
    icon: Diff,
    title: () => 'Changes',
    // While the checkout is unread it is offered: `GitReviewPanel` says
    // "Not a git repository" itself if that turns out to be the answer.
    availability: (facts) => {
      if (facts.session.removedWorktree) return unavailable(REMOVED_WORKTREE);
      if (facts.checkout?.kind === 'none') return unavailable(NOT_A_REPOSITORY);
      return { available: true };
    },
    mount: 'keep',
    tabs: 'one',
  },
  {
    id: 'files',
    key: 'F',
    icon: FolderTree,
    chord: FILES_SHORTCUT_LABEL,
    keyshortcuts: isMac ? 'Meta+Shift+E' : 'Control+Shift+E',
    title: () => 'Files',
    availability: folderAvailability,
    mount: 'keep',
    tabs: 'one',
  },
  {
    // The session's shells, each a tab of its own, in its checkout. A view
    // attaching spawns its tab's shell, and main rebuilds a removed worktree
    // first, so a view mounts only in front, in a group on screen, while
    // there is a folder: a tab behind another, in a hidden panel, in a group
    // Maximize hides, or for a removed worktree starts nothing. Hiding or
    // moving a tab tears down only its view, and its screen comes back with
    // it; closing the tab ends its shell (`closeTabs.ts`).
    id: 'terminal',
    key: 'T',
    icon: TerminalSquare,
    chord: SHELL_SHORTCUT_LABEL,
    keyshortcuts: 'Control+`',
    title: () => 'Terminal',
    availability: folderAvailability,
    mount: 'front',
    tabs: 'numbered',
  },
  {
    // The session's in-app browser. It holds no page: pages live in
    // `BrowserHost`, and its view only claims the slot a page is drawn over,
    // clearing the agent's dot as it does. So the view mounts only in front,
    // in a group on screen: a tab behind another, in a hidden panel or in a
    // group Maximize hides claims nothing, and its page hides. Its tabs
    // belong to the session and its logins to the workspace, so it reads no
    // checkout and applies to every session.
    id: 'browser',
    key: 'B',
    icon: Globe,
    chord: BROWSER_SHORTCUT_LABEL,
    keyshortcuts: isMac ? 'Meta+Shift+L' : 'Control+Shift+L',
    title: () => 'Browser',
    availability: () => ({ available: true }),
    mount: 'front',
    tabs: 'one',
  },
  {
    // The session's linked pull request or issue, else the pull request
    // found from its branch. It reads the item, never the checkout, so it
    // needs no folder.
    id: 'pull-request',
    key: 'P',
    icon: GitPullRequest,
    title: (facts) => workItemTitle(sessionItemOf(facts)),
    tabTitle: (facts) => {
      const item = sessionItemOf(facts);
      if (!item) return workItemTitle(item);
      return item.type === 'pr' ? `#${item.number}` : 'Issue';
    },
    // The item is read as the workspace's account, as the Inbox reads it, so
    // a link or a found pull request is not enough without one.
    availability: (facts) => {
      if (!sessionItemOf(facts)) return unavailable(NOT_LINKED);
      if (!facts.workspace.provider) return unavailable(NO_ACCOUNT);
      return { available: true };
    },
    mount: 'keep',
    tabs: 'one',
  },
  {
    // The session's side chats (CON-262), which `/side` and `/btw` start in its conversation:
    // every one in one tab, as tabs of their own inside it (a kind appears at most once). Only a
    // conversation on the machine host has them: a terminal session's CLI has none.
    id: 'side-chats',
    key: 'S',
    icon: MessagesSquare,
    title: () => 'Side chats',
    availability: (facts) =>
      facts.session.onMachineHost === true ? { available: true } : unavailable(NOT_A_CONVERSATION),
    mount: 'keep',
    tabs: 'one',
  },
];

export const TAB_KIND_IDS: readonly TabKindId[] = TAB_KINDS.map((kind) => kind.id);

/** The kind with this id, or undefined for one this build does not list. */
export function tabKind(id: string): TabKind | undefined {
  return TAB_KINDS.find((kind) => kind.id === id);
}

export function isTabKindId(id: string): id is TabKindId {
  return tabKind(id) !== undefined;
}

/** The kinds whose tabs are numbered, which a session's side panel can hold many of. */
export const NUMBERED_KIND_IDS: readonly TabKindId[] = TAB_KINDS.filter(
  (kind) => kind.tabs === 'numbered',
).map((kind) => kind.id);

/** Whether `kind` is a kind this build lists whose tabs are numbered. */
export function isNumberedKind(kind: string): boolean {
  return tabKind(kind)?.tabs === 'numbered';
}

/**
 * The kind a tab id is a tab of, or undefined for an id this build cannot
 * show: an unknown kind, a numbered kind's bare id, a one-tab kind's
 * numbered one, or the placeholder.
 */
export function tabKindOf(tab: string): TabKind | undefined {
  const kind = tabKind(kindOfTab(tab));
  if (!kind) return undefined;
  if (kind.tabs === 'numbered') return tabNumber(tab) !== undefined ? kind : undefined;
  return tab === kind.id ? kind : undefined;
}

/**
 * The id main keeps a Terminal tab's shell by, the tab's number
 * (`terminal:2` is `'2'`), or undefined for any other tab.
 */
export function terminalIdOf(tab: string): string | undefined {
  if (kindOfTab(tab) !== 'terminal') return undefined;
  const n = tabNumber(tab);
  return n === undefined ? undefined : String(n);
}

/** A tab's title: its kind's, and after the first of a numbered kind, its number. */
export function titleOfTab(kind: TabKind, tab: string, facts: TabFacts): string {
  return numbered(kind.title(facts), tab);
}

/** A tab's label in the tab bar: its kind's short title, numbered as `titleOfTab` is. */
export function barLabelOfTab(kind: TabKind, tab: string, facts: TabFacts): string {
  return numbered(kind.tabTitle?.(facts) ?? kind.title(facts), tab);
}

function numbered(title: string, tab: string): string {
  const n = tabNumber(tab);
  return n === undefined || n === 1 ? title : `${title} ${n}`;
}

/** `found`: the pull request found from the checkout's branch, kept only for an unlinked session. */
export function tabFactsFor(
  workspace: Workspace,
  session: Session,
  checkout: CheckoutInfo | undefined,
  found?: WorkItemRef,
): TabFacts {
  return {
    workspace,
    session,
    checkoutPath: checkoutPathForSession(workspace, session),
    checkout,
    foundPullRequest: session.workItem ? undefined : found,
  };
}

/**
 * What a tab's slot renders. A kind that mounts only in front renders nothing
 * behind, whatever it would say. Otherwise an unavailable kind says why in
 * front and renders nothing behind, and an available one renders its view.
 * This is the gate a view's own effects sit behind: a view that is not
 * rendered starts nothing.
 */
export function bodyFor(
  kind: TabKind,
  facts: TabFacts,
  inFront: boolean,
): 'view' | 'unavailable' | 'none' {
  if (!inFront && kind.mount === 'front') return 'none';
  if (!kind.availability(facts).available) return inFront ? 'unavailable' : 'none';
  return 'view';
}

/**
 * Whether pressing a kind's shortcut, its header button or its chord, does
 * anything. A kind in front on screen always does, even one that does not
 * apply to the session, because pressing it only hides the side panel.
 * Otherwise it does only while the kind applies. The header button is
 * dimmed exactly while this is false, so the button and the chord agree.
 */
export function shortcutActs(kind: TabKind, facts: TabFacts, inFront: boolean): boolean {
  return inFront || kind.availability(facts).available;
}

/** The "+" list: the available kinds, then the unavailable ones, each in registry order. */
export function newTabOptions(
  facts: TabFacts,
  kinds: readonly TabKind[] = TAB_KINDS,
): Array<{ kind: TabKind; availability: Availability }> {
  const options = kinds.map((kind) => ({ kind, availability: kind.availability(facts) }));
  return [
    ...options.filter((option) => option.availability.available),
    ...options.filter((option) => !option.availability.available),
  ];
}
