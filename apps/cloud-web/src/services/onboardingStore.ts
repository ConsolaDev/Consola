import type { Harness, StepId } from '../domain/factoryOnboarding';

/*
 * What this browser remembers of a workspace's onboarding:
 * - Whether the person dismissed the Overview setup hub.
 * - Whether they just joined an existing workspace through an invite so Overview can welcome them.
 * - Active full-canvas first-run onboarding state (step + factory draft) so a full-page GitHub
 *   OAuth round-trip returns straight to the exact onboarding step without flashing Settings.
 * - GitHub Connect return intent across the 4 non-Settings entry points (`cloud-onboarding`,
 *   `factory-dialog`, `overview-hub`, `factory-session`) with a 30-minute TTL so stale entries
 *   never trap a user on a later visit.
 *
 * Only a convenience: storage that is missing or refused (a private window, blocked site data)
 * reads as empty/false and keeps nothing.
 */

const PREFIX = 'consola-cloud.onboarding.';
const ACTIVE_CLOUD_KEY = `${PREFIX}active-cloud`;
const GITHUB_RETURN_KEY = `${PREFIX}github-return`;

/** How long a saved onboarding draft or GitHub Connect return intent stays valid (30 minutes). */
export const ONBOARDING_TTL_MS = 30 * 60 * 1000;

const VALID_STEPS: ReadonlySet<string> = new Set<StepId>([
  'intro',
  'goal',
  'github',
  'details',
  'model',
  'slack',
  'ready',
]);

const VALID_HARNESSES: ReadonlySet<string> = new Set<Harness>(['claude', 'codex']);

export type OnboardingDraftSnapshot = {
  step: StepId;
  originId: string | null;
  factoryName: string;
  nameEdited: boolean;
  teamId: string | null;
  harness: Harness;
  repositories: string[];
};

export type ActiveCloudOnboarding = OnboardingDraftSnapshot & {
  workspaceId: string;
  savedAt: number;
};

export type GitHubReturnIntent =
  | {
      kind: 'cloud-onboarding';
      workspaceId: string;
      savedAt: number;
    }
  | (OnboardingDraftSnapshot & {
      kind: 'factory-dialog';
      workspaceId: string;
      firstRun: boolean;
      behindHash: string;
      savedAt: number;
    })
  | {
      kind: 'overview-hub';
      workspaceId: string;
      savedAt: number;
    }
  | {
      kind: 'factory-session';
      workspaceId: string;
      factoryId: string;
      savedAt: number;
    };

export type NewActiveCloudOnboarding = Omit<ActiveCloudOnboarding, 'savedAt'>;

export type NewGitHubReturnIntent =
  | { kind: 'cloud-onboarding'; workspaceId: string }
  | (OnboardingDraftSnapshot & {
      kind: 'factory-dialog';
      workspaceId: string;
      firstRun: boolean;
      behindHash: string;
    })
  | { kind: 'overview-hub'; workspaceId: string }
  | { kind: 'factory-session'; workspaceId: string; factoryId: string };

function readFlag(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string, value: boolean): void {
  try {
    if (value) window.localStorage.setItem(key, '1');
    else window.localStorage.removeItem(key);
  } catch {
    // Only a convenience: the next visit simply starts with the default.
  }
}

function readRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Only a convenience: private windows or blocked storage keep nothing.
  }
}

function removeKey(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore refused storage.
  }
}

function parseJsonObject(raw: string | null): Map<string, unknown> | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const fields = new Map<string, unknown>();
    for (const key of Object.keys(parsed)) {
      const descriptor = Object.getOwnPropertyDescriptor(parsed, key);
      if (descriptor) fields.set(key, descriptor.value);
    }
    return fields;
  } catch {
    return null;
  }
}

function readString(fields: Map<string, unknown>, key: string): string | null {
  const value = fields.get(key);
  return typeof value === 'string' ? value : null;
}

function readNullableString(fields: Map<string, unknown>, key: string): string | null | undefined {
  const value = fields.get(key);
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : undefined;
}

function readBoolean(fields: Map<string, unknown>, key: string): boolean | null {
  const value = fields.get(key);
  return typeof value === 'boolean' ? value : null;
}

function readSavedAt(fields: Map<string, unknown>): number | null {
  const value = fields.get('savedAt');
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function isStepId(value: unknown): value is StepId {
  return typeof value === 'string' && VALID_STEPS.has(value);
}

function isHarness(value: unknown): value is Harness {
  return typeof value === 'string' && VALID_HARNESSES.has(value);
}

function isFresh(savedAt: number, now: number): boolean {
  return now - savedAt <= ONBOARDING_TTL_MS && savedAt <= now + 60_000;
}

function readDraftSnapshot(fields: Map<string, unknown>): OnboardingDraftSnapshot | null {
  const step = fields.get('step');
  if (!isStepId(step)) return null;
  const originId = readNullableString(fields, 'originId');
  if (originId === undefined) return null;
  const factoryName = readString(fields, 'factoryName');
  if (factoryName === null) return null;
  const nameEdited = readBoolean(fields, 'nameEdited');
  if (nameEdited === null) return null;
  const teamId = readNullableString(fields, 'teamId');
  if (teamId === undefined) return null;
  const harness = fields.get('harness');
  if (!isHarness(harness)) return null;
  const rawRepos = fields.get('repositories');
  if (!Array.isArray(rawRepos) || !rawRepos.every((item) => typeof item === 'string')) return null;
  return {
    step,
    originId,
    factoryName,
    nameEdited,
    teamId,
    harness,
    repositories: rawRepos.filter((item): item is string => typeof item === 'string'),
  };
}

const dismissedKey = (workspaceId: string) => `${PREFIX}setup-dismissed.${workspaceId}`;
const invitedKey = (workspaceId: string) => `${PREFIX}invited-welcome.${workspaceId}`;

/** Whether the person dismissed the Overview setup hub for `workspaceId` in this browser. */
export function isSetupHubDismissed(workspaceId: string): boolean {
  return readFlag(dismissedKey(workspaceId));
}

/** Keeps whether the Overview setup hub is dismissed for `workspaceId` in this browser. */
export function setSetupHubDismissed(workspaceId: string, dismissed: boolean): void {
  writeFlag(dismissedKey(workspaceId), dismissed);
}

/** Whether `workspaceId` was just joined via an invite and has not yet retired its welcome. */
export function isInvitedWelcomePending(workspaceId: string): boolean {
  return readFlag(invitedKey(workspaceId));
}

/** Marks `workspaceId` as newly joined through an invite so Overview shows its welcome strip. */
export function markInvitedWorkspace(workspaceId: string): void {
  writeFlag(invitedKey(workspaceId), true);
}

/** Retires the invited teammate welcome strip for `workspaceId`. */
export function clearInvitedWorkspace(workspaceId: string): void {
  writeFlag(invitedKey(workspaceId), false);
}

/** Saves the active full-canvas first-run onboarding state for `workspaceId`. */
export function saveActiveCloudOnboarding(
  entry: NewActiveCloudOnboarding,
  now: number = Date.now(),
): void {
  writeJson(ACTIVE_CLOUD_KEY, { ...entry, savedAt: now });
}

/**
 * Reads the active full-canvas onboarding state for `workspaceId` if present and within the
 * 30-minute TTL. Clears expired or malformed records so stale state never traps a later visit.
 */
export function readActiveCloudOnboarding(
  workspaceId: string,
  now: number = Date.now(),
): ActiveCloudOnboarding | null {
  const raw = readRaw(ACTIVE_CLOUD_KEY);
  if (raw === null) return null;
  const fields = parseJsonObject(raw);
  if (fields === null) {
    removeKey(ACTIVE_CLOUD_KEY);
    return null;
  }
  const savedWorkspaceId = readString(fields, 'workspaceId');
  const savedAt = readSavedAt(fields);
  const draft = readDraftSnapshot(fields);
  if (savedWorkspaceId === null || savedAt === null || draft === null) {
    removeKey(ACTIVE_CLOUD_KEY);
    return null;
  }
  if (!isFresh(savedAt, now)) {
    removeKey(ACTIVE_CLOUD_KEY);
    return null;
  }
  if (savedWorkspaceId !== workspaceId) return null;
  return { ...draft, workspaceId: savedWorkspaceId, savedAt };
}

/** Clears any active full-canvas onboarding state immediately. */
export function clearActiveCloudOnboarding(): void {
  removeKey(ACTIVE_CLOUD_KEY);
}

/** Saves where a same-tab GitHub Connect round-trip should return to after OAuth finishes. */
export function saveGitHubReturnIntent(
  intent: NewGitHubReturnIntent,
  now: number = Date.now(),
): void {
  writeJson(GITHUB_RETURN_KEY, { ...intent, savedAt: now });
}

/**
 * Reads a pending GitHub Connect return intent for `workspaceId` if present and within the
 * 30-minute TTL. Clears expired or malformed records automatically.
 */
export function readGitHubReturnIntent(
  workspaceId: string,
  now: number = Date.now(),
): GitHubReturnIntent | null {
  const raw = readRaw(GITHUB_RETURN_KEY);
  if (raw === null) return null;
  const fields = parseJsonObject(raw);
  if (fields === null) {
    removeKey(GITHUB_RETURN_KEY);
    return null;
  }
  const kind = readString(fields, 'kind');
  const savedWorkspaceId = readString(fields, 'workspaceId');
  const savedAt = readSavedAt(fields);
  if (kind === null || savedWorkspaceId === null || savedAt === null) {
    removeKey(GITHUB_RETURN_KEY);
    return null;
  }
  if (!isFresh(savedAt, now)) {
    removeKey(GITHUB_RETURN_KEY);
    return null;
  }
  if (savedWorkspaceId !== workspaceId) return null;

  if (kind === 'cloud-onboarding') {
    return { kind, workspaceId: savedWorkspaceId, savedAt };
  }
  if (kind === 'overview-hub') {
    return { kind, workspaceId: savedWorkspaceId, savedAt };
  }
  if (kind === 'factory-session') {
    const factoryId = readString(fields, 'factoryId');
    if (factoryId === null || factoryId === '') {
      removeKey(GITHUB_RETURN_KEY);
      return null;
    }
    return { kind, workspaceId: savedWorkspaceId, factoryId, savedAt };
  }
  if (kind === 'factory-dialog') {
    const draft = readDraftSnapshot(fields);
    const firstRun = readBoolean(fields, 'firstRun');
    const behindHash = readString(fields, 'behindHash') ?? '';
    if (draft === null || firstRun === null) {
      removeKey(GITHUB_RETURN_KEY);
      return null;
    }
    return {
      ...draft,
      kind,
      workspaceId: savedWorkspaceId,
      firstRun,
      behindHash,
      savedAt,
    };
  }
  removeKey(GITHUB_RETURN_KEY);
  return null;
}

/** Clears any pending GitHub Connect return intent. */
export function clearGitHubReturnIntent(): void {
  removeKey(GITHUB_RETURN_KEY);
}
