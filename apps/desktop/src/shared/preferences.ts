import type { AttentionRecord } from './attention';
import { DEFAULT_BROWSER_SEARCH_ENGINE } from './browser';
import type { BrowserAppearance, BrowserSearchEngine, LinkTarget } from './browser';
import { DEFAULT_BROWSER_ZOOM } from './browserTools';
import { DEFAULT_BROWSER_VIEWPORT } from './browserViewport';
import type { BrowserViewport } from './browserViewport';
import { DEFAULT_BROWSER_PROFILE_ID } from './browserProfiles';
import type { BrowserProfile } from './browserProfiles';
import { DEFAULT_WORKTREE_CLEANUP_RULES } from './worktreeCleanup';
import type { WorktreeCleanupRules } from './worktreeCleanup';
import { DEFAULT_SNOOZE_PRESETS } from './snooze';
import type { SnoozePresetSetting } from './snooze';

/**
 * Preferences main itself has to read. The renderer's settings live in
 * localStorage, which main cannot see, and main is what runs the sweeper.
 */
export interface Preferences {
  /** Days idle before a session settles on its own. 0 turns auto-settle off. */
  autoSettleDays: number;
  /** The person has been told what auto-settle does. Once per install, not once per window. */
  hasExplainedAutoSettle: boolean;
  /**
   * Sessions auto-settle moved that the person has not yet been told about.
   * Held until they acknowledge, so an explanation that fires while no window
   * is open (or the app quits first) is still given on the next look.
   */
  pendingAutoSettle: string[];
  /** When a session's worktree is removed on its own. Every rule is off by default. */
  worktreeCleanup: WorktreeCleanupRules;
  /** The choices in every window's Snooze menu, in the order the person put them. Up to 8; may be empty. */
  snoozePresets: SnoozePresetSetting[];
  /** A session that stops on a usage limit snoozes itself until the limit resets. Off by default. */
  snoozeAtUsageLimit: boolean;
  /**
   * Where a link the person clicks in a conversation or a terminal opens: their default browser
   * (the default) or the session's Browser tab. ⌘, Ctrl, Shift, Alt or a middle-click sends it to
   * the default browser either way (`linkTargetFor`).
   */
  linkTarget: LinkTarget;
  /**
   * A page an agent opens with `consola_browser_open` brings its session's Browser tab forward on
   * it, unless the agent passes `open: false`; never with the keyboard. On by default, as t3code's
   * auto-show floating preview. The window reads it as main's push arrives (`revealAgentTab`).
   */
  autoShowBrowser: boolean;
  /**
   * The access mode a new conversation opens in on the machine host: the person's last choice in
   * a conversation's permissions switcher, `approval-required` until they make one. Main sends it
   * with every open; a conversation the host already holds keeps its own.
   */
  conversationRuntimeMode: ConversationRuntimeMode;
  /**
   * The size a new browser tab's page starts at, for the person's tabs and agents' alike: filling
   * the panel (the default), "Responsive" or a device (`shared/browserViewport.ts`). Each tab then
   * keeps its own; any size but the panel's shows the device toolbar.
   */
  browserDefaultViewport: BrowserViewport;
  /**
   * The person's own browser profiles (`browserProfiles.ts`), at most 24. Default and Incognito are
   * built in and never stored.
   */
  browserProfiles: BrowserProfile[];
  /** The profile a new tab opens in: Default or one of the person's, never Incognito. */
  browserDefaultProfileId: string;
  /**
   * Whether agents may use the in-app browser, in every workspace that gives no answer of its own
   * (`Workspace.browserAgentAccess` absent). On by default, as t3code's is.
   */
  agentBrowserAccess: boolean;
  /** What the address bar, and an agent's search, search with when the text is not an address. */
  browserSearchEngine: BrowserSearchEngine;
  /**
   * The Custom engine's search URL, `%s` where the terms go; up to
   * `BROWSER_CUSTOM_SEARCH_URL_MAX_LENGTH` characters. Kept when the person switches to another
   * engine, so switching back restores it.
   */
  browserCustomSearchUrl: string;
  /**
   * The zoom a new browser tab opens at, one of `BROWSER_ZOOM_LEVELS` (1 is 100%). Each tab then
   * keeps its own, so a change reaches only tabs opened after it.
   */
  browserDefaultZoom: number;
  /**
   * The colour scheme a new browser tab's pages are told to prefer. Each tab keeps the one it
   * opened with, so a change reaches only tabs opened after it.
   */
  browserDefaultAppearance: BrowserAppearance;
  /**
   * The zoom level every Consola window is at (0 is 100%), as View › Zoom In last left them; null
   * until it did, when each window starts at the level Chromium kept for it (`appZoom.ts`).
   */
  appZoomLevel: number | null;
}

/**
 * A conversation's access mode, as the host's wire names it (`@consola/conversation`'s
 * `RuntimeMode`, which main's build does not load; the renderer's bridge takes the wire's, so a
 * mode the wire gains fails its typecheck here).
 */
export type ConversationRuntimeMode =
  | 'approval-required'
  | 'auto-accept-edits'
  | 'auto'
  | 'full-access';

/** Every access mode, for validating what main reads or is sent. */
export const CONVERSATION_RUNTIME_MODES: readonly ConversationRuntimeMode[] = [
  'approval-required',
  'auto-accept-edits',
  'auto',
  'full-access',
];

export function isConversationRuntimeMode(value: unknown): value is ConversationRuntimeMode {
  return CONVERSATION_RUNTIME_MODES.some((mode) => mode === value);
}

/** Every place a clicked link can open, for validating what main reads or is sent. */
export const LINK_TARGETS: readonly LinkTarget[] = ['system', 'consola'];

export function isLinkTarget(value: unknown): value is LinkTarget {
  return LINK_TARGETS.some((target) => target === value);
}

/** On by default: old work leaves the list by itself, and says so the first time. */
export const DEFAULT_AUTO_SETTLE_DAYS = 7;

/** The thresholds offered in the UI. 0 is off. */
export const AUTO_SETTLE_CHOICES = [0, 1, 3, 7, 14, 30] as const;

export const DEFAULT_PREFERENCES: Preferences = {
  autoSettleDays: DEFAULT_AUTO_SETTLE_DAYS,
  hasExplainedAutoSettle: false,
  pendingAutoSettle: [],
  worktreeCleanup: DEFAULT_WORKTREE_CLEANUP_RULES,
  snoozePresets: [...DEFAULT_SNOOZE_PRESETS],
  snoozeAtUsageLimit: false,
  linkTarget: 'system',
  autoShowBrowser: true,
  conversationRuntimeMode: 'approval-required',
  browserDefaultViewport: DEFAULT_BROWSER_VIEWPORT,
  browserProfiles: [],
  browserDefaultProfileId: DEFAULT_BROWSER_PROFILE_ID,
  agentBrowserAccess: true,
  browserSearchEngine: DEFAULT_BROWSER_SEARCH_ENGINE,
  browserCustomSearchUrl: '',
  browserDefaultZoom: DEFAULT_BROWSER_ZOOM,
  browserDefaultAppearance: 'system',
  appZoomLevel: null,
};

/**
 * What a manual settle did. `settled` is main's answer from the derivation, not
 * a hope: a session an open run holds never reads settled, whatever was written.
 * When it did not move the row nothing was kept, so there is nothing to undo.
 */
export interface SettleResult {
  settled: boolean;
  memento: SettleMemento;
  /**
   * Sessions the settle deleted instead of shelving, because they never got
   * a message (`EmptySessionReaper`). They are left out of `memento`: no Undo
   * brings a deleted session back.
   */
  removed?: string[];
}

/** What undoing a settle (or un-settle) restores: each session's ledger entry as it was, null for none. */
export type SettleMemento = Record<string /* sessionId */, AttentionRecord | null>;

/** Why one session of a batch was not acted on, in words a toast can show. */
export interface Refusal {
  sessionId: string;
  /** A stable code (`child`, `in-use`, `too-soon`, `not-snoozed`…), for callers that branch. */
  reason: string;
  message: string;
}

/**
 * What acting on several sessions at once did. One write, one memento, so one
 * Undo puts every session back. `applied` lists the sessions asked for that
 * were acted on; members carried along with a conductor are in the memento only.
 */
export interface BatchResult {
  applied: string[];
  refused: Refusal[];
  memento: SettleMemento;
}

/** A batch settle, and what it deleted instead of shelving, as `SettleResult.removed`. */
export interface SettleBatchResult extends BatchResult {
  removed?: string[];
}

/** A batch snooze, and the one time every applied session comes back at; null when they differ. */
export interface SnoozeBatchResult extends BatchResult {
  until: number | null;
}
