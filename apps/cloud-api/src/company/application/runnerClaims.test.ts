import { createHash } from 'node:crypto';
import { isRelayToken, readRenewal, readSessionClaim } from '@consola/runner-protocol';
import type { AgentRun, Harness, Repository, WorkQuery } from '@consola/runner-protocol';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { createCloudSessionStore } from '../adapters/persistence/cloudSessions.js';
import { createConnectionStore } from '../adapters/persistence/connections.js';
import { relayTokens as relayTokensTable } from '../adapters/persistence/connectionTables.js';
import { createConversationRecordStore } from '../adapters/persistence/conversationRecords.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import { createRelayTokenStore } from '../adapters/persistence/relayTokenStore.js';
import { createRunnerLeaseStore } from '../adapters/persistence/runnerLeases.js';
import { createSandboxLinkStore } from '../adapters/persistence/sandboxLinks.js';
import { runnerLeases } from '../adapters/persistence/tables.js';
import { createRelayTokens } from '../adapters/relay/relayTokens.js';
import { createSecretSealer } from '../adapters/sealing/secretSealer.js';
import type { CloudSession } from '../domain/cloudSession.js';
import { GIT_TOKEN_REFRESH_SECONDS, SHARED_POOL } from '../domain/runnerLease.js';
import type { GitPin, PoolSettings } from '../domain/runnerLease.js';
import type {
  CloudSessionStore,
  GitPinAnswer,
  RelayGitTokens,
  RunnerLeaseStore,
  SessionTokenOutcome,
} from './ports.js';
import { createRelayRuns } from './relayRuns.js';
import type { RelayRuns } from './relayRuns.js';
import { claimSession, renewSession } from './runnerClaims.js';
import type { ClaimPorts } from './runnerClaims.js';
import { lookForWork, queueStart } from './runnerPool.js';

// A runner's claim of a session's start and its renewals, on the real stores (`runner_lease`,
// `relay_token`), with the workspace's model key and GitHub stood in for: claims hand out relay
// coordinates (`relay: { url, token }`) with ZERO raw model keys or git tokens, warm the git
// credential cache on `relay_token`, reuse the exact same relay token on retries and takeovers,
// and renewals carry `{ leaseExpiresAt, stop }` alone.

let close: () => Promise<void>;
let db: Awaited<ReturnType<typeof openTestDatabase>>['db'];
let sessions: CloudSessionStore;
let leases: RunnerLeaseStore;
let lines: MemoryLog;
let now: number;
let ports: ClaimPorts;
let relayRuns: RelayRuns;
let relayTokenHashOf: (token: string) => string;
/** The workspace's model keys, by harness: Claude's, unless a test takes it away. */
let keys: Map<Harness, string>;
let tokens: FakeTokens;

/** 2026-11-28T10:20:00Z, in seconds. */
const NOW = 1_795_861_200;
const LEASE_SECONDS = 90;

const SETTINGS: PoolSettings = {
  leaseSeconds: LEASE_SECONDS,
  maxSessionsPerWorkspace: 5,
  startWaitSeconds: 600,
  sweepFrom: 0,
};

// Stand-ins, never real credentials.
const MODEL_KEY = 'sprocket-model-key-0123456789';
const RELAY_SECRET = 'sprocket-relay-claims-secret-0123456789abcdef';
const RELAY_URL = 'https://relay.sprocket.test';
const PASS_PUBLIC_KEY_PEM =
  '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAc3Byb2NrZXQtcGFzcy1rZXktc3RhbmQtaW4=\n-----END PUBLIC KEY-----\n';
const PIN: GitPin = { installationId: 11, repositoryId: 101 };
/** The session secrets key, as `SESSION_SECRETS_KEY` holds one: 32 bytes in base64. Made up. */
const SESSION_SECRETS_KEY = Buffer.alloc(32, 7).toString('base64');

const AGENT_RUN: AgentRun = {
  agent: 'orchestrator',
  prompt: 'Review sprocket/catalog-portal#7.',
  agents: [{ name: 'reviewer', description: 'Reviews a change.', instructions: 'You review.' }],
  files: [{ path: 'factory.yml', content: 'repos:\n  - sprocket/catalog-portal\n' }],
};

type FakeTokens = RelayGitTokens & {
  pins: Array<[string, Repository]>;
  mints: Array<[string, GitPin]>;
  pinAnswer: GitPinAnswer;
  /** What every mint answers; `minted` hands a new token, an hour long, each time. */
  mintAnswer: 'minted' | Exclude<SessionTokenOutcome, { kind: 'minted' }>;
};

function fakeTokens(): FakeTokens {
  const fake: FakeTokens = {
    pins: [],
    mints: [],
    pinAnswer: { kind: 'ok', pin: PIN },
    mintAnswer: 'minted',
    async pin(workspaceId, repository) {
      fake.pins.push([workspaceId, repository]);
      return fake.pinAnswer;
    },
    async ownsInstallation() {
      return true;
    },
    async mint(workspaceId, pin) {
      fake.mints.push([workspaceId, pin]);
      if (fake.mintAnswer !== 'minted') return fake.mintAnswer;
      return {
        kind: 'minted',
        token: `ghs_sprocket${fake.mints.length}`,
        expiresAt: now + 3600,
        workflows: false,
      };
    },
  };
  return fake;
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  sessions = createCloudSessionStore(db);
  leases = createRunnerLeaseStore(db);
  lines = memoryLog();
  now = NOW;
  keys = new Map([['claude', MODEL_KEY]]);
  tokens = fakeTokens();
  const sessionSecrets = createSecretSealer(SESSION_SECRETS_KEY, 'SESSION_SECRETS_KEY');
  const relayTokenMaker = createRelayTokens(RELAY_SECRET);
  relayTokenHashOf = relayTokenMaker.hashOf;
  let callIds = 0;
  relayRuns = createRelayRuns({
    store: createConnectionStore(db),
    tokens: createRelayTokenStore(db),
    tokenMaker: relayTokenMaker,
    sessions,
    sealer: null,
    modelKeys: {
      readKeyFor: async (_workspaceId, harness) => {
        const key = keys.get(harness);
        return key === undefined ? { kind: 'not_set' } : { kind: 'ok', key };
      },
    },
    gitTokens: tokens,
    sessionSealer: sessionSecrets,
    clock: { nowSeconds: () => now },
    ids: { newId: () => `call-${++callIds}` },
    log: lines.log,
  });
  ports = {
    leases,
    sessions,
    records: createConversationRecordStore(db),
    links: createSandboxLinkStore(db),
    clock: { nowSeconds: () => now },
    settings: SETTINGS,
    // A pool always has one: `RUNNER_SECRET` comes with `SESSION_SECRETS_KEY`.
    sessionSecrets,
    log: lines.log,
    sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
    wake: () => {},
    modelKeys: {
      keyFor: async (_workspaceId, harness) => keys.get(harness) ?? null,
      harnessesWithKeys: async () => [...keys.keys()],
    },
    gitTokens: tokens,
    relay: {
      url: RELAY_URL,
      mintSession: relayRuns.mintSession,
      findSession: relayRuns.findSession,
      saveGitCredential: relayRuns.saveGitCredential,
    },
    passPublicKeyPem: PASS_PUBLIC_KEY_PEM,
  };
});

afterEach(async () => {
  await close();
});

/** A person's session on a repository, started in the shared pool: it names no runner. */
const session = (id: string, over: Partial<CloudSession> = {}): CloudSession => ({
  id,
  workspaceId: 'acme',
  personId: 'person-1',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'starting',
  title: null,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: null,
  createdAt: NOW - 60,
  endedAt: null,
  origin: null,
  agentRun: null,
  ...over,
});

const QUERY: WorkQuery = { runnerId: 'runner-a', slots: 2, harnesses: ['claude'], takeovers: true };

/** Records the session, puts its start in line and offers it to runner-a, at lease 0. */
async function offered(
  id = 's-1',
  over: Partial<CloudSession> = {},
  agentRun: AgentRun | null = null,
): Promise<void> {
  const started = session(id, over);
  await sessions.insert(started);
  await queueStart(ports, started, agentRun);
  expect(await lookForWork(ports, QUERY)).toEqual({
    kind: 'start',
    sessionId: id,
    lease: 0,
    takeover: false,
  });
}

const CALL = { runnerId: 'runner-a', lease: 0 };

/** The claim as the runner reads it: through JSON, with the protocol's reader. */
function asTheRunnerReads(answer: Awaited<ReturnType<typeof claimSession>>, sessionId = 's-1') {
  if (answer.kind !== 'claimed') throw new Error(`not claimed: ${answer.kind}`);
  const read = readSessionClaim(JSON.parse(JSON.stringify(answer.claim)), sessionId);
  if (!read.ok) throw new Error(read.reason);
  return read.value;
}

describe('claimSession', () => {
  it('hands the runner the lease, start and relay coordinates — never modelKey or gitToken — and warms git cache on relay_token', async () => {
    await offered();
    const claim = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    expect(isRelayToken(claim.relay.token)).toBe(true);
    expect(claim).toEqual({
      lease: 1,
      leaseExpiresAt: NOW + LEASE_SECONDS,
      start: {
        type: 'session.start',
        sessionId: 's-1',
        workspaceId: 'acme',
        repository: 'sprocket/catalog-portal',
        harness: 'claude',
        passPublicKeyPem: PASS_PUBLIC_KEY_PEM,
      },
      relay: { url: RELAY_URL, token: claim.relay.token },
      takeover: null,
    });
    expect(JSON.stringify(claim)).not.toContain(MODEL_KEY);
    expect(JSON.stringify(claim)).not.toContain('ghs_');
    expect('modelKey' in claim).toBe(false);
    expect('gitToken' in claim).toBe(false);

    // Pinned and warmed once at claim.
    expect(tokens.pins).toEqual([['acme', 'sprocket/catalog-portal']]);
    expect(tokens.mints).toEqual([['acme', PIN]]);
    expect(await leases.heldBy('s-1', 'runner-a', 1)).toMatchObject({ gitPin: PIN });

    // Resolving git through the relay hits the warmed sealed cache with ZERO extra GitHub mints.
    const resolvedGit = await relayRuns.resolveSession(relayTokenHashOf(claim.relay.token), 'git');
    expect(resolvedGit).toMatchObject({
      kind: 'resolved',
      answer: { target: 'git', token: 'ghs_sprocket1', repository: 'sprocket/catalog-portal' },
    });
    expect(tokens.mints).toHaveLength(1);

    // Resolving model through the relay returns the workspace's model key.
    const resolvedModel = await relayRuns.resolveSession(
      relayTokenHashOf(claim.relay.token),
      'model',
    );
    expect(resolvedModel).toMatchObject({
      kind: 'resolved',
      answer: { target: 'model', apiKey: MODEL_KEY, harness: 'claude' },
    });
    expect(lines.messages()).toEqual([]);
  });

  it('answers a claim made again the exact same lease and relay token, with zero extra mints', async () => {
    await offered();
    const first = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    for (let attempt = 0; attempt < 5; attempt += 1) {
      now += 5;
      const again = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
      expect(again).toEqual(first);
    }
    expect(tokens.pins).toHaveLength(1);
    expect(tokens.mints).toEqual([['acme', PIN]]);

    // Sealed on `runner_lease` and hashed on `relay_token`; plaintext token never stored.
    const [leaseRow] = await db
      .select({ sealed: runnerLeases.relayTokenSealed })
      .from(runnerLeases)
      .where(eq(runnerLeases.sessionId, 's-1'));
    expect(leaseRow?.sealed).not.toBeNull();
    expect(leaseRow?.sealed).not.toContain(first.relay.token);
    expect(ports.sessionSecrets?.open(leaseRow?.sealed ?? ('' as never))).toBe(first.relay.token);

    const relayRows = await db.select().from(relayTokensTable);
    expect(JSON.stringify(relayRows)).not.toContain(first.relay.token);
    expect(JSON.stringify(relayRows)).not.toContain('ghs_sprocket1');
  });

  it('re-mints via upsert on retry when SESSION_SECRETS_KEY rotated so the sealed relay token no longer opens', async () => {
    await offered();
    const first = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    const rotatedSealer = createSecretSealer(Buffer.alloc(32, 9).toString('base64'));
    ports = { ...ports, sessionSecrets: rotatedSealer };
    now += 5;
    const again = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    expect(isRelayToken(again.relay.token)).toBe(true);
    expect(again.relay.token).not.toBe(first.relay.token);
    // Warmed under the new key too.
    expect(tokens.mints).toHaveLength(2);
    // Subsequent retry reuses the newly sealed token.
    now += 5;
    expect(asTheRunnerReads(await claimSession(ports, 's-1', CALL))).toEqual(again);
    expect(tokens.mints).toHaveLength(2);
  });

  it('answers unavailable when sessionSecrets is missing', async () => {
    ports = { ...ports, sessionSecrets: null };
    await offered();
    expect(await claimSession(ports, 's-1', CALL)).toEqual({ kind: 'unavailable' });
  });

  it("starts an agent run with the agent run its start was queued with, never the session's", async () => {
    await offered('s-1', {}, AGENT_RUN);
    const claim = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    expect(claim.start.agentRun).toEqual(AGENT_RUN);
  });

  it('hands a session with no repository a relay token, and asks GitHub nothing', async () => {
    await offered('s-1', { repository: null, personId: null }, AGENT_RUN);
    const claim = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    expect(isRelayToken(claim.relay.token)).toBe(true);
    expect(claim.relay.url).toBe(RELAY_URL);
    expect('repository' in claim.start).toBe(false);
    expect(tokens.pins).toEqual([]);
    expect(tokens.mints).toEqual([]);
  });

  it("answers another runner's claim taken, and a session that ended ended", async () => {
    await offered();
    expect(await claimSession(ports, 's-1', { runnerId: 'runner-b', lease: 0 })).toEqual({
      kind: 'claimed',
      claim: expect.anything(),
    });
    expect(await claimSession(ports, 's-1', CALL)).toEqual({ kind: 'taken' });
    expect(await claimSession(ports, 's-9', CALL)).toEqual({ kind: 'ended' });
  });

  it('ends the session no_model_key when the workspace has no key for its harness, and lets its lease go', async () => {
    keys.clear();
    await offered();
    expect(await claimSession(ports, 's-1', CALL)).toEqual({ kind: 'ended' });
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'failed',
      errorCode: 'no_model_key',
      endedAt: NOW,
    });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    expect(tokens.mints).toEqual([]);
    expect(await db.select().from(relayTokensTable)).toEqual([]);
  });

  it('ends the session repository_not_offered when no installation of the workspace covers its repository', async () => {
    tokens.pinAnswer = { kind: 'not-covered' };
    await offered();
    expect(await claimSession(ports, 's-1', CALL)).toEqual({ kind: 'ended' });
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'failed',
      errorCode: 'repository_not_offered',
    });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    expect(await db.select().from(relayTokensTable)).toEqual([]);
  });

  it('ends the session repository_not_offered when GitHub refuses its token', async () => {
    tokens.mintAnswer = { kind: 'refused', why: 'installation-gone' };
    await offered();
    expect(await claimSession(ports, 's-1', CALL)).toEqual({ kind: 'ended' });
    expect(await sessions.find('s-1')).toMatchObject({
      status: 'failed',
      errorCode: 'repository_not_offered',
    });
    expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    expect(await db.select().from(relayTokensTable)).toEqual([]);
  });

  for (const down of ['pin', 'mint'] as const) {
    it(`answers unavailable while GitHub does not answer the ${down}, and ends the start github_unavailable after half a lease term`, async () => {
      if (down === 'pin') tokens.pinAnswer = { kind: 'unavailable' };
      else tokens.mintAnswer = { kind: 'unavailable' };
      await offered();

      expect(await claimSession(ports, 's-1', CALL)).toEqual({ kind: 'unavailable' });
      // The runner claims again, and the lease is the same, still held by it.
      now += LEASE_SECONDS / 2 - 1;
      expect(await claimSession(ports, 's-1', CALL)).toEqual({ kind: 'unavailable' });
      expect(await sessions.find('s-1')).toMatchObject({ status: 'starting' });
      expect(await leases.heldBy('s-1', 'runner-a', 1)).toMatchObject({ renewedAt: NOW });

      // Half a lease term after the claim: the start ends with the real reason.
      now = NOW + LEASE_SECONDS / 2;
      expect(await claimSession(ports, 's-1', CALL)).toEqual({ kind: 'ended' });
      expect(await sessions.find('s-1')).toMatchObject({
        status: 'failed',
        errorCode: 'github_unavailable',
        endedAt: NOW + LEASE_SECONDS / 2,
      });
      expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
    });
  }

  it('hands a takeover the exact same relay token, reusing fresh git cache and refreshing stale cache without minting a second relay token', async () => {
    await offered();
    const first = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    expect(await leases.setSandbox('s-1', 1, 'sbx-sprocket-1')).toBe(true);
    expect(await sessions.update('s-1', 'starting', { status: 'running' })).toBe(true);
    expect(await leases.offerTakeover('s-1', 1, NOW + LEASE_SECONDS)).toBe(true);
    expect(await lookForWork(ports, { ...QUERY, runnerId: 'runner-b' })).toEqual({
      kind: 'start',
      sessionId: 's-1',
      lease: 2,
      takeover: true,
    });

    // Cached git token is still fresh: takeover needs zero extra GitHub calls and returns the exact
    // same relay token.
    const takeoverCall = { runnerId: 'runner-b', lease: 2 };
    const takeover = asTheRunnerReads(await claimSession(ports, 's-1', takeoverCall));
    expect(takeover).toMatchObject({
      lease: 3,
      relay: first.relay,
      takeover: { sandboxId: 'sbx-sprocket-1', startedAt: NOW - 60 },
    });
    expect(tokens.pins).toHaveLength(1);
    expect(tokens.mints).toHaveLength(1);

    // Advance past GIT_TOKEN_REFRESH_SECONDS and trigger a second takeover while GitHub is down:
    // takeover keeps answering unavailable (never ends github_unavailable), and once GitHub recovers
    // refreshes the cached git token while STILL keeping the exact same relay token.
    expect(await leases.offerTakeover('s-1', 3, NOW + LEASE_SECONDS)).toBe(true);
    expect(await lookForWork(ports, { ...QUERY, runnerId: 'runner-c' })).toEqual({
      kind: 'start',
      sessionId: 's-1',
      lease: 4,
      takeover: true,
    });
    now = NOW + 3600 - GIT_TOKEN_REFRESH_SECONDS + 1;
    tokens.mintAnswer = { kind: 'unavailable' };
    const secondTakeoverCall = { runnerId: 'runner-c', lease: 4 };
    expect(await claimSession(ports, 's-1', secondTakeoverCall)).toEqual({ kind: 'unavailable' });
    now += LEASE_SECONDS;
    expect(await claimSession(ports, 's-1', secondTakeoverCall)).toEqual({ kind: 'unavailable' });
    expect(await sessions.find('s-1')).toMatchObject({ status: 'running', errorCode: null });

    tokens.mintAnswer = 'minted';
    const recovered = asTheRunnerReads(await claimSession(ports, 's-1', secondTakeoverCall));
    expect(recovered).toMatchObject({
      lease: 5,
      relay: first.relay,
      takeover: { sandboxId: 'sbx-sprocket-1', startedAt: NOW - 60 },
    });
    expect(tokens.pins).toHaveLength(1);
    // 1 initial claim + 2 unavailable attempts + 1 recovered mint = 4 total calls.
    expect(tokens.mints).toHaveLength(4);
    // Retrying the takeover returns the exact same claim with zero extra mints.
    expect(asTheRunnerReads(await claimSession(ports, 's-1', secondTakeoverCall))).toEqual(
      recovered,
    );
    expect(tokens.mints).toHaveLength(4);
  });

  it('never logs the model key, git tokens, or relay tokens', async () => {
    keys.clear();
    await offered('s-1');
    await claimSession(ports, 's-1', CALL);
    keys.set('claude', MODEL_KEY);
    await offered('s-2');
    const claimed = asTheRunnerReads(await claimSession(ports, 's-2', CALL), 's-2');
    for (const line of lines.messages()) {
      expect(line).not.toContain(MODEL_KEY);
      expect(line).not.toContain('ghs_');
      expect(line).not.toContain(claimed.relay.token);
    }
  });
});

describe('renewSession', () => {
  /** s-1 claimed by runner-a at 1. */
  async function claimed(): Promise<void> {
    await offered();
    asTheRunnerReads(await claimSession(ports, 's-1', CALL));
  }

  const RENEW = { runnerId: 'runner-a', lease: 1 };

  /** The renewal as the runner reads it. */
  function renewal(answer: Awaited<ReturnType<typeof renewSession>>) {
    if (answer.kind !== 'renewed') throw new Error(`not renewed: ${answer.kind}`);
    const read = readRenewal(JSON.parse(JSON.stringify(answer.renewal)));
    if (!read.ok) throw new Error(read.reason);
    return read.value;
  }

  it('renews the lease and never mints or returns git tokens, even past token expiry', async () => {
    await claimed();
    now = NOW + 3600 + 60;
    const answer = renewal(await renewSession(ports, 's-1', RENEW));
    expect(answer).toEqual({
      leaseExpiresAt: now + LEASE_SECONDS,
      stop: false,
    });
    expect('gitToken' in answer).toBe(false);
    // Only the initial warm mint at claim happened; renewal never calls GitHub.
    expect(tokens.mints).toHaveLength(1);
  });

  it('answers stop once a person stopped the session', async () => {
    await claimed();
    expect(await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW })).toBe(
      true,
    );
    await leases.askStop('s-1');
    now = NOW + 30;
    expect(renewal(await renewSession(ports, 's-1', RENEW))).toEqual({
      leaseExpiresAt: now + LEASE_SECONDS,
      stop: true,
    });
    expect(tokens.mints).toHaveLength(1);
  });

  it('is lost for a runner that does not hold the lease at that number', async () => {
    await claimed();
    expect(await renewSession(ports, 's-1', { runnerId: 'runner-b', lease: 1 })).toEqual({
      kind: 'lost',
    });
    expect(await renewSession(ports, 's-1', { runnerId: 'runner-a', lease: 0 })).toEqual({
      kind: 'lost',
    });
  });
});
