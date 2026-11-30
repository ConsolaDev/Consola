/**
 * The harness's skills and slash commands as the composer's `/` and `$` menus list them (CON-262):
 * t3's `client-runtime` `providerSkills.ts`, copied. Its per-folder snapshot refresh, an atom family
 * in t3, is here the plan it decided by (`planProviderWorkspaceSnapshotRefresh`,
 * `failProviderWorkspaceSnapshotRefresh`, `isProviderWorkspaceSnapshotScanning`), which
 * `state/composerCatalog.ts` runs as an effect: a TTL, a 10 s cooldown after a failed scan, and at
 * most three attempts. t3's `contracts` gave the snapshot's TTL and its tests, which a browser
 * bundle of this package may not import, so they are copied too, with `Date.parse` read as a
 * `DateTime`.
 */
import type {
  ServerProvider,
  ServerProviderSkill,
  ServerProviderSlashCommand,
  ServerProviderWorkspaceSnapshot,
} from '@consola/harness-core';
import * as DateTime from 'effect/DateTime';
import * as Option from 'effect/Option';

/** t3's `contracts` `PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS`: how long a folder's scan counts. */
export const PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS = 5 * 60_000;

/** t3's `isProviderWorkspaceSnapshotCurrent`, its `checkedAt` read as a `DateTime`. */
export function isProviderWorkspaceSnapshotCurrent(
  snapshot: Pick<ServerProviderWorkspaceSnapshot, 'checkedAt'>,
  nowMs: number,
): boolean {
  const checkedAt = Option.match(DateTime.make(snapshot.checkedAt), {
    onNone: () => Number.NaN,
    onSome: DateTime.toEpochMillis,
  });
  return nowMs - checkedAt < PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS;
}

/** A pending snapshot keeps what it found before and is rescanned before its TTL. */
export function isProviderWorkspaceSnapshotPending(
  snapshot: Pick<ServerProviderWorkspaceSnapshot, 'slashCommandsPending' | 'modelsPending'>,
): boolean {
  return snapshot.slashCommandsPending === true || snapshot.modelsPending === true;
}

export type ProviderSkillSourceKind = 'app' | 'repo' | 'project' | 'personal' | 'system' | 'other';

function normalizePathSeparators(pathValue: string): string {
  return pathValue.replaceAll('\\', '/');
}

export function dedupeProviderSkillsByName(
  skills: readonly ServerProviderSkill[],
): ServerProviderSkill[] {
  const seenNames = new Set<string>();
  return skills.filter((skill) => {
    const normalizedName = skill.name.trim().toLowerCase();
    if (seenNames.has(normalizedName)) {
      return false;
    }
    seenNames.add(normalizedName);
    return true;
  });
}

/**
 * Exclude disabled and agent-only skills (Claude Code's `user-invocable: false`).
 * Skills the agent cannot start on its own can still be invoked by users in the provider's native form.
 */
export function isProviderSkillUserInvocable(
  skill: Pick<ServerProviderSkill, 'enabled' | 'userInvocable'>,
): boolean {
  return skill.enabled && skill.userInvocable !== false;
}

export function getProviderSkillsForSlashMenu(
  skills: readonly ServerProviderSkill[],
  showSkillsInSlashMenu: boolean,
): ServerProviderSkill[] {
  return showSkillsInSlashMenu
    ? dedupeProviderSkillsByName(skills.filter(isProviderSkillUserInvocable))
    : [];
}

export function getProviderSlashCommandsForSlashMenu(
  slashCommands: readonly ServerProviderSlashCommand[],
  visibleSkills: readonly ServerProviderSkill[],
): ServerProviderSlashCommand[] {
  const skillNames = new Set(visibleSkills.map((skill) => skill.name.trim().toLowerCase()));
  return slashCommands.filter((command) => !skillNames.has(command.name.trim().toLowerCase()));
}

export function resolveProviderSkillSourceKind(
  skill: Pick<ServerProviderSkill, 'path' | 'scope'>,
): ProviderSkillSourceKind {
  const normalizedPath = normalizePathSeparators(skill.path);
  if (normalizedPath.includes('/.codex/plugins/') || normalizedPath.includes('/.agents/plugins/')) {
    return 'app';
  }

  const normalizedScope = skill.scope?.trim().toLowerCase();
  switch (normalizedScope) {
    case 'repo':
    case 'repository':
      return 'repo';
    case 'project':
    case 'workspace':
    case 'local':
      return 'project';
    case 'user':
    case 'personal':
      return 'personal';
    case 'system':
      return 'system';
    case undefined:
    case '':
      return 'other';
    default:
      return 'other';
  }
}

export function resolveProviderWorkspaceSnapshot(
  provider: ServerProvider,
  cwd: string | null | undefined,
) {
  if (!cwd) return undefined;
  return provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
}

export function hasCompleteProviderWorkspaceSnapshot(
  provider: ServerProvider | null | undefined,
  cwd: string | null | undefined,
): boolean {
  const snapshot = provider && resolveProviderWorkspaceSnapshot(provider, cwd);
  return Boolean(snapshot && !isProviderWorkspaceSnapshotPending(snapshot));
}

export function hasCurrentProviderWorkspaceSnapshot(
  provider: ServerProvider | null | undefined,
  cwd: string | null | undefined,
  nowMs: number,
): boolean {
  const snapshot = provider && resolveProviderWorkspaceSnapshot(provider, cwd);
  return Boolean(
    snapshot &&
      !isProviderWorkspaceSnapshotPending(snapshot) &&
      isProviderWorkspaceSnapshotCurrent(snapshot, nowMs),
  );
}

// The agent reloads skills on these, but the composer's per-cwd skill list is cached separately.
const SKILL_RELOAD_COMMANDS = new Set(['/reload-skills', '/reload-plugins']);

export function isSkillReloadCommand(prompt: string): boolean {
  return SKILL_RELOAD_COMMANDS.has(prompt.trim().toLowerCase());
}

export function resolveProviderSkillsForCwd(
  provider: ServerProvider,
  cwd: string | null | undefined,
): ServerProvider['skills'] {
  return resolveProviderWorkspaceSnapshot(provider, cwd)?.skills ?? provider.skills;
}

export function resolveProviderSlashCommandsForCwd(
  provider: ServerProvider,
  cwd: string | null | undefined,
): ServerProvider['slashCommands'] {
  return resolveProviderWorkspaceSnapshot(provider, cwd)?.slashCommands ?? provider.slashCommands;
}

/** A project's own provider config can add models that only its workspace snapshot lists. */
function resolveProviderModelsForCwd(
  provider: ServerProvider,
  cwd: string | null | undefined,
): ServerProvider['models'] {
  return resolveProviderWorkspaceSnapshot(provider, cwd)?.models ?? provider.models;
}

/** Providers keep their identity unless the cwd has its own catalog. */
export function resolveProvidersForCwd<P extends ServerProvider>(
  providers: readonly P[],
  cwd: string | null | undefined,
): readonly P[] {
  const resolved = providers.map((provider) => {
    const models = resolveProviderModelsForCwd(provider, cwd);
    return models === provider.models ? provider : { ...provider, models };
  });
  return resolved.every((provider, index) => provider === providers[index]) ? providers : resolved;
}

export const WORKSPACE_SNAPSHOT_RETRY_COOLDOWN_MS = 10_000;
// A cwd that never scans, such as a deleted worktree, would otherwise retry forever.
export const WORKSPACE_SNAPSHOT_MAX_ATTEMPTS = 3;

export interface ProviderWorkspaceSnapshotRefreshState {
  /**
   * When the last scan was requested. A request inside the TTL is not
   * repeated, so a client clock ahead of the server's cannot loop rescans.
   */
  readonly requestedAt: number | null;
  /** A failed scan is not retried before this time. */
  readonly retryNotBefore: number | null;
  /** Failed scans within the current request TTL. */
  readonly failedAttempts: number;
  readonly hadSnapshot: boolean;
  /** The server published a partial snapshot and is still discovering. */
  readonly snapshotPending: boolean;
}

export const initialProviderWorkspaceSnapshotRefreshState: ProviderWorkspaceSnapshotRefreshState = {
  requestedAt: null,
  retryNotBefore: null,
  failedAttempts: 0,
  hadSnapshot: false,
  snapshotPending: false,
};

/**
 * Decides whether a composer looking at `cwd` should ask the server to rescan
 * the provider's workspace, and when to look again if a retry is due while the
 * server still reports the scan as pending.
 */
export function planProviderWorkspaceSnapshotRefresh(
  previous: ProviderWorkspaceSnapshotRefreshState,
  provider: ServerProvider | null | undefined,
  cwd: string,
  now: number,
): {
  readonly state: ProviderWorkspaceSnapshotRefreshState;
  readonly refresh: boolean;
  readonly recheckAt: number | null;
} {
  const hasSnapshot = hasCompleteProviderWorkspaceSnapshot(provider, cwd);
  const snapshot = provider && resolveProviderWorkspaceSnapshot(provider, cwd);
  const pending = Boolean(snapshot && isProviderWorkspaceSnapshotPending(snapshot));
  // Losing a snapshot (the server dropped it) lifts both the TTL and the retry
  // cooldown so the scan happens at once.
  const lost = previous.hadSnapshot && !hasSnapshot;
  const requestedAt = lost ? null : previous.requestedAt;
  const retryNotBefore =
    lost || (previous.retryNotBefore !== null && now >= previous.retryNotBefore)
      ? null
      : previous.retryNotBefore;
  const state = {
    requestedAt,
    retryNotBefore,
    failedAttempts:
      lost || (requestedAt !== null && now - requestedAt >= PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS)
        ? 0
        : previous.failedAttempts,
    hadSnapshot: hasSnapshot,
    snapshotPending: pending,
  };
  const refresh =
    (requestedAt === null || now - requestedAt >= PROVIDER_WORKSPACE_SNAPSHOT_TTL_MS) &&
    !hasCurrentProviderWorkspaceSnapshot(provider, cwd, now) &&
    retryNotBefore === null;
  if (refresh) {
    return { state: { ...state, requestedAt: now }, refresh: true, recheckAt: null };
  }
  return { state, refresh: false, recheckAt: pending ? retryNotBefore : null };
}

/**
 * A scan that failed, or finished without a complete snapshot, cools down
 * before retrying. After the last attempt the request marker stays, so only
 * the TTL (or a snapshot loss) lets the next scan through.
 */
export function failProviderWorkspaceSnapshotRefresh(
  state: ProviderWorkspaceSnapshotRefreshState,
  requestedAt: number,
  now: number,
  cooldownMs = WORKSPACE_SNAPSHOT_RETRY_COOLDOWN_MS,
): ProviderWorkspaceSnapshotRefreshState {
  // A newer request, or a snapshot loss, already superseded this one.
  if (state.requestedAt !== requestedAt) return state;
  const failedAttempts = state.failedAttempts + 1;
  if (failedAttempts >= WORKSPACE_SNAPSHOT_MAX_ATTEMPTS) return { ...state, failedAttempts };
  return {
    ...state,
    requestedAt: null,
    retryNotBefore: cooldownMs === 0 ? null : now + cooldownMs,
    failedAttempts,
  };
}

/**
 * A scan is in flight, or the server is still discovering, for a cwd without a
 * complete snapshot, so its skills and commands may still arrive. A failed scan
 * clears `requestedAt`, and exhausted attempts end it, so this cannot stay true
 * for a scan that will not finish.
 */
export function isProviderWorkspaceSnapshotScanning(
  state: ProviderWorkspaceSnapshotRefreshState | undefined,
): boolean {
  return (
    state !== undefined &&
    (state.requestedAt !== null || state.snapshotPending) &&
    !state.hadSnapshot &&
    state.failedAttempts < WORKSPACE_SNAPSHOT_MAX_ATTEMPTS
  );
}
