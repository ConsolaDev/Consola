import { randomUUID } from 'node:crypto';
import type { LinkTarget } from '../../shared/browser';
import { readBrowserViewport } from '../../shared/browserViewport';
import {
  normalizeBrowserProfileSettings,
  withDefaultProfile,
  withNewProfile,
  withProfileRemoved,
  withProfileRenamed,
} from '../../shared/browserProfiles';
import type { BrowserProfile, BrowserProfileSettings } from '../../shared/browserProfiles';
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
    autoShowBrowser:
      typeof row.autoShowBrowser === 'boolean'
        ? row.autoShowBrowser
        : DEFAULT_PREFERENCES.autoShowBrowser,
    conversationRuntimeMode: isConversationRuntimeMode(row.conversationRuntimeMode)
      ? row.conversationRuntimeMode
      : DEFAULT_PREFERENCES.conversationRuntimeMode,
    // A file from before the setting, or one with a size out of bounds, starts new tabs filling the panel.
    browserDefaultViewport:
      readBrowserViewport(row.browserDefaultViewport) ?? DEFAULT_PREFERENCES.browserDefaultViewport,
    ...normalizeBrowserProfileSettings(row),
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
      browserDefaultViewport: { ...this.preferences.browserDefaultViewport },
      browserProfiles: this.preferences.browserProfiles.map((profile) => ({ ...profile })),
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

  /** Whether a page an agent opens brings its session's Browser tab forward. Only a boolean counts. */
  public setAutoShowBrowser(on: unknown): void {
    if (typeof on !== 'boolean') return;
    this.update({ autoShowBrowser: on });
  }

  /**
   * The size a new browser tab's page starts at. Anything that is not a viewport within the
   * limits, or names no known device, is ignored.
   */
  public setBrowserDefaultViewport(viewport: unknown): void {
    const next = readBrowserViewport(viewport);
    if (!next) return;
    this.update({ browserDefaultViewport: next });
  }

  /**
   * The access mode the person last chose in a conversation's switcher, which every new
   * conversation opens in. Anything that is not one of the wire's modes is ignored.
   */
  public setConversationRuntimeMode(mode: unknown): void {
    if (!isConversationRuntimeMode(mode)) return;
    this.update({ conversationRuntimeMode: mode });
  }

  /**
   * A blank browser profile, named "New profile" (with a number when that is taken), its id made
   * here. Null at the cap. Its partitions are made when a tab first opens in it.
   */
  public addBrowserProfile(newId: () => string = randomUUID): BrowserProfile | null {
    const added = withNewProfile(this.profileSettings(), newId());
    if (!added) return null;
    this.update(added.settings);
    return { ...added.profile };
  }

  /** Renames one of the person's profiles; the built-in two keep their names. */
  public renameBrowserProfile(id: unknown, name: unknown): void {
    this.update(withProfileRenamed(this.profileSettings(), id, name));
  }

  /** The profile new tabs open in: Default or one of the person's. */
  public setBrowserDefaultProfile(id: unknown): void {
    this.update(withDefaultProfile(this.profileSettings(), id));
  }

  /**
   * Forgets one of the person's profiles. Only the record: its tabs and data go first, in main
   * (`browserProfileIpc`).
   */
  public removeBrowserProfile(id: unknown): void {
    this.update(withProfileRemoved(this.profileSettings(), id));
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

  private profileSettings(): BrowserProfileSettings {
    const { browserProfiles, browserDefaultProfileId } = this.preferences;
    return { browserProfiles, browserDefaultProfileId };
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
