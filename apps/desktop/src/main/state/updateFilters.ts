import type { Group, Label, Scope, SessionUpdates, WorkspaceUpdates } from '../../shared/workspace';
import { isWorkspaceIconId, isWorkspaceImageIcon } from '../../shared/workspaceIcons';
import { sanitizeTitleSettings } from '../../shared/sessionTitles';
import { normalizeWorkspaceOverride } from '../../shared/worktreeCleanup';
import type { HarnessUpdates } from '../../shared/harness';

// The one definition lives in shared/workspace.ts; re-exported so the
// handlers keep importing the filter and its payload type from one place.
export type { SessionUpdates } from '../../shared/workspace';

/**
 * Update payloads, rebuilt from an allow-list before they reach a service.
 *
 * TypeScript's `Pick<>` is gone by the time a payload crosses IPC, so a
 * renderer could otherwise set any field the service happens to spread. Two of
 * them would do real damage: rewriting a harness `id` strands every session
 * that resolves against it, and flipping `archived` back would put a retired
 * harness into circulation while its sessions still point at it.
 *
 * These live here, apart from the handlers, so the boundary can be tested
 * without standing up Electron.
 */

export function allowedWorkspaceUpdates(updates: WorkspaceUpdates): WorkspaceUpdates {
  const allowed: WorkspaceUpdates = {};
  // Both keys are required on the record: `undefined` can only ever be a bug,
  // never an intent, so absence and explicit-undefined are treated alike.
  if (updates.name !== undefined) allowed.name = updates.name;
  if (updates.defaultHarnessId !== undefined) allowed.defaultHarnessId = updates.defaultHarnessId;
  if ('sessionTitles' in updates) {
    allowed.sessionTitles = sanitizeTitleSettings(updates.sessionTitles);
  }
  // Presence distinguishes resetting the icon from leaving it unchanged.
  if ('icon' in updates) {
    if (
      updates.icon !== undefined &&
      !isWorkspaceIconId(updates.icon) &&
      !isWorkspaceImageIcon(updates.icon)
    ) {
      throw new Error('Choose a valid workspace icon.');
    }
    allowed.icon = isWorkspaceImageIcon(updates.icon)
      ? { type: 'image', dataUrl: updates.icon.dataUrl }
      : updates.icon;
  }
  // Presence again: `undefined` goes back to the global rules (Inherit).
  // Rebuilt from known keys, never spread, so nothing else rides along.
  if ('worktreeCleanup' in updates) {
    allowed.worktreeCleanup =
      updates.worktreeCleanup === undefined
        ? undefined
        : normalizeWorkspaceOverride(updates.worktreeCleanup);
  }
  // Presence: `'off'` turns agents' browser access off, `undefined` turns it
  // back on by removing the field.
  if ('browserAgentAccess' in updates) {
    if (updates.browserAgentAccess !== undefined && updates.browserAgentAccess !== 'off') {
      throw new Error('Agent access to the browser is either off or absent.');
    }
    allowed.browserAgentAccess = updates.browserAgentAccess;
  }
  // Presence: `'new-worktree'` starts new conversations in a worktree of
  // their own, `undefined` goes back to the current checkout.
  if ('conversationCheckout' in updates) {
    if (
      updates.conversationCheckout !== undefined &&
      updates.conversationCheckout !== 'new-worktree'
    ) {
      throw new Error('New conversations start in the current checkout or a new worktree.');
    }
    allowed.conversationCheckout = updates.conversationCheckout;
  }
  return allowed;
}

/** Scope identity stays fixed; folder changes are validated by the service. */
export function allowedScopeUpdates(
  updates: Partial<Pick<Scope, 'name' | 'path'>>,
): Partial<Pick<Scope, 'name' | 'path'>> {
  const allowed: Partial<Pick<Scope, 'name' | 'path'>> = {};
  // Required on the record: `undefined` can only ever be a bug, never an
  // intent, so absence and explicit-undefined are treated alike.
  if (updates.name !== undefined) allowed.name = updates.name;
  if (updates.path !== undefined) allowed.path = updates.path;
  return allowed;
}

/**
 * `conductorSessionId` is deliberately not on the list — only the
 * orchestration door sets it, main-side, and a renderer that could point a
 * group at an arbitrary session would corrupt conductor wiring. `archivedAt`
 * stays off too: archive and restore are named verbs with their own channels,
 * the same split allowedHarnessUpdates makes for `archived`.
 */
export function allowedGroupUpdates(
  updates: Partial<Pick<Group, 'name' | 'emoji'>>,
): Partial<Pick<Group, 'name' | 'emoji'>> {
  const allowed: Partial<Pick<Group, 'name' | 'emoji'>> = {};
  if (updates.name !== undefined) allowed.name = updates.name;
  // Presence distinguishes clearing the emoji from an unrelated rename.
  if ('emoji' in updates && (updates.emoji === undefined || typeof updates.emoji === 'string')) {
    allowed.emoji = updates.emoji;
  }
  return allowed;
}

/** A label's name, emoji and colour; its id is fixed. Emoji and colour clear by presence. */
export function allowedLabelUpdates(
  updates: Partial<Pick<Label, 'name' | 'emoji' | 'color'>>,
): Partial<Pick<Label, 'name' | 'emoji' | 'color'>> {
  const allowed: Partial<Pick<Label, 'name' | 'emoji' | 'color'>> = {};
  if (updates.name !== undefined) allowed.name = updates.name;
  if ('emoji' in updates && (updates.emoji === undefined || typeof updates.emoji === 'string')) {
    allowed.emoji = updates.emoji;
  }
  if ('color' in updates && (updates.color === undefined || typeof updates.color === 'string')) {
    allowed.color = updates.color;
  }
  return allowed;
}

/**
 * A label rebuilt field by field, for the one call that takes a whole record
 * back: Undo of a delete. The memento made the round trip through a renderer,
 * so what returns is treated as a claim about a label, not as one.
 */
export function allowedLabelRecord(label: Label): Label {
  const rebuilt: Label = { id: label.id, name: label.name };
  if (typeof label.emoji === 'string') rebuilt.emoji = label.emoji;
  if (typeof label.color === 'string') rebuilt.color = label.color;
  return rebuilt;
}

export function allowedHarnessUpdates(updates: HarnessUpdates): HarnessUpdates {
  const allowed: HarnessUpdates = {};
  if (updates.name !== undefined) allowed.name = updates.name;
  if (updates.accentColor !== undefined) allowed.accentColor = updates.accentColor;
  if (updates.enabled !== undefined) allowed.enabled = updates.enabled;
  if (updates.extraArgs !== undefined) allowed.extraArgs = updates.extraArgs;
  // `undefined` IS the value for these two — it means "pin nothing", which is
  // how a harness resolves the way Consola did before harnesses existed.
  // Structured clone preserves an explicitly-undefined key, so presence is
  // what separates "clear this" from "leave it alone".
  if ('binaryPath' in updates) allowed.binaryPath = updates.binaryPath;
  if ('configDir' in updates) allowed.configDir = updates.configDir;
  return allowed;
}

/**
 * The ones that matter most: `harnessId` — and since v6 `scopeId`, `cwd`
 * and `kind` — are deliberately not on the list.
 *
 * A session's harness is fixed for its conversation — the transcript lives
 * inside that harness's config directory and `--resume` only finds it there —
 * so a rewritten `harnessId` would silently orphan the conversation rather
 * than failing where anyone could see it. The one way it changes is a harness
 * switch (`WorkspaceService.switchHarness`), which moves the conversation id
 * with it and records what it left in `priorConversations`, also off this
 * list. The scope, working directory and kind are the session's identity in
 * the same way: where it belongs, where it runs, what drives it. `groupId` and, since v7, `workItem` are mutable —
 * regrouping and linking are acts of organisation and triage, not identity
 * changes — and both clear by presence. `labelIds` (v8) is mutable the same
 * way, and `autoSettle` and `autoRemoveWorktree` are preferences.
 * `removedWorktree` is off the list: only a cleanup and the rebuild write it.
 * `parentSessionId` is clear-only: a
 * renderer can detach a session from its conductor but never name one, so
 * the field stays written at creation and by the v8 migration alone. The
 * clear exists because that migration infers the link from a shared group
 * and can be wrong, and a child settles only with its conductor and is drawn
 * into Waiting by any sibling's question — without it, the only way out of a
 * mis-parenting would be deleting the session. `id`, `workspaceId`, `instanceId`
 * and `claudeSessionId` name the session and its terminal — the last changes
 * only through `replaceConversation` and `switchHarness` — and `createdAt` is
 * history.
 */
export function allowedSessionUpdates(updates: SessionUpdates): SessionUpdates {
  const allowed: SessionUpdates = {};
  // These two are required on the record and none is clearable, so
  // `undefined` can only ever be a bug: absence and explicit-undefined are
  // treated alike. Contrast groupId and workItem below, where `undefined`
  // is a value.
  if (updates.name !== undefined) allowed.name = updates.name;
  // Optional on the record but set-only in practice: `undefined` never
  // means "clear the flag", so it is treated like the required fields.
  if (updates.nameIsUserSet !== undefined) allowed.nameIsUserSet = updates.nameIsUserSet;
  if (updates.hasStarted !== undefined) allowed.hasStarted = updates.hasStarted;
  // `undefined` IS the value here — "leave the group", "unlink from the
  // item". Structured clone preserves an explicitly-undefined key, so
  // presence is what separates "clear this" from "leave it alone".
  if ('groupId' in updates) allowed.groupId = updates.groupId;
  if ('workItem' in updates) allowed.workItem = updates.workItem;
  // Both clear by presence: an empty selection and "default" are values.
  if ('labelIds' in updates) {
    const ids = updates.labelIds;
    if (ids !== undefined && !(Array.isArray(ids) && ids.every((id) => typeof id === 'string'))) {
      throw new Error('Labels must be a list of label ids.');
    }
    allowed.labelIds = ids === undefined ? undefined : [...new Set(ids)];
  }
  // Clear-only, by presence: an explicit `undefined` detaches, and a value
  // naming a session is dropped like any other field off the list.
  if ('parentSessionId' in updates && updates.parentSessionId === undefined) {
    allowed.parentSessionId = undefined;
  }
  if ('autoSettle' in updates) {
    if (updates.autoSettle !== undefined && updates.autoSettle !== 'never') {
      throw new Error('Choose a valid auto-settle value.');
    }
    allowed.autoSettle = updates.autoSettle;
  }
  if ('autoRemoveWorktree' in updates) {
    if (updates.autoRemoveWorktree !== undefined && updates.autoRemoveWorktree !== 'never') {
      throw new Error('Choose a valid worktree cleanup value.');
    }
    allowed.autoRemoveWorktree = updates.autoRemoveWorktree;
  }
  return allowed;
}
