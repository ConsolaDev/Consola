import { OFFER_HOLD_SECONDS, TAKEOVER_WITHIN_SECONDS } from '@consola/runner-protocol';
import type { Harness, Repository } from '@consola/runner-protocol';
import { CELL_FAILURE_CODES, isEnded } from './cloudSession.js';
import type { CellFailureCode, CloudSession } from './cloudSession.js';

/**
 * A runner lease: the right of one runner of the shared pool to run one session, and the line a
 * start waits in before one takes it. Times are whole seconds since the epoch. See "Cloud ·
 * Design: Shared runner pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
 */
export const SHARED_POOL = 'shared';

/** The GitHub installation and repository a session's git token is minted for. */
export type GitPin = { installationId: number; repositoryId: number };

/**
 * A renewal brings a fresh git token once the last one has less than this left: a quarter of
 * GitHub's hour, so a renewal missed or two still leaves the runner a token that works.
 */
export const GIT_TOKEN_REFRESH_SECONDS = 15 * 60;

/**
 * A lease as every read but the claim's has it: the agent run its start was queued with is read
 * only by the claim (`ClaimResult`), since it holds the factory's files and nothing else needs it.
 */
export type RunnerLease = {
  workspaceId: string;
  sessionId: string;
  pool: string;
  harness: Harness;
  number: number;
  /** The holder; null while waiting or offered for takeover. */
  runnerId: string | null;
  /** When the holder's lease runs out; null while unheld. */
  expiresAt: number | null;
  /**
   * The last renewal by a holder. A start's claim counts as its first; a takeover's claim keeps the
   * old holder's last, so the takeover window (`TAKEOVER_WITHIN_SECONDS`) runs from it until the
   * new holder renews.
   */
  renewedAt: number | null;
  /** Offered again after its holder's lease ran out. */
  takeover: boolean;
  /** The start's place in line. */
  queuedAt: number;
  /** The last poll it was offered to. */
  offeredAt: number | null;
  stopAsked: boolean;
  stopToldAt: number | null;
  sandboxId: string | null;
  gitPin: GitPin | null;
  gitTokenExpiresAt: number | null;
};

export type PoolSettings = {
  /** `LEASE_SECONDS`, unless a test shortens it. */
  leaseSeconds: number;
  /** The cap on a workspace's live sessions. */
  maxSessionsPerWorkspace: number;
  /** The longest a start waits in line. */
  startWaitSeconds: number;
  /** Nothing is taken over or ended before this, so runners get one lease term after the app was down. */
  sweepFrom: number;
};

type Live = Pick<CloudSession, 'status'>;

/** Whether a lease takes one of its workspace's slots: its session is live, and it is held or offered for takeover. */
export function takesSlot(lease: RunnerLease, session: Live): boolean {
  return !isEnded(session.status) && (lease.runnerId !== null || lease.takeover);
}

export type SweepStep =
  | { kind: 'none' }
  | { kind: 'offer-takeover' }
  | { kind: 'end'; code: 'runner_lost' | 'start_waited_too_long' }
  | { kind: 'release-ended' };

const NONE: SweepStep = { kind: 'none' };
const RUNNER_LOST: SweepStep = { kind: 'end', code: 'runner_lost' };

/** What the sweep does with one lease at `now`. */
export function sweepStep(
  lease: RunnerLease,
  session: Live,
  now: number,
  settings: PoolSettings,
): SweepStep {
  if (now < settings.sweepFrom) return NONE;
  const takeoverOver = lease.renewedAt === null || lease.renewedAt + TAKEOVER_WITHIN_SECONDS <= now;
  if (lease.runnerId !== null) {
    if (lease.expiresAt === null || lease.expiresAt > now) return NONE;
    if (isEnded(session.status)) return { kind: 'release-ended' };
    if (lease.sandboxId === null || takeoverOver) return RUNNER_LOST;
    return { kind: 'offer-takeover' };
  }
  if (lease.takeover) {
    if (isEnded(session.status)) return { kind: 'release-ended' };
    return takeoverOver ? RUNNER_LOST : NONE;
  }
  if (isEnded(session.status)) return { kind: 'release-ended' };
  if (lease.queuedAt + settings.startWaitSeconds <= now) {
    return { kind: 'end', code: 'start_waited_too_long' };
  }
  return NONE;
}

/**
 * The code the sweep ends a live session with no lease with at `now`, or null while it may still
 * be put in line (or before `sweepFrom`, or for a session that ended). A `running` one always had a
 * lease, so it ends `runner_lost` at once; a `starting` one `runner_unreachable` once it was made
 * `startWaitSeconds` ago (its start never put in line, or its lease gone without its end).
 */
export function unleasedEnd(
  session: Pick<CloudSession, 'status' | 'createdAt'>,
  now: number,
  settings: PoolSettings,
): 'runner_lost' | 'runner_unreachable' | null {
  if (now < settings.sweepFrom || isEnded(session.status)) return null;
  if (session.status === 'running') return CELL_FAILURE_CODES.runnerLost;
  if (session.createdAt + settings.startWaitSeconds <= now) {
    return CELL_FAILURE_CODES.runnerUnreachable;
  }
  return null;
}

export type StartFacts = {
  runners: 'online' | 'offline';
  /** By a runner of the pool that asked within `RUNNERS_ONLINE_WITHIN_SECONDS`. */
  harnessesRun: Harness[];
  harnessesWithKeys: Harness[];
  repositories: Repository[] | 'unavailable';
};

export type StartRefusal =
  | 'runners_offline'
  | 'github_unavailable'
  | 'repository_not_covered'
  | 'no_model_key'
  | 'harness_not_run';

/**
 * The code an agent run's row is recorded `failed` with when its start is refused, and the one a
 * request for a factory's orchestrator is refused with: the refusal in the codes the app words.
 */
export const REFUSAL_CODES = {
  runners_offline: CELL_FAILURE_CODES.runnerUnavailable,
  github_unavailable: CELL_FAILURE_CODES.githubUnavailable,
  repository_not_covered: CELL_FAILURE_CODES.repositoryNotOffered,
  no_model_key: CELL_FAILURE_CODES.noModelKey,
  harness_not_run: CELL_FAILURE_CODES.harnessNotOffered,
} as const satisfies Readonly<Record<StartRefusal, CellFailureCode>>;

/** A refused start's code (`REFUSAL_CODES`). */
export type RefusalCode = (typeof REFUSAL_CODES)[StartRefusal];

/** Why a start can't be offered, checked in this order, or null. A start with no repository needs none. */
export function startRefusal(
  facts: StartFacts,
  start: { repository: Repository | null; harness: Harness },
): StartRefusal | null {
  if (facts.runners === 'offline') return 'runners_offline';
  if (start.repository !== null) {
    if (facts.repositories === 'unavailable') return 'github_unavailable';
    const wanted = start.repository.toLowerCase();
    if (!facts.repositories.some((covered) => covered.toLowerCase() === wanted)) {
      return 'repository_not_covered';
    }
  }
  if (!facts.harnessesWithKeys.includes(start.harness)) return 'no_model_key';
  if (!facts.harnessesRun.includes(start.harness)) return 'harness_not_run';
  return null;
}

/**
 * `repository` as the start's facts spell it, compared in any case, as `startRefusal` compares it:
 * how the workspace's GitHub connection lists it. Null when they list no such repository, or could
 * not be read.
 */
export function coveredSpelling(facts: StartFacts, repository: Repository): Repository | null {
  if (facts.repositories === 'unavailable') return null;
  const wanted = repository.toLowerCase();
  return facts.repositories.find((covered) => covered.toLowerCase() === wanted) ?? null;
}

/**
 * Why an unheld start still waits in line: its workspace runs as many sessions as the pool allows
 * it (`workspace_cap`), or no runner has had room for it since it was first offered
 * (`runner_room`).
 */
export const WAITING_REASONS = ['workspace_cap', 'runner_room'] as const;

export type Waiting = (typeof WAITING_REASONS)[number] | null;

/** Why an unheld start still waits, for the page; null for anything else. */
export function waitingOf(
  lease: RunnerLease,
  liveSlotsInWorkspace: number,
  now: number,
  settings: PoolSettings,
): Waiting {
  if (lease.runnerId !== null || lease.takeover) return null;
  if (liveSlotsInWorkspace >= settings.maxSessionsPerWorkspace) return 'workspace_cap';
  if (lease.queuedAt + OFFER_HOLD_SECONDS < now) return 'runner_room';
  return null;
}
