import { isBrowserAppearance } from '../../shared/browser';
import type { LinkTarget } from '../../shared/browser';
import { isBrowserZoom, normalizeZoom } from '../../shared/browserTools';
import {
  DEFAULT_PREFERENCES,
  isConversationRuntimeMode,
  isLinkTarget,
} from '../../shared/preferences';
import type { Preferences } from '../../shared/preferences';
import { normalizeRules } from '../../shared/worktreeCleanup';
import type { WorktreeCleanupRules } from '../../shared/worktreeCleanup';
import { normalizeSnoozePresets } from '../../shared/snooze';
import type { SnoozePresetSetting } from '../../shared/snooze';
import type { JsonStateFile } from './JsonStateFile';

/**
 * Where links open. A stored `linkTarget` is kept. A file from before it holds the old terminal
 * link rule (`terminalLinks`) instead: only "every link opens in Consola" (`all`) carries over, as
 * Consola; its default (`local`), `never` and anything else open in the default browser.
 */
function readLinkTarget(linkTarget: unknown, terminalLinks: unknown): LinkTarget {
  if (isLinkTarget(linkTarget)) return linkTarget;
  return terminalLinks === 'all' ? 'consola' : DEFAULT_PREFERENCES.linkTarget;
}

/** Chromium shows zoom from 25% to 500%, which is about level -8 to 9; anything past that is no level it kept. */
function isAppZoomLevel(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 10;
}

/** Read stored preferences, falling back per field so one bad value costs only itself. */
export function normalizePreferences(value: unknown): Preferences {
  const row = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  const days = row.autoSettleDays;
  const pending = row.pendingAutoSettle;
  return {
    autoSettleDays:
      typeof days === 'number' && Number.isFinite(days) && days >= 0
        ? days
        : DEFAULT_PREFERENCES.autoSettleDays,
    hasExplainedAutoSettle: row.hasExplainedAutoSettle === true,
    pendingAutoSettle: Array.isArray(pending)
      ? pending.filter((id): id is string => typeof id === 'string')
      : [],
    worktreeCleanup: normalizeRules(row.worktreeCleanup),
    snoozePresets: normalizeSnoozePresets(row.snoozePresets),
    snoozeAtUsageLimit: row.snoozeAtUsageLimit === true,
    linkTarget: readLinkTarget(row.linkTarget, row.terminalLinks),
    conversationRuntimeMode: isConversationRuntimeMode(row.conversationRuntimeMode)
      ? row.conversationRuntimeMode
      : DEFAULT_PREFERENCES.conversationRuntimeMode,
    browserDefaultZoom:
      row.browserDefaultZoom === undefined
        ? DEFAULT_PREFERENCES.browserDefaultZoom
        : normalizeZoom(row.browserDefaultZoom),
    browserDefaultAppearance: isBrowserAppearance(row.browserDefaultAppearance)
      ? row.browserDefaultAppearance
      : DEFAULT_PREFERENCES.browserDefaultAppearance,
    appZoomLevel: isAppZoomLevel(row.appZoomLevel) ? row.appZoomLevel : null,
  };
}

/**
 * Settings main has to read itself, in `preferences.json`.
 *
 * Deliberately a small file of its own rather than a field on `Workspace`, for
 * the same reason as `ViewMemoryService`: nothing here is worth an fsync of the
 * whole workspace list. Loaded non-fatally: a lost file means defaults, and the
 * one-time explanation would simply be given again.
 */
export class PreferencesService {
  private preferences: Preferences = normalizePreferences({});
  private readonly listeners = new Set<(preferences: Preferences) => void>();

  constructor(private readonly file: JsonStateFile<unknown>) {}

  public load(): void {
    try {
      this.preferences = normalizePreferences(this.file.read());
    } catch (error) {
      console.error('Could not read preferences; using defaults.', error);
      this.preferences = normalizePreferences({});
    }
  }

  public get(): Preferences {
    const { worktreeCleanup } = this.preferences;
    return {
      ...this.preferences,
      pendingAutoSettle: [...this.preferences.pendingAutoSettle],
      worktreeCleanup: { ...worktreeCleanup, runFinished: { ...worktreeCleanup.runFinished } },
      snoozePresets: this.preferences.snoozePresets.map((preset) => ({ ...preset })),
    };
  }

  /** The person's Snooze menu, as Settings sent it. Bad entries are dropped one by one, as on load. */
  public setSnoozePresets(presets: unknown): void {
    if (!Array.isArray(presets)) return;
    const next: SnoozePresetSetting[] = normalizeSnoozePresets(presets);
    this.update({ snoozePresets: next });
  }

  /** Whether a session that stops on a usage limit snoozes itself until the reset. */
  public setSnoozeAtUsageLimit(on: boolean): void {
    this.update({ snoozeAtUsageLimit: on === true });
  }

  /** The person's worktree cleanup rules, rebuilt from known keys. */
  public setWorktreeCleanup(rules: unknown): void {
    const next: WorktreeCleanupRules = normalizeRules(rules, this.preferences.worktreeCleanup);
    this.update({ worktreeCleanup: next });
  }

  /** Where clicked links open. Anything that is not one of the two places is ignored. */
  public setLinkTarget(target: unknown): void {
    if (!isLinkTarget(target)) return;
    this.update({ linkTarget: target });
  }

  /** The zoom a new browser tab opens at. Anything that is not one of the levels is ignored. */
  public setBrowserDefaultZoom(zoom: unknown): void {
    if (!isBrowserZoom(zoom)) return;
    // Held as the level itself, not the near copy that was sent.
    this.update({ browserDefaultZoom: normalizeZoom(zoom) });
  }

  /** The colour scheme a new browser tab's pages prefer. Anything that is not one is ignored. */
  public setBrowserDefaultAppearance(appearance: unknown): void {
    if (!isBrowserAppearance(appearance)) return;
    this.update({ browserDefaultAppearance: appearance });
  }

  /** The level View › Zoom In left every window at. Anything that is no level is ignored. */
  public setAppZoomLevel(level: unknown): void {
    if (!isAppZoomLevel(level)) return;
    this.update({ appZoomLevel: level });
  }

  /**
   * The access mode the person last chose in a conversation's switcher, which every new
   * conversation opens in. Anything that is not one of the wire's modes is ignored.
   */
  public setConversationRuntimeMode(mode: unknown): void {
    if (!isConversationRuntimeMode(mode)) return;
    this.update({ conversationRuntimeMode: mode });
  }

  /** Apply a change from the person. Only the fields they can set. */
  public setAutoSettleDays(days: number): void {
    if (!Number.isFinite(days) || days < 0) return;
    this.update({ autoSettleDays: Math.floor(days) });
  }

  /** The sweeper moved these sessions and the person has not been told yet. */
  public addPendingAutoSettle(sessionIds: string[]): void {
    if (this.preferences.hasExplainedAutoSettle || sessionIds.length === 0) return;
    const pending = new Set(this.preferences.pendingAutoSettle);
    for (const id of sessionIds) pending.add(id);
    this.update({ pendingAutoSettle: [...pending] });
  }

  /** The person has seen the explanation, in whichever window. Never shown again. */
  public acknowledgeAutoSettle(): void {
    this.update({ hasExplainedAutoSettle: true, pendingAutoSettle: [] });
  }

  public onChange(listener: (preferences: Preferences) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private update(patch: Partial<Preferences>): void {
    const next = { ...this.preferences, ...patch };
    if (JSON.stringify(next) === JSON.stringify(this.preferences)) return;
    this.preferences = next;
    try {
      this.file.write(next);
    } catch (error) {
      // Memory stays authoritative for this run; nothing to surface it on.
      console.error('Could not write preferences.', error);
    }
    for (const listener of [...this.listeners]) listener(this.get());
  }
}
