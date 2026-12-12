import type { LeaseCall, Renewal, SessionClaim, SessionStart } from '@consola/runner-protocol';
import { CELL_FAILURE_CODES } from '../domain/cloudSession.js';
import type { CellFailureCode } from '../domain/cloudSession.js';
import type { RelayGitToken, RelayRun } from '../domain/relay.js';
import { GIT_TOKEN_REFRESH_SECONDS } from '../domain/runnerLease.js';
import type { GitPin, RunnerLease } from '../domain/runnerLease.js';
import type { RelayGitCredential } from './connectionPorts.js';
import type { ModelKeyReader, PoolPorts, SessionGitTokens } from './ports.js';
import type { RelaySessionStart } from './relayRuns.js';
import { claimLease, endFailed, renewHeldLease } from './runnerPool.js';
import type { Claimed } from './runnerPool.js';

/*
 * What a runner of the shared pool is handed with a session's lease: at the claim, the start and
 * the session's relay address and token (`relay: { url, token }`) — NEVER raw workspace model keys
 * or GitHub installation tokens; at each renewal, only when the lease runs out and whether to
 * stop. The relay resolves model keys and short-lived narrowed git tokens on demand. The session's
 * relay token is a secret: it reaches the claim's answer alone, never a log line, a session's row
 * or its record.
 */

/** How a claim mints, inspects and warms a session's relay credentials. */
export type SessionRelayPort = {
  /** The relay origin handed to sandboxes (`RELAY_URL`). */
  url: string;
  mintSession(input: RelaySessionStart): Promise<{ token: string }>;
  findSession(workspaceId: string, sessionId: string): Promise<RelayRun | null>;
  saveGitCredential(
    workspaceId: string,
    sessionId: string,
    credential: RelayGitCredential,
  ): Promise<void>;
};

/**
 * What a claim needs: the pool's ports (including `sessionSecrets`), the workspace's model keys,
 * the sessions' git tokens (to pin & warm the grant at claim), the session relay port, and the
 * pass key's public half, which every start hands the session's host.
 */
export type ClaimPorts = PoolPorts & {
  modelKeys: ModelKeyReader;
  gitTokens: SessionGitTokens;
  relay: SessionRelayPort;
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
 * A runner's claim of the session it was offered (`claimLease`), answered with what it needs to
 * run it, in this order:
 *
 * - the claim itself: `taken` or `ended` as `claimLease` answers them;
 * - fail-fast check that the workspace has a model key for the session's harness (`keyFor`, by the
 *   lease's workspace, the app's own record): with none, the session ends `failed`, `no_model_key`,
 *   the runner's claim is let go, and the answer is `ended`. The raw model key is NEVER returned;
 * - for a session with a repository, pin its installation/repository and validate/warm the GitHub
 *   grant once (when no fresh cached token is on `relay_token` yet), sealing it onto `relay_token`
 *   so broken installations fail fast before creating a sandbox AND the sandbox's first clone gets
 *   an immediate cache hit. A repository no installation covers or a refused mint ends the session
 *   `failed`, `repository_not_offered`; GitHub not answering is `unavailable` until half a lease
 *   term passed since the start's claim (`renewedAt`), then `github_unavailable` (takeovers keep
 *   answering `unavailable`). The raw git token is NEVER returned;
 * - reuse the session's sealed relay token from `runner_lease.relay_token_sealed` when it opens
 *   and its `relay_token` row exists (idempotent retry at the same lease number OR a takeover),
 *   else mint/upsert a session relay token, seal it under `SESSION_SECRETS_KEY`, and persist it on
 *   `runner_lease`.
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

  const sealer = ports.sessionSecrets;
  if (sealer === null) {
    ports.log.error(
      `Session ${session.id} cannot be claimed without SESSION_SECRETS_KEY to seal its relay token.`,
      { sessionId: session.id, workspaceId: lease.workspaceId },
    );
    return UNAVAILABLE;
  }

  const existingRelayToken =
    claimed.relayTokenSealed !== null ? sealer.open(claimed.relayTokenSealed) : null;
  const existingRelayRow = await ports.relay.findSession(lease.workspaceId, session.id);

  let gitPin: GitPin | null = existingRelayRow?.gitPin ?? lease.gitPin;
  let warmGitToken: RelayGitToken | null = null;
  let needsSaveGitToExistingRow = false;

  if (session.repository !== null) {
    const now = ports.clock.nowSeconds();
    const cached = existingRelayRow?.gitToken ?? null;
    const hasFreshCachedGit =
      gitPin !== null &&
      cached !== null &&
      cached.expiresAt - now >= GIT_TOKEN_REFRESH_SECONDS &&
      sealer.open(cached.sealed) !== null;

    if (hasFreshCachedGit) {
      warmGitToken = cached;
    } else {
      if (gitPin === null) {
        const pinned = await ports.gitTokens.pin(lease.workspaceId, session.repository);
        if (pinned.kind === 'not-covered') {
          return endClaimed(ports, claimed, call, CELL_FAILURE_CODES.repositoryNotOffered);
        }
        if (pinned.kind === 'unavailable') {
          const since = ports.clock.nowSeconds() - (lease.renewedAt ?? lease.queuedAt);
          if (lease.takeover || since < ports.settings.leaseSeconds / 2) return UNAVAILABLE;
          return endClaimed(ports, claimed, call, CELL_FAILURE_CODES.githubUnavailable);
        }
        gitPin = pinned.pin;
      }

      const minted = await ports.gitTokens.mint(lease.workspaceId, gitPin);
      if (minted.kind === 'refused') {
        return endClaimed(ports, claimed, call, CELL_FAILURE_CODES.repositoryNotOffered);
      }
      if (minted.kind === 'unavailable') {
        const since = ports.clock.nowSeconds() - (lease.renewedAt ?? lease.queuedAt);
        if (lease.takeover || since < ports.settings.leaseSeconds / 2) return UNAVAILABLE;
        return endClaimed(ports, claimed, call, CELL_FAILURE_CODES.githubUnavailable);
      }
      warmGitToken = { sealed: sealer.seal(minted.token), expiresAt: minted.expiresAt };
      needsSaveGitToExistingRow = existingRelayToken !== null && existingRelayRow !== null;
    }
  }

  let relayToken: string;
  if (existingRelayToken !== null && existingRelayRow !== null) {
    if (needsSaveGitToExistingRow && gitPin !== null && warmGitToken !== null) {
      if ((await ports.leases.heldBy(sessionId, call.runnerId, lease.number)) === null) {
        return TAKEN;
      }
      await ports.relay.saveGitCredential(lease.workspaceId, session.id, {
        installationId: gitPin.installationId,
        repositoryId: gitPin.repositoryId,
        tokenSealed: warmGitToken.sealed,
        tokenExpiresAt: warmGitToken.expiresAt,
      });
    }
    relayToken = existingRelayToken;
  } else {
    // Re-check lease ownership before mutating `relay_token` so a claim delayed across a slow
    // GitHub call never overwrites a newer lease's token hash.
    if ((await ports.leases.heldBy(sessionId, call.runnerId, lease.number)) === null) {
      return TAKEN;
    }
    const minted = await ports.relay.mintSession({
      workspaceId: lease.workspaceId,
      sessionId: session.id,
      factoryId: existingRelayRow?.factoryId ?? session.origin?.factoryId ?? null,
      servers: existingRelayRow?.servers ?? [],
      gitPin,
      gitToken: warmGitToken,
    });
    const sealedRelay = sealer.seal(minted.token);
    if (!(await ports.leases.keepRelayToken(sessionId, lease.number, sealedRelay, gitPin))) {
      return TAKEN;
    }
    relayToken = minted.token;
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
  if (claimed.agentRun !== null) start.agentRun = claimed.agentRun;
  return {
    kind: 'claimed',
    claim: {
      lease: lease.number,
      leaseExpiresAt: expiryOf(lease),
      start,
      relay: { url: ports.relay.url, token: relayToken },
      takeover: claimed.takeover,
    },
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

/** A renewal's answer. A store that fails throws. */
export type RenewSessionAnswer = { kind: 'renewed'; renewal: Renewal } | { kind: 'lost' };

/**
 * Renews the lease its holder holds at its number (`renewHeldLease`): when it now runs out and
 * `stop` (a person asked, or the session ended). Git credentials are resolved and rotated by the
 * relay, so renewals never carry tokens. `lost` when the runner does not hold the lease at that
 * number.
 */
export async function renewSession(
  ports: PoolPorts,
  sessionId: string,
  call: LeaseCall,
): Promise<RenewSessionAnswer> {
  const renewed = await renewHeldLease(ports, sessionId, call);
  if (renewed.kind === 'lost') return renewed;
  const { lease, stop } = renewed;
  return { kind: 'renewed', renewal: { leaseExpiresAt: expiryOf(lease), stop } };
}
