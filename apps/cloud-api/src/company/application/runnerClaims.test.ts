import { createHash, randomBytes } from 'node:crypto';
import { readRenewal, readSessionClaim } from '@consola/runner-protocol';
import type { AgentRun, Harness, Repository, WorkQuery } from '@consola/runner-protocol';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import { createCloudSessionStore } from '../adapters/persistence/cloudSessions.js';
import { createConversationRecordStore } from '../adapters/persistence/conversationRecords.js';
import { openTestDatabase } from '../adapters/persistence/database.test-helpers.js';
import { createRunnerLeaseStore } from '../adapters/persistence/runnerLeases.js';
import { runnerLeases } from '../adapters/persistence/tables.js';
import { createSandboxLinkStore } from '../adapters/persistence/sandboxLinks.js';
import { createSecretSealer } from '../adapters/sealing/secretSealer.js';
import type { CloudSession } from '../domain/cloudSession.js';
import { GIT_TOKEN_REFRESH_SECONDS, SHARED_POOL } from '../domain/runnerLease.js';
import type { GitPin, PoolSettings } from '../domain/runnerLease.js';
import type {
  CloudSessionStore,
  GitPinAnswer,
  RunnerLeaseStore,
  SessionGitTokens,
  SessionTokenOutcome,
} from './ports.js';
import { claimSession, renewSession } from './runnerClaims.js';
import type { ClaimPorts } from './runnerClaims.js';
import { lookForWork, queueStart } from './runnerPool.js';

// A runner's claim of a session's start and its renewals, on the real stores, with the workspace's
// model key and GitHub stood in for: the credentials a claim hands out, and how a start whose
// credentials are missing, refused or out of reach ends, or waits.

let close: () => Promise<void>;
let db: Awaited<ReturnType<typeof openTestDatabase>>['db'];
let sessions: CloudSessionStore;
let leases: RunnerLeaseStore;
let lines: MemoryLog;
let now: number;
let ports: ClaimPorts;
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

type FakeTokens = SessionGitTokens & {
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
  ports = {
    leases,
    sessions,
    records: createConversationRecordStore(db),
    links: createSandboxLinkStore(db),
    clock: { nowSeconds: () => now },
    settings: SETTINGS,
    // A pool always has one: `RUNNER_SECRET` comes with `SESSION_SECRETS_KEY`.
    sessionSecrets: createSecretSealer(SESSION_SECRETS_KEY, 'SESSION_SECRETS_KEY'),
    log: lines.log,
    sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
    wake: () => {},
    modelKeys: {
      keyFor: async (_workspaceId, harness) => keys.get(harness) ?? null,
      harnessesWithKeys: async () => [...keys.keys()],
    },
    gitTokens: tokens,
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
  it('hands the runner the lease, the start, the model key and a token for the repository', async () => {
    await offered();
    const claim = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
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
      modelKey: MODEL_KEY,
      gitToken: { token: 'ghs_sprocket1', expiresAt: NOW + 3600 },
      takeover: null,
    });
    // Pinned for the workspace from the app's own record, and kept on the lease with the expiry.
    expect(tokens.pins).toEqual([['acme', 'sprocket/catalog-portal']]);
    expect(tokens.mints).toEqual([['acme', PIN]]);
    expect(await leases.heldBy('s-1', 'runner-a', 1)).toMatchObject({
      gitPin: PIN,
      gitTokenExpiresAt: NOW + 3600,
    });
    expect(lines.messages()).toEqual([]);
  });

  it('answers a claim made again the same lease and the same token, minted once', async () => {
    await offered();
    const first = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    // The runner claims again for a lease term while its answers are lost: never a mint each time,
    // which left every token before live for its hour with nobody holding it.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      now += 5;
      const again = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
      expect(again).toEqual(first);
    }
    expect(first.gitToken).toEqual({ token: 'ghs_sprocket1', expiresAt: NOW + 3600 });
    expect(tokens.pins).toHaveLength(1);
    expect(tokens.mints).toEqual([['acme', PIN]]);
    // Kept sealed on the lease, at the number it was handed out at, never as it is.
    const [row] = await db
      .select({ sealed: runnerLeases.gitTokenSealed, number: runnerLeases.gitTokenNumber })
      .from(runnerLeases)
      .where(eq(runnerLeases.sessionId, 's-1'));
    expect(row?.number).toBe(1);
    expect(row?.sealed).not.toContain('ghs_sprocket1');
    expect(ports.sessionSecrets?.open(row?.sealed ?? ('' as never))).toBe('ghs_sprocket1');
  });

  it('mints again for a claim made again once the kept token has less than a quarter of an hour left', async () => {
    await offered();
    asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    now = NOW + 3600 - GIT_TOKEN_REFRESH_SECONDS + 1;
    const again = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    expect(again.gitToken).toEqual({ token: 'ghs_sprocket2', expiresAt: now + 3600 });
    expect(tokens.mints).toHaveLength(2);
    // The new one is the one kept now.
    now += 5;
    expect(asTheRunnerReads(await claimSession(ports, 's-1', CALL)).gitToken?.token).toBe(
      'ghs_sprocket2',
    );
    expect(tokens.mints).toHaveLength(2);
  });

  it('mints again for a claim made again when nothing can open the kept token', async () => {
    await offered();
    asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    // The key was rotated: what it sealed opens to nothing.
    ports = {
      ...ports,
      sessionSecrets: createSecretSealer(Buffer.alloc(32, 9).toString('base64')),
    };
    now += 5;
    expect(asTheRunnerReads(await claimSession(ports, 's-1', CALL)).gitToken?.token).toBe(
      'ghs_sprocket2',
    );
    // With no sealer, nothing is kept, and each claim mints.
    ports = { ...ports, sessionSecrets: null };
    now += 5;
    expect(asTheRunnerReads(await claimSession(ports, 's-1', CALL)).gitToken?.token).toBe(
      'ghs_sprocket3',
    );
    expect(tokens.mints).toHaveLength(3);
  });

  it("starts an agent run with the agent run its start was queued with, never the session's", async () => {
    await offered('s-1', {}, AGENT_RUN);
    const claim = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    expect(claim.start.agentRun).toEqual(AGENT_RUN);
  });

  describe("an agent run's relay, kept sealed on its lease", () => {
    const RELAY_TOKEN = `SprocketRelay${'k'.repeat(51)}`;
    const WITH_RELAY: AgentRun = {
      ...AGENT_RUN,
      relay: {
        url: 'https://relay.sprocket.dev',
        agents: [{ agent: AGENT_RUN.agent, token: RELAY_TOKEN, servers: ['tracker'] }],
      },
    };

    it('is kept with no token in the clear, and handed back whole with the claim', async () => {
      ports = {
        ...ports,
        sessionSecrets: createSecretSealer(
          randomBytes(32).toString('base64'),
          'SESSION_SECRETS_KEY',
        ),
      };
      await offered('s-1', {}, WITH_RELAY);
      const { rows } = (await db.execute(
        sql`select agent_run, relay_sealed from runner_lease where session_id = 's-1'`,
      )) as { rows: Array<{ agent_run: string | null; relay_sealed: string | null }> };
      const [row] = rows;
      expect(JSON.stringify(row)).not.toContain(RELAY_TOKEN);
      expect(row?.relay_sealed).not.toBeNull();
      const claim = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
      expect(claim.start.agentRun).toEqual(WITH_RELAY);
    });

    it('ends the run connections_unresolved when it cannot be opened, and lets its lease go', async () => {
      ports = {
        ...ports,
        sessionSecrets: createSecretSealer(
          randomBytes(32).toString('base64'),
          'SESSION_SECRETS_KEY',
        ),
      };
      await offered('s-1', {}, WITH_RELAY);
      // The key rotated since the start was queued.
      ports = {
        ...ports,
        sessionSecrets: createSecretSealer(
          randomBytes(32).toString('base64'),
          'SESSION_SECRETS_KEY',
        ),
      };
      expect(await claimSession(ports, 's-1', CALL)).toEqual({ kind: 'ended' });
      expect(await sessions.find('s-1')).toMatchObject({
        status: 'failed',
        errorCode: 'connections_unresolved',
      });
      expect(await leases.ofPool(SHARED_POOL)).toEqual([]);
      expect(tokens.mints).toEqual([]);
      expect(lines.text()).not.toContain(RELAY_TOKEN);
    });
  });

  it('hands a session with no repository no token, and asks GitHub nothing', async () => {
    await offered('s-1', { repository: null, personId: null }, AGENT_RUN);
    const claim = asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    expect(claim.gitToken).toBeNull();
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

  it("keeps answering a takeover's claim unavailable while GitHub does not answer: its lease runs out instead", async () => {
    await offered();
    asTheRunnerReads(await claimSession(ports, 's-1', CALL));
    expect(await leases.setSandbox('s-1', 1, 'sbx-sprocket-1')).toBe(true);
    expect(await sessions.update('s-1', 'starting', { status: 'running' })).toBe(true);
    expect(await leases.offerTakeover('s-1', 1, NOW + LEASE_SECONDS)).toBe(true);
    expect(await lookForWork(ports, { ...QUERY, runnerId: 'runner-b' })).toEqual({
      kind: 'start',
      sessionId: 's-1',
      lease: 2,
      takeover: true,
    });
    tokens.mintAnswer = { kind: 'unavailable' };

    const takeoverCall = { runnerId: 'runner-b', lease: 2 };
    expect(await claimSession(ports, 's-1', takeoverCall)).toEqual({ kind: 'unavailable' });
    now += LEASE_SECONDS;
    expect(await claimSession(ports, 's-1', takeoverCall)).toEqual({ kind: 'unavailable' });
    expect(await sessions.find('s-1')).toMatchObject({ status: 'running', errorCode: null });

    // Once GitHub answers, the takeover is handed over, with the sandbox and the pin it kept, and
    // a token of its own: the one kept for the runner before was handed out at another number.
    tokens.mintAnswer = 'minted';
    const claim = asTheRunnerReads(await claimSession(ports, 's-1', takeoverCall));
    expect(claim).toMatchObject({
      lease: 3,
      takeover: { sandboxId: 'sbx-sprocket-1', startedAt: NOW - 60 },
    });
    expect(claim.gitToken?.token).not.toBe('ghs_sprocket1');
    expect(tokens.pins).toHaveLength(1);
    // Its claim made again is answered that same token.
    const mints = tokens.mints.length;
    expect(asTheRunnerReads(await claimSession(ports, 's-1', takeoverCall))).toEqual(claim);
    expect(tokens.mints).toHaveLength(mints);
  });

  it('holds the model key and tokens to the claim: nothing it logs names them', async () => {
    keys.clear();
    await offered('s-1');
    await claimSession(ports, 's-1', CALL);
    keys.set('claude', MODEL_KEY);
    await offered('s-2');
    await claimSession(ports, 's-2', CALL);
    for (const line of lines.messages()) {
      expect(line).not.toContain(MODEL_KEY);
      expect(line).not.toContain('ghs_');
    }
  });
});

describe('renewSession', () => {
  /** s-1 claimed by runner-a at 1, with a token that runs out an hour after the claim. */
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

  it('brings no token while the last has more than a quarter of an hour left', async () => {
    await claimed();
    now = NOW + 3600 - 20 * 60;
    expect(renewal(await renewSession(ports, 's-1', RENEW))).toEqual({
      leaseExpiresAt: now + LEASE_SECONDS,
      stop: false,
    });
    expect(tokens.mints).toHaveLength(1);
  });

  it('brings a fresh token, kept on the lease, once the last has less than a quarter of an hour left', async () => {
    expect(GIT_TOKEN_REFRESH_SECONDS).toBe(15 * 60);
    await claimed();
    now = NOW + 3600 - 10 * 60;
    expect(renewal(await renewSession(ports, 's-1', RENEW))).toEqual({
      leaseExpiresAt: now + LEASE_SECONDS,
      stop: false,
      gitToken: { token: 'ghs_sprocket2', expiresAt: now + 3600 },
    });
    expect(tokens.mints).toEqual([
      ['acme', PIN],
      ['acme', PIN],
    ]);
    expect(await leases.heldBy('s-1', 'runner-a', 1)).toMatchObject({
      gitTokenExpiresAt: now + 3600,
    });
  });

  it('goes on without a token when GitHub does not answer, and says so by ids', async () => {
    await claimed();
    tokens.mintAnswer = { kind: 'unavailable' };
    now = NOW + 3600 - 10 * 60;
    expect(renewal(await renewSession(ports, 's-1', RENEW))).toEqual({
      leaseExpiresAt: now + LEASE_SECONDS,
      stop: false,
    });
    expect(lines.messages()).toHaveLength(1);
    expect(lines.messages()[0]).toContain('s-1');
    expect(await sessions.find('s-1')).toMatchObject({ status: 'starting' });
  });

  for (const why of [
    'installation-gone',
    'installation-not-found',
    'not-covered',
    'refused',
  ] as const) {
    it(`ends the session repository_not_offered when the mint is refused ${why}, and answers stop`, async () => {
      await claimed();
      tokens.mintAnswer = { kind: 'refused', why };
      now = NOW + 3600 - 10 * 60;
      expect(renewal(await renewSession(ports, 's-1', RENEW))).toEqual({
        leaseExpiresAt: now + LEASE_SECONDS,
        stop: true,
      });
      expect(await sessions.find('s-1')).toMatchObject({
        status: 'failed',
        errorCode: 'repository_not_offered',
      });
      // The lease is renewed, and asked to stop: its next renewal says stop too.
      expect(await leases.heldBy('s-1', 'runner-a', 1)).toMatchObject({
        expiresAt: now + LEASE_SECONDS,
        stopAsked: true,
      });
    });
  }

  for (const why of ['not-as-asked', 'not-configured'] as const) {
    it(`goes on without a token when the mint is refused ${why}`, async () => {
      await claimed();
      tokens.mintAnswer = { kind: 'refused', why };
      now = NOW + 3600 - 10 * 60;
      expect(renewal(await renewSession(ports, 's-1', RENEW))).toEqual({
        leaseExpiresAt: now + LEASE_SECONDS,
        stop: false,
      });
      expect(await sessions.find('s-1')).toMatchObject({ status: 'starting' });
    });
  }

  it('answers stop, with no token, once a person stopped the session', async () => {
    await claimed();
    expect(await sessions.update('s-1', 'starting', { status: 'stopped', endedAt: NOW })).toBe(
      true,
    );
    await leases.askStop('s-1');
    now = NOW + 3600 - 10 * 60;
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
