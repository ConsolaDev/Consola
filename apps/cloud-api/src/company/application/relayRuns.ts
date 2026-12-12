import type { Repository } from '@consola/runner-protocol';
import { isEnded } from '../domain/cloudSession.js';
import { availableToFactory, credentialHeaders, sealBinding } from '../domain/mcpConnections.js';
import type { ResolvedServer } from '../domain/mcpConnections.js';
import {
  RELAY_ANSWER_SECONDS,
  RELAY_TOKEN_MAX_AGE_SECONDS,
  toolsUnderGrant,
} from '../domain/relay.js';
import type {
  McpCallRecord,
  RelayCall,
  RelayGitToken,
  RelayResolve,
  RelayRun,
  RelaySessionResolve,
  RelaySessionTarget,
} from '../domain/relay.js';
import { GIT_TOKEN_REFRESH_SECONDS } from '../domain/runnerLease.js';
import type { GitPin } from '../domain/runnerLease.js';
import type {
  BoundSealer,
  ConnectionStore,
  RelayGitCredential,
  RelayTokens,
  RelayTokenStore,
} from './connectionPorts.js';
import type {
  Clock,
  CloudSessionStore,
  Ids,
  Log,
  RelayGitTokens,
  RelayModelKeyReader,
  SessionSecrets,
  SessionTokenOutcome,
} from './ports.js';

/*
 * A session's way to its credentials through the relay (`apps/relay`):
 *
 * - MCP connections for a factory run (CON-227): the app gives the run a token when it starts
 *   (`mint`), and keeps only its hash, with the servers and tools the run was given. The relay,
 *   which holds no database and no key, asks what a token reaches on a server (`resolve`) and
 *   reports the calls agents made (`recordCalls`).
 * - Model keys and narrowed GitHub tokens for any live cloud session (`mintSession` and
 *   `resolveSession`): the relay resolves a session's workspace model key (`target: 'model'`) or
 *   pinned, narrowed GitHub installation token (`target: 'git'`) without raw keys ever entering a
 *   runner or sandbox. Git tokens are cached sealed on `relay_token` and coalesced per session so
 *   concurrent resolves mint once.
 *
 * No report line holds a key, a header, a git token, a sealed value or a relay token: every line
 * names ids alone.
 */

/** What the relay's use cases need. */
export type RelayRunPorts = {
  store: ConnectionStore;
  /** Where each session's token is kept, by its hash. */
  tokens: RelayTokenStore;
  /** Makes a session's relay token. */
  tokenMaker: RelayTokens;
  /** Whether a session still runs, and its harness and repository. */
  sessions: Pick<CloudSessionStore, 'find'>;
  /** Null without `CONNECTION_SECRETS_KEY`: then no MCP key opens, and no server resolves. */
  sealer: BoundSealer | null;
  /** Opens a workspace's model key for a session's harness (`target: 'model'`). */
  modelKeys?: RelayModelKeyReader | null;
  /** Pins and mints a session's narrowed GitHub token (`target: 'git'`). Null without a GitHub App. */
  gitTokens?: RelayGitTokens | null;
  /** Seals and opens a session's cached git token (`SESSION_SECRETS_KEY`). */
  sessionSealer?: SessionSecrets | null;
  /**
   * Ends a session `failed` (`repository_not_offered`) and asks its lease to stop when its GitHub
   * installation is disconnected or refuses a mint.
   */
  failSessionRepository?: (workspaceId: string, sessionId: string) => Promise<void>;
  clock: Clock;
  /** A recorded call's id. */
  ids: Ids;
  /** Hears what went wrong, by ids alone, one line each. */
  log: Log;
};

/** A factory run's start, as `mint` keeps it. */
export type RelayRunStart = {
  workspaceId: string;
  sessionId: string;
  factoryId: string;
  servers: ResolvedServer[];
};

/** Any cloud session's start (interactive or factory run), as `mintSession` keeps it. */
export type RelaySessionStart = {
  workspaceId: string;
  sessionId: string;
  factoryId?: string | null;
  servers?: readonly ResolvedServer[];
  gitPin?: GitPin | null;
  gitToken?: RelayGitToken | null;
};

/**
 * What a token reaches on a server: `resolved`, with the answer; `unknown` for a token or server
 * the run does not have, a connection gone or no longer granted to the run's factory, or none of
 * the run's tools left under the grant as it is now; `ended` once the run's session ended;
 * `unavailable` when the connection's key does not open.
 */
export type RelayResolving =
  | { kind: 'resolved'; answer: RelayResolve }
  | { kind: 'unknown' }
  | { kind: 'ended' }
  | { kind: 'unavailable' };

/**
 * What a session's token reaches for a `model` or `git` target: `resolved`, with the answer;
 * `unknown` for a token the app did not make, a missing model key, a session with no repository,
 * or an uncovered repository; `ended` once the session ended, the token passed its 12-hour cap,
 * or the GitHub installation was disconnected; `unavailable` when a key does not open, GitHub or
 * sealing is not configured, or GitHub does not answer.
 */
export type RelaySessionResolving =
  | { kind: 'resolved'; answer: RelaySessionResolve }
  | { kind: 'unknown' }
  | { kind: 'ended' }
  | { kind: 'unavailable' };

const UNKNOWN = { kind: 'unknown' } as const;
const ENDED = { kind: 'ended' } as const;
const UNAVAILABLE = { kind: 'unavailable' } as const;

/** What a git mint refusal says of the session: its repository is no longer the workspace's. */
const GONE_FROM_WORKSPACE: ReadonlySet<Extract<SessionTokenOutcome, { kind: 'refused' }>['why']> =
  new Set(['installation-gone', 'installation-not-found', 'not-covered', 'refused']);

const runKey = (workspaceId: string, sessionId: string) => JSON.stringify([workspaceId, sessionId]);

export function createRelayRuns(ports: RelayRunPorts) {
  const { store, tokens } = ports;
  const at = (seconds: number) => new Date(seconds * 1000).toISOString();
  /** Coalesces concurrent `target: 'git'` resolves for one session into a single GitHub mint. */
  const inFlightGit = new Map<string, Promise<RelaySessionResolving>>();

  function buildRun(input: RelaySessionStart): RelayRun {
    const run: RelayRun = {
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      factoryId: input.factoryId ?? null,
      servers: (input.servers ?? []).map((server) => ({ ...server, tools: [...server.tools] })),
      createdAt: at(ports.clock.nowSeconds()),
    };
    if (input.gitPin != null) run.gitPin = { ...input.gitPin };
    if (input.gitToken != null) run.gitToken = { ...input.gitToken };
    return run;
  }

  async function mintSession(input: RelaySessionStart): Promise<{ token: string }> {
    const { token, hash } = ports.tokenMaker.mint();
    await tokens.upsert(buildRun(input), hash);
    return { token };
  }

  async function failRepository(workspaceId: string, sessionId: string): Promise<void> {
    if (!ports.failSessionRepository) return;
    try {
      await ports.failSessionRepository(workspaceId, sessionId);
    } catch (error) {
      ports.log.error(
        `Could not end session ${sessionId} after its repository became unavailable.`,
        { workspaceId, sessionId, err: error },
      );
    }
  }

  async function resolveGit(
    initialRun: RelayRun,
    tokenHash: string,
    repository: Repository,
    gitTokens: RelayGitTokens,
    sessionSealer: SessionSecrets,
  ): Promise<RelaySessionResolving> {
    const { workspaceId, sessionId } = initialRun;
    const gitUntil = (nowSeconds: number, expiresAt: number) =>
      at(Math.max(nowSeconds, Math.min(nowSeconds + RELAY_ANSWER_SECONDS, expiresAt - 60)));

    let run = initialRun;
    let pin = run.gitPin ?? null;
    if (pin === null) {
      const pinned = await gitTokens.pin(workspaceId, repository);
      if (pinned.kind === 'not-covered') return UNKNOWN;
      if (pinned.kind === 'unavailable') {
        ports.log.warn(`GitHub did not answer while pinning session ${sessionId}'s repository.`, {
          workspaceId,
          sessionId,
        });
        return UNAVAILABLE;
      }
      pin = pinned.pin;
    }

    if (!(await gitTokens.ownsInstallation(workspaceId, pin.installationId))) {
      ports.log.warn(
        `Session ${sessionId} ends: installation ${pin.installationId} is no longer connected to workspace ${workspaceId}.`,
        { workspaceId, sessionId },
      );
      await failRepository(workspaceId, sessionId);
      return ENDED;
    }

    const tryCached = (candidate: RelayRun, nowSeconds: number): RelaySessionResolving | null => {
      const cached = candidate.gitToken ?? null;
      if (cached === null || cached.expiresAt - nowSeconds < GIT_TOKEN_REFRESH_SECONDS) {
        return null;
      }
      const opened = sessionSealer.open(cached.sealed);
      if (opened === null) return null;
      return {
        kind: 'resolved',
        answer: {
          target: 'git',
          sessionId,
          workspaceId,
          repository,
          token: opened,
          expiresAt: at(cached.expiresAt),
          until: gitUntil(nowSeconds, cached.expiresAt),
        },
      };
    };

    const cachedNow = tryCached(run, ports.clock.nowSeconds());
    if (cachedNow !== null) return cachedNow;

    // Re-read once before minting so another caller or instance that saved a fresh token while we
    // awaited above is reused without minting a second GitHub installation token.
    const latest = await tokens.findByHash(tokenHash);
    if (latest !== null) {
      run = latest;
      const cachedAfter = tryCached(run, ports.clock.nowSeconds());
      if (cachedAfter !== null) return cachedAfter;
      if (run.gitPin != null) pin = run.gitPin;
    }

    const minted = await gitTokens.mint(workspaceId, pin);
    if (minted.kind === 'minted') {
      const tokenSealed = sessionSealer.seal(minted.token);
      await tokens.saveGitCredential(workspaceId, sessionId, {
        installationId: pin.installationId,
        repositoryId: pin.repositoryId,
        tokenSealed,
        tokenExpiresAt: minted.expiresAt,
      });
      return {
        kind: 'resolved',
        answer: {
          target: 'git',
          sessionId,
          workspaceId,
          repository,
          token: minted.token,
          expiresAt: at(minted.expiresAt),
          until: gitUntil(ports.clock.nowSeconds(), minted.expiresAt),
        },
      };
    }

    if (minted.kind === 'refused' && GONE_FROM_WORKSPACE.has(minted.why)) {
      ports.log.warn(
        `Session ${sessionId} ends: its repository is no longer the workspace's (installation ${pin.installationId}, ${minted.why}).`,
        { workspaceId, sessionId },
      );
      await failRepository(workspaceId, sessionId);
      return ENDED;
    }

    const why = minted.kind === 'refused' ? minted.why : minted.kind;
    ports.log.warn(`No git token for session ${sessionId} (${why}): the relay got none.`, {
      workspaceId,
      sessionId,
    });
    return UNAVAILABLE;
  }

  return {
    /**
     * Gives a run its relay token, for the servers its agents were given as it started (what
     * `serversForRun` resolved), and keeps the token's hash alone. A second token for one session
     * throws.
     */
    async mint(input: RelayRunStart): Promise<{ token: string }> {
      const { token, hash } = ports.tokenMaker.mint();
      await tokens.insert(buildRun(input), hash);
      return { token };
    },

    /**
     * Gives any cloud session (interactive or factory run) its relay token, keeping only its
     * SHA-256 hash on `relay_token` with optional factory/servers, git pin and warmed sealed git
     * token. Upserts `(workspaceId, sessionId)` so a claim retry or re-mint after key rotation
     * lands safely.
     */
    mintSession,

    /** The session's `relay_token` row, or null when none exists yet. */
    findSession(workspaceId: string, sessionId: string): Promise<RelayRun | null> {
      return tokens.findForSession(workspaceId, sessionId);
    },

    /** Saves a warmed/refreshed sealed git credential onto the session's `relay_token` row. */
    saveGitCredential(
      workspaceId: string,
      sessionId: string,
      credential: RelayGitCredential,
    ): Promise<void> {
      return tokens.saveGitCredential(workspaceId, sessionId, credential);
    },

    /**
     * Resolves a live cloud session's model key (`target: 'model'`) or narrowed GitHub token
     * (`target: 'git'`) from its relay token's hash. Checked in order: the token is one the app
     * made (`unknown`); its session is live (`starting` or `running`) and belongs to the token's
     * workspace (`ended`); the token is under `RELAY_TOKEN_MAX_AGE_SECONDS` (`ended`); then the
     * target credential.
     */
    async resolveSession(
      tokenHash: string,
      target: RelaySessionTarget,
    ): Promise<RelaySessionResolving> {
      const run = await tokens.findByHash(tokenHash);
      if (run === null) return UNKNOWN;
      const { workspaceId, sessionId } = run;
      const session = await ports.sessions.find(sessionId);
      if (session === null || session.workspaceId !== workspaceId || isEnded(session.status)) {
        return ENDED;
      }
      const nowSeconds = ports.clock.nowSeconds();
      const nowMs = nowSeconds * 1000;
      const createdAtMs = Date.parse(run.createdAt);
      if (
        !Number.isFinite(createdAtMs) ||
        nowMs - createdAtMs >= RELAY_TOKEN_MAX_AGE_SECONDS * 1000
      ) {
        return ENDED;
      }

      if (target === 'model') {
        const modelKeys = ports.modelKeys ?? null;
        if (modelKeys === null) return UNAVAILABLE;
        const read = await modelKeys.readKeyFor(workspaceId, session.harness);
        switch (read.kind) {
          case 'not_set':
            return UNKNOWN;
          case 'unavailable':
            ports.log.warn(
              `Workspace ${workspaceId}'s model key for ${session.harness} did not open, so session ${sessionId} got none.`,
              { workspaceId, sessionId },
            );
            return UNAVAILABLE;
          case 'ok':
            return {
              kind: 'resolved',
              answer: {
                target: 'model',
                sessionId,
                workspaceId,
                harness: session.harness,
                apiKey: read.key,
                until: at(nowSeconds + RELAY_ANSWER_SECONDS),
              },
            };
        }
      }

      const { repository } = session;
      if (repository === null) return UNKNOWN;
      const gitTokens = ports.gitTokens ?? null;
      const sessionSealer = ports.sessionSealer ?? null;
      if (gitTokens === null || sessionSealer === null) return UNAVAILABLE;

      const key = runKey(workspaceId, sessionId);
      const existing = inFlightGit.get(key);
      if (existing !== undefined) return existing;
      const pending = resolveGit(run, tokenHash, repository, gitTokens, sessionSealer).finally(
        () => {
          if (inFlightGit.get(key) === pending) inFlightGit.delete(key);
        },
      );
      inFlightGit.set(key, pending);
      return pending;
    },

    /**
     * What the token whose hash is `tokenHash` reaches on `server`, checked in this order: the
     * token is one the app made; its session has not ended (`starting` or `running`); the run has
     * a factory and was given the server; its connection is still there, and still granted to the
     * run's factory (a factory's own connection has its grant too); some of its tools are left
     * under the grant as it is now (`toolsUnderGrant`); its key opens. The tools are those the run
     * was given as it started, never more, that the checked list still has: a grant lowered to
     * `read`, or a server the file named bare, keeps only those the list marks read-only, and no
     * list read keeps none. The connection's health is not asked: it is the last check's word, and
     * a server unreachable then may answer now. A key that does not open leaves the connection
     * `needs_reconnect`.
     */
    async resolve(tokenHash: string, server: string): Promise<RelayResolving> {
      const run = await tokens.findByHash(tokenHash);
      if (run === null) return UNKNOWN;
      const { workspaceId, sessionId, factoryId } = run;
      const session = await ports.sessions.find(sessionId);
      if (session === null || session.workspaceId !== workspaceId || isEnded(session.status)) {
        return ENDED;
      }
      if (factoryId === null) return UNKNOWN;
      const given = run.servers.find((each) => each.name === server);
      if (given === undefined) return UNKNOWN;
      const { connectionId } = given;
      const [connection, grants, lists] = await Promise.all([
        store.findMcp(workspaceId, connectionId),
        store.grants(workspaceId),
        store.toolLists(workspaceId),
      ]);
      if (connection === null) return UNKNOWN;
      const [available] = availableToFactory(factoryId, [connection], grants, lists);
      if (available === undefined) return UNKNOWN;
      const tools = toolsUnderGrant(given, available);
      if (tools.length === 0) return UNKNOWN;
      const about = `MCP connection ${connectionId} (workspace ${workspaceId}, session ${sessionId})`;
      const { sealer } = ports;
      if (sealer === null) {
        ports.log.warn(
          `${about}: no key opens without CONNECTION_SECRETS_KEY, so the relay got none.`,
          { workspaceId, connectionId, sessionId },
        );
        return UNAVAILABLE;
      }
      const secret = await store.secretOf(workspaceId, connectionId);
      const apiKey =
        secret === null
          ? null
          : sealer.open(secret.sealed, sealBinding(workspaceId, connectionId, 'api_token'));
      if (apiKey === null) {
        await store.setHealth(workspaceId, connectionId, 'needs_reconnect');
        ports.log.warn(
          `${about} needs reconnecting: its key does not open, so the relay got none.`,
          {
            workspaceId,
            connectionId,
            sessionId,
          },
        );
        return UNAVAILABLE;
      }
      return {
        kind: 'resolved',
        answer: {
          sessionId,
          workspaceId,
          factoryId,
          connectionId,
          url: connection.settings.url,
          headers: credentialHeaders(connection.settings, apiKey),
          tools,
          until: at(ports.clock.nowSeconds() + RELAY_ANSWER_SECONDS),
        },
      };
    },

    /**
     * Records the calls the relay reports, each with an id of its own and its run's factory. A
     * call is dropped, and counted in one report line, when its session has no token in its
     * workspace, has no factory, the run was not given its connection, or the connection is gone.
     * Of the lists kept (`tool` null), the newest live tool list per connection is noted
     * (`noteLiveHash`), equal to the checked one or not, but only when its list started after both
     * the last Check and the live note already kept: the connection's page says its server's tools
     * changed while the two differ, and stops saying it when they match again. A hash on a call is
     * not noted: only a list says what it read, and when, so a call made after a Check never brings
     * back what its session listed before it. The calls and the notes are one transaction, so a
     * report sent again after a failure records its calls once. Throws when the database does not
     * answer; the relay reports the calls again.
     */
    async recordCalls(calls: readonly RelayCall[]): Promise<void> {
      if (calls.length === 0) return;
      const sessionIds = [...new Set(calls.map((call) => call.sessionId))];
      const runs = new Map(
        (await tokens.findForSessions(sessionIds)).map((run) => [
          runKey(run.workspaceId, run.sessionId),
          run,
        ]),
      );
      const workspaceIds = [...new Set(calls.map((call) => call.workspaceId))];
      const known = new Map(
        await Promise.all(
          workspaceIds.map(async (workspaceId) => {
            const held = await store.listMcp(workspaceId);
            const ids = new Set(held.map((connection) => connection.connectionId));
            return [workspaceId, { ids }] as const;
          }),
        ),
      );

      const kept: McpCallRecord[] = [];
      /** The newest live hash per connection, by workspace and connection. */
      const live = new Map<string, { call: RelayCall; liveHash: string }>();
      for (const call of calls) {
        const run = runs.get(runKey(call.workspaceId, call.sessionId));
        const held = known.get(call.workspaceId);
        const given = run?.servers.some((server) => server.connectionId === call.connectionId);
        if (
          run === undefined ||
          run.factoryId === null ||
          held === undefined ||
          !given ||
          !held.ids.has(call.connectionId)
        ) {
          continue;
        }
        const { liveHash, ...rest } = call;
        kept.push({ ...rest, callId: ports.ids.newId(), factoryId: run.factoryId });
        // A list's hash alone: a call's would be its session's last list, read before it.
        if (liveHash === null || call.tool !== null) continue;
        const key = runKey(call.workspaceId, call.connectionId);
        const newest = live.get(key);
        if (
          newest === undefined ||
          Date.parse(call.startedAt) >= Date.parse(newest.call.startedAt)
        ) {
          live.set(key, { call, liveHash });
        }
      }

      const notes = [...live.values()].map(({ call, liveHash }) => ({
        workspaceId: call.workspaceId,
        connectionId: call.connectionId,
        liveHash,
        seenAt: call.startedAt,
      }));
      await store.recordCalls(kept, notes);
      const dropped = calls.length - kept.length;
      if (dropped > 0) {
        ports.log.warn(
          `Dropped ${dropped} of ${calls.length} calls the relay reported: their run, or its connection, is not here.`,
        );
      }
    },
  };
}

/** The relay's use cases, as `createRelayRuns` makes them. */
export type RelayRuns = ReturnType<typeof createRelayRuns>;
