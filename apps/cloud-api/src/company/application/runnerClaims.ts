import type {
  GitToken,
  LeaseCall,
  Renewal,
  SessionClaim,
  SessionStart,
} from '@consola/runner-protocol';
import { CELL_FAILURE_CODES } from '../domain/cloudSession.js';
import type { CellFailureCode } from '../domain/cloudSession.js';
import { GIT_TOKEN_REFRESH_SECONDS } from '../domain/runnerLease.js';
import type { GitPin, RunnerLease } from '../domain/runnerLease.js';
import type {
  GitTokenToKeep,
  ModelKeyReader,
  PoolPorts,
  SessionGitTokens,
  SessionTokenOutcome,
} from './ports.js';
import { claimLease, endFailed, renewHeldLease } from './runnerPool.js';
import { openRunRelay } from './runRelay.js';
import type { Claimed } from './runnerPool.js';

/*
 * What a runner of the shared pool is handed with a session's lease: at the claim, all it needs to
 * run the session (the start, the workspace's model key and a git token for the session's
 * repository); at each renewal, a fresh git token when the last one runs low. The key and every
 * token are secrets: they reach the claim's and the renewal's answers alone, never a log line, a
 * session's row or its record. "Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38, "Credentials
 * come with each start".
 */

/**
 * What a claim and a renewal need: the pool's ports, the workspace's model keys, the sessions'
 * git tokens, and the pass key's public half, which every start hands the session's host.
 */
export type ClaimPorts = PoolPorts & {
  modelKeys: ModelKeyReader;
  gitTokens: SessionGitTokens;
  passPublicKeyPem: string;
};

export type ClaimSessionAnswer =
  | { kind: 'claimed'; claim: SessionClaim }
  | { kind: 'taken' }
  | { kind: 'ended' }
  | { kind: 'unavailable' };

const TAKEN = { kind: 'taken' } as const;
const ENDED = { kind: 'ended' } as const;
const UNAVAILABLE = { kind: 'unavailable' } as const;

/**
 * What reading a session's git token at its claim came to: one minted now (`token`), to keep on
 * the lease, or the one the lease keeps from this claim made before (`kept`).
 */
type TokenRead =
  | { kind: 'token'; pin: GitPin; token: GitToken }
  | { kind: 'kept'; token: GitToken }
  | { kind: 'refused' }
  | { kind: 'unavailable' };

/**
 * A runner's claim of the session it was offered (`claimLease`), answered with what it needs to
 * run it, in this order:
 *
 * - the claim itself: `taken` or `ended` as `claimLease` answers them;
 * - the workspace's model key for the session's harness (`keyFor`, by the lease's workspace, the
 *   app's own record): with none, the session ends `failed`, `no_model_key`, the runner's claim is
 *   let go, and the answer is `ended`;
 * - an agent run's relay, opened (`openRunRelay`): one that cannot be opened ends the session
 *   `failed`, `connections_unresolved`, the same way;
 * - for a session with a repository, its pin (the lease's, else `pin` finds it) and a token for it
 *   (`mint`), kept on the lease, sealed, with when it runs out (`pinGit`), or the token the lease
 *   keeps from this same claim made before (`keptAtClaim`): a repository no installation of
 *   the workspace covers now, or a token GitHub refuses, ends the session `failed`,
 *   `repository_not_offered`, the same way. GitHub not answering is `unavailable`, and the runner
 *   claims again; a start (never a takeover) whose GitHub has not answered for half a lease term
 *   since its claim (`renewedAt`, which a claim made again leaves as it was) ends `failed`,
 *   `github_unavailable`, the same way, so the person reads why rather than `runner_lost`.
 *
 * A claim made again by the runner that made it (its answer lost on the wire, or a runner that
 * claims again while the app does not answer) is answered the same lease and, while it has
 * `GIT_TOKEN_REFRESH_SECONDS` left, the same token: never one minted again, which would leave the
 * one before live for its hour with nobody holding it. The agent run is the one the start was
 * queued with (`claimed.agentRun`, its relay opened), never read from the session's row.
 */
export async function claimSession(
  ports: ClaimPorts,
  sessionId: string,
  call: LeaseCall,
): Promise<ClaimSessionAnswer> {
  const answer = await claimLease(ports, sessionId, call);
  if (answer.kind !== 'claimed') return answer;
  const { claimed } = answer;
  const { lease, session } = claimed;

  const modelKey = await ports.modelKeys.keyFor(lease.workspaceId, session.harness);
  if (modelKey === null) {
    return endClaimed(ports, claimed, call, CELL_FAILURE_CODES.noModelKey);
  }

  // An agent run's way to its MCP servers, kept sealed apart from it: one that cannot be opened
  // (its key rotated since) ends the run, as one whose servers cannot be reached does.
  const opened = openRunRelay(ports.sessionSecrets, claimed.agentRun, claimed.relay);
  if (!opened.ok) {
    ports.log.warn(
      `Session ${session.id}'s relay could not be opened at its claim: it ends failed.`,
      {
        sessionId: session.id,
      },
    );
    return endClaimed(ports, claimed, call, CELL_FAILURE_CODES.connectionsUnresolved);
  }

  let gitToken: GitToken | null = null;
  if (session.repository !== null) {
    const read = await tokenAtClaim(ports, claimed, session.repository);
    if (read.kind === 'refused') {
      return endClaimed(ports, claimed, call, CELL_FAILURE_CODES.repositoryNotOffered);
    }
    if (read.kind === 'unavailable') {
      const since = ports.clock.nowSeconds() - (lease.renewedAt ?? lease.queuedAt);
      if (lease.takeover || since < ports.settings.leaseSeconds / 2) return UNAVAILABLE;
      return endClaimed(ports, claimed, call, CELL_FAILURE_CODES.githubUnavailable);
    }
    // At a held number the holder is fixed: a pin that does not land means the lease moved on.
    if (
      read.kind === 'token' &&
      !(await ports.leases.pinGit(sessionId, lease.number, read.pin, toKeep(ports, read.token)))
    ) {
      return TAKEN;
    }
    gitToken = read.token;
  }

  const start: SessionStart = {
    type: 'session.start',
    sessionId: session.id,
    workspaceId: session.workspaceId,
    harness: session.harness,
    passPublicKeyPem: ports.passPublicKeyPem,
  };
  // A session with no repository leaves the protocol's `repository` out.
  if (session.repository !== null) start.repository = session.repository;
  if (opened.agentRun !== null) start.agentRun = opened.agentRun;
  return {
    kind: 'claimed',
    claim: {
      lease: lease.number,
      leaseExpiresAt: expiryOf(lease),
      start,
      modelKey,
      gitToken,
      takeover: claimed.takeover,
    },
  };
}

/**
 * The session's pin (the lease's, else found now) and a token minted for it; or, for a claim made
 * again, the token the lease keeps from it (`keptAtClaim`), with no call to GitHub.
 */
async function tokenAtClaim(
  ports: ClaimPorts,
  claimed: Claimed,
  repository: string,
): Promise<TokenRead> {
  const { lease } = claimed;
  const kept = keptAtClaim(ports, claimed);
  if (kept !== null) return { kind: 'kept', token: kept };
  let pin = lease.gitPin;
  if (pin === null) {
    const pinned = await ports.gitTokens.pin(lease.workspaceId, repository);
    if (pinned.kind === 'not-covered') return { kind: 'refused' };
    if (pinned.kind === 'unavailable') return { kind: 'unavailable' };
    pin = pinned.pin;
  }
  const minted = await ports.gitTokens.mint(lease.workspaceId, pin);
  if (minted.kind === 'refused') return { kind: 'refused' };
  if (minted.kind === 'unavailable') return { kind: 'unavailable' };
  return { kind: 'token', pin, token: { token: minted.token, expiresAt: minted.expiresAt } };
}

/**
 * The token the lease keeps, opened, when this claim was answered it before: kept at the lease's
 * own number (a claim made again, never a takeover, whose claim moves the number on), for the pin
 * it holds, with `GIT_TOKEN_REFRESH_SECONDS` left at least, so the runner gets no shorter token
 * than a renewal would replace. Null otherwise, or when the sealer is gone or cannot open it (a key
 * rotated meanwhile): a token is minted then, as at a first claim.
 */
function keptAtClaim(ports: ClaimPorts, claimed: Claimed): GitToken | null {
  const { lease, gitToken: kept } = claimed;
  if (kept === null || ports.sessionSecrets === null || lease.gitPin === null) return null;
  if (kept.number !== lease.number) return null;
  if (kept.expiresAt - ports.clock.nowSeconds() < GIT_TOKEN_REFRESH_SECONDS) return null;
  const token = ports.sessionSecrets.open(kept.sealed);
  return token === null ? null : { token, expiresAt: kept.expiresAt };
}

/**
 * A token as the lease keeps it: sealed under the session secrets key, or, with no sealer (a
 * deployment with no runner configured has none), not kept, so a claim made again mints.
 */
function toKeep(ports: ClaimPorts, token: GitToken): GitTokenToKeep {
  return {
    expiresAt: token.expiresAt,
    sealed: ports.sessionSecrets === null ? null : ports.sessionSecrets.seal(token.token),
  };
}

/**
 * Ends a claimed session `failed` with `code` (a compare-and-set on its status, as every end is:
 * one a person stopped meanwhile stays stopped), then lets go of the runner's own claim, at the
 * number it claimed, as `claimLease` lets go of its claim of a session that ended. The runner
 * never acted on the claim. Answers `ended`. A store that fails throws, and the runner claims
 * again.
 */
async function endClaimed(
  ports: ClaimPorts,
  claimed: Claimed,
  call: LeaseCall,
  code: CellFailureCode,
): Promise<{ kind: 'ended' }> {
  const { lease } = claimed;
  await endFailed(ports, lease.sessionId, code, ports.clock.nowSeconds());
  await ports.leases.release(lease.sessionId, call.runnerId, lease.number);
  ports.log.warn(`The pool ended session ${lease.sessionId} at its claim: ${code}.`, {
    sessionId: lease.sessionId,
  });
  return ENDED;
}

/** When a held lease runs out: a claimed or renewed lease always has a time. */
function expiryOf(lease: RunnerLease): number {
  if (lease.expiresAt === null) {
    throw new Error(
      `Session ${lease.sessionId}'s lease at ${lease.number} is held with no expiry.`,
    );
  }
  return lease.expiresAt;
}

/** A renewal's answer. A store that fails throws: the renewal itself never waits on GitHub. */
export type RenewSessionAnswer = { kind: 'renewed'; renewal: Renewal } | { kind: 'lost' };

/** What a mint that refused says of the session: its repository is no longer the workspace's. */
const GONE_FROM_WORKSPACE: ReadonlySet<Extract<SessionTokenOutcome, { kind: 'refused' }>['why']> =
  new Set(['installation-gone', 'installation-not-found', 'not-covered', 'refused']);

/**
 * Renews the lease its holder holds at its number (`renewHeldLease`): when it now runs out and
 * `stop` (a person asked, or the session ended). For a session that goes on, with a pinned
 * repository whose last token has less than `GIT_TOKEN_REFRESH_SECONDS` left, it brings a fresh
 * one, kept on the lease with when it runs out. A mint that says the repository is no longer the
 * workspace's (`GONE_FROM_WORKSPACE`) ends the session `failed`, `repository_not_offered`, asks
 * its lease to stop and answers `stop`; any other that fails (GitHub not answering, a token not as
 * asked, no app on this server, a store that failed) is logged by ids and the renewal goes on
 * without a token, which the next renewal tries again. `lost` when the runner does not hold the
 * lease at that number.
 */
export async function renewSession(
  ports: ClaimPorts,
  sessionId: string,
  call: LeaseCall,
): Promise<RenewSessionAnswer> {
  const renewed = await renewHeldLease(ports, sessionId, call);
  if (renewed.kind === 'lost') return renewed;
  const { lease, stop } = renewed;
  const renewal: Renewal = { leaseExpiresAt: expiryOf(lease), stop };
  if (stop || lease.gitPin === null) return { kind: 'renewed', renewal };
  const now = ports.clock.nowSeconds();
  if (
    lease.gitTokenExpiresAt !== null &&
    lease.gitTokenExpiresAt - now >= GIT_TOKEN_REFRESH_SECONDS
  ) {
    return { kind: 'renewed', renewal };
  }

  const fresh = await freshToken(ports, lease, lease.gitPin);
  switch (fresh.kind) {
    case 'token':
      return { kind: 'renewed', renewal: { ...renewal, gitToken: fresh.token } };
    case 'none':
      return { kind: 'renewed', renewal };
    case 'lost':
      return { kind: 'lost' };
    case 'gone': {
      await endFailed(ports, sessionId, CELL_FAILURE_CODES.repositoryNotOffered, now);
      await ports.leases.askStop(sessionId);
      return { kind: 'renewed', renewal: { ...renewal, stop: true } };
    }
  }
}

/**
 * A fresh token for the renewed lease's pin, kept on the lease (sealed, replacing the one before):
 * `none` when there is none to hand out now, logged by ids alone; `gone` when the repository is no
 * longer the workspace's; `lost` when the lease moved on before it was kept.
 */
async function freshToken(
  ports: ClaimPorts,
  lease: RunnerLease,
  pin: GitPin,
): Promise<{ kind: 'token'; token: GitToken } | { kind: 'none' | 'gone' | 'lost' }> {
  const about = `session ${lease.sessionId}'s lease at ${lease.number}`;
  let minted: SessionTokenOutcome;
  try {
    minted = await ports.gitTokens.mint(lease.workspaceId, pin);
  } catch (error) {
    ports.log.warn(
      `No fresh git token for ${about}: the mint failed. The next renewal tries again.`,
      {
        sessionId: lease.sessionId,
        err: error,
      },
    );
    return { kind: 'none' };
  }
  if (minted.kind === 'refused' && GONE_FROM_WORKSPACE.has(minted.why)) {
    ports.log.warn(
      `Session ${lease.sessionId} ends: its repository is no longer the workspace's (installation ${pin.installationId}, ${minted.why}).`,
      { sessionId: lease.sessionId },
    );
    return { kind: 'gone' };
  }
  if (minted.kind !== 'minted') {
    const why = minted.kind === 'refused' ? minted.why : minted.kind;
    ports.log.warn(`No fresh git token for ${about} (${why}): the next renewal tries again.`, {
      sessionId: lease.sessionId,
    });
    return { kind: 'none' };
  }
  const token = { token: minted.token, expiresAt: minted.expiresAt };
  try {
    if (!(await ports.leases.pinGit(lease.sessionId, lease.number, pin, toKeep(ports, token)))) {
      return { kind: 'lost' };
    }
  } catch (error) {
    ports.log.error(
      `No fresh git token for ${about}: it could not be kept. The next renewal tries again.`,
      { sessionId: lease.sessionId, err: error },
    );
    return { kind: 'none' };
  }
  return { kind: 'token', token };
}
