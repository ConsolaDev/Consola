/**
 * Where the side panel's state lives in localStorage, and the only code that
 * reads or writes it there.
 *
 * Every window of the app shares one localStorage, and each window shows its
 * own workspace's sessions. So each session's layout has a key of its own
 * (`layoutKey`), and a window writes the key of a session only for a session
 * of the workspace it shows (the store decides, `writeLayoutsOnlyFor`): when
 * that session's layout changes, and when remembering is turned back on. A
 * single map of every session's layout, written whole, or a window writing
 * any session it holds a copy of, would let one window write its stale copy
 * of another window's sessions over theirs. Removing is not held to this: a
 * session that no longer exists, or remembering turned off, removes keys
 * whoever shows the session. What is the window's alone (whether the info
 * panel shows, the uses, the remember setting) sits under
 * `SIDE_PANEL_STORAGE_KEY`, in the `{ state, version }` envelope it has
 * always had.
 *
 * Storage can be off, full, or hold anything a profile from another build
 * left there. So nothing here throws: a read that fails is no answer, a
 * write that fails is lost, and every layout read goes through
 * `repairLayout`.
 */
import type { SidePanelLayout } from './layout';
import { groupsOf } from './layout';
import { repairLayout } from './repairLayout';
import { NUMBERED_KIND_IDS, TAB_KIND_IDS } from './tabKinds';
import type { UsageLog } from './usage';

/** The window's own preferences: the uses, the remember setting and the info panel. */
export const SIDE_PANEL_STORAGE_KEY = 'consola-side-panel';
/** What the preferences' envelope is written at. Any other version is not read. */
const PREFERENCES_VERSION = 0;
const LAYOUT_KEY_PREFIX = 'consola-side-panel-layout:';

/** What `SIDE_PANEL_STORAGE_KEY` is given: the window's preferences, and no layout. */
export interface StoredPreferences {
  /** Written only while remembering. */
  infoVisible?: boolean;
  uses: UsageLog;
  rememberLayout: boolean;
}

/** The key a session's layout is stored under. */
export function layoutKey(sessionId: string): string {
  return `${LAYOUT_KEY_PREFIX}${sessionId}`;
}

/** The session whose layout `key` holds, or null for any other key. */
export function sessionOfLayoutKey(key: string | null): string | null {
  if (key === null || !key.startsWith(LAYOUT_KEY_PREFIX)) return null;
  const sessionId = key.slice(LAYOUT_KEY_PREFIX.length);
  return sessionId === '' ? null : sessionId;
}

/**
 * What the preferences' envelope holds, not yet checked: anything a profile
 * left there, or undefined when there is nothing to read. The store checks
 * each field (`preferencesFrom`).
 */
export function readPreferences(): unknown {
  return guarded(() => {
    const stored: unknown = JSON.parse(localStorage.getItem(SIDE_PANEL_STORAGE_KEY) ?? 'null');
    return isRecord(stored) && stored.version === PREFERENCES_VERSION ? stored.state : undefined;
  }, undefined);
}

export function writePreferences(state: StoredPreferences): void {
  write(SIDE_PANEL_STORAGE_KEY, JSON.stringify({ state, version: PREFERENCES_VERSION }));
}

/**
 * The layout stored for a session, repaired. Undefined when there is none,
 * or when what is there repairs to the default: a session with no layout of
 * its own shows the default anyway.
 */
export function readLayout(sessionId: string): SidePanelLayout | undefined {
  return guarded(() => {
    const raw = localStorage.getItem(layoutKey(sessionId));
    return raw === null ? undefined : repaired(JSON.parse(raw));
  }, undefined);
}

/** Every session's stored layout, as `readLayout` reads each. */
export function readLayouts() {
  return Object.fromEntries(
    storedSessions().flatMap((sessionId) => {
      const layout = readLayout(sessionId);
      return layout ? [[sessionId, layout] as const] : [];
    }),
  );
}

export function writeLayout(sessionId: string, layout: SidePanelLayout): void {
  write(layoutKey(sessionId), JSON.stringify(layout));
}

export function removeLayout(sessionId: string): void {
  guarded(() => localStorage.removeItem(layoutKey(sessionId)), undefined);
}

/** Removes the stored layout of every session `goes` names. */
export function removeLayouts(goes: (sessionId: string) => boolean): void {
  for (const sessionId of storedSessions()) {
    if (goes(sessionId)) removeLayout(sessionId);
  }
}

/** The sessions with a key in storage, listed before any is removed. */
function storedSessions(): string[] {
  return guarded(() => {
    const sessions: string[] = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const sessionId = sessionOfLayoutKey(localStorage.key(index));
      if (sessionId !== null) sessions.push(sessionId);
    }
    return sessions;
  }, []);
}

/** `raw` repaired, or undefined when nothing of it is left but the default. */
function repaired(raw: unknown): SidePanelLayout | undefined {
  const layout = repairLayout(raw, TAB_KIND_IDS, NUMBERED_KIND_IDS);
  const empty = !layout.visible && groupsOf(layout).every((group) => group.tabs.length === 0);
  return empty ? undefined : layout;
}

function write(key: string, value: string): void {
  guarded(() => localStorage.setItem(key, value), undefined);
}

/** Runs `access`, which reaches localStorage, and answers `otherwise` should it throw. */
function guarded<T>(access: () => T, otherwise: T): T {
  try {
    return access();
  } catch {
    return otherwise;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
