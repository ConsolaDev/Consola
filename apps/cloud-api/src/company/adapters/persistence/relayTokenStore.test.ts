import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RelayTokenStore } from '../../application/connectionPorts.js';
import type { CloudSession } from '../../domain/cloudSession.js';
import type { RelayRun } from '../../domain/relay.js';
import { createSecretSealer } from '../sealing/secretSealer.js';
import { createCloudSessionStore } from './cloudSessions.js';
import { relayTokens } from './connectionTables.js';
import type { Database } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { createRelayTokenStore } from './relayTokenStore.js';

let db: Database;
let close: () => Promise<void>;
let store: RelayTokenStore;

const W = 'workspace-sprocket';
const HASH = 'a'.repeat(64);
const OTHER_HASH = 'b'.repeat(64);

const session = (id: string): CloudSession => ({
  id,
  workspaceId: W,
  personId: null,
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'starting',
  title: null,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 1_795_000_000,
  endedAt: null,
  origin: null,
  agentRun: null,
});

const run = (sessionId: string): RelayRun => ({
  workspaceId: W,
  sessionId,
  factoryId: 'factory-support',
  servers: [
    { name: 'tracker', connectionId: 'c1', tools: ['list_issues', 'save_comment'], bare: false },
    { name: 'docs', connectionId: 'c2', tools: ['search'], bare: true },
  ],
  createdAt: '2026-11-29T10:00:00.000Z',
});

beforeEach(async () => {
  const opened = await openTestDatabase();
  db = opened.db;
  close = opened.close;
  store = createRelayTokenStore(db);
  const sessions = createCloudSessionStore(db);
  await sessions.insert(session('s1'));
  await sessions.insert(session('s2'));
  await sessions.insert(session('s3'));
});
afterEach(() => close());

describe('the relay token store', () => {
  it('keeps a run by its token’s hash, and finds it by its session', async () => {
    await store.insert(run('s1'), HASH);
    expect(await store.findByHash(HASH)).toEqual(run('s1'));
    expect(await store.findByHash(OTHER_HASH)).toBeNull();
    expect(await store.findForSessions(['s1', 's2', 'nobody'])).toEqual([run('s1')]);
    expect(await store.findForSessions([])).toEqual([]);
    const [row] = await db.select().from(relayTokens);
    expect(row?.tokenHash).toBe(HASH);
  });

  it('keeps one token per session, and each hash once', async () => {
    await store.insert(run('s1'), HASH);
    await expect(store.insert(run('s1'), OTHER_HASH)).rejects.toThrow();
    await expect(store.insert(run('s2'), HASH)).rejects.toThrow();
    expect(await store.findForSessions(['s1', 's2'])).toEqual([run('s1')]);
  });

  it('keeps no token for a session the app does not hold', async () => {
    await expect(store.insert(run('nobody'), HASH)).rejects.toThrow();
  });

  it('leaves out a row whose servers do not parse', async () => {
    for (const [sessionId, servers] of [
      ['s1', 'not json'],
      ['s2', JSON.stringify({ factoryId: 'f', servers: [{ name: 'tracker', tools: [1] }] })],
      [
        's3',
        // A row that does not say whether the file named the server bare.
        JSON.stringify({
          factoryId: 'f',
          servers: [{ name: 'tracker', connectionId: 'c1', tools: ['list_issues'] }],
        }),
      ],
    ] as const) {
      await db.insert(relayTokens).values({
        workspaceId: W,
        sessionId,
        tokenHash: `${sessionId}-${HASH}`,
        servers,
        createdAt: new Date('2026-11-29T10:00:00.000Z'),
      });
    }
    expect(await store.findByHash(`s1-${HASH}`)).toBeNull();
    expect(await store.findByHash(`s2-${HASH}`)).toBeNull();
    expect(await store.findByHash(`s3-${HASH}`)).toBeNull();
    expect(await store.findForSessions(['s1', 's2', 's3'])).toEqual([]);
  });

  it('keeps an interactive session token with null factoryId, optional git pin, and saved sealed git credential', async () => {
    const sealer = createSecretSealer(Buffer.alloc(32, 5).toString('base64'));
    const rawGitToken = 'ghs_sprocket_store_test_token';
    const sealed = sealer.seal(rawGitToken);
    const interactive: RelayRun = {
      workspaceId: W,
      sessionId: 's1',
      factoryId: null,
      servers: [],
      createdAt: '2026-11-29T10:00:00.000Z',
      gitPin: { installationId: 11, repositoryId: 101 },
    };
    await store.insert(interactive, HASH);
    expect(await store.findByHash(HASH)).toEqual(interactive);

    await store.saveGitCredential(W, 's1', {
      installationId: 11,
      repositoryId: 101,
      tokenSealed: sealed,
      tokenExpiresAt: 1_795_003_600,
    });
    expect(await store.findByHash(HASH)).toEqual({
      ...interactive,
      gitToken: { sealed, expiresAt: 1_795_003_600 },
    });

    // Scoped by workspaceId: another workspace cannot overwrite s1's row.
    await store.saveGitCredential('other-workspace', 's1', {
      installationId: 99,
      repositoryId: 999,
      tokenSealed: sealer.seal('ghs_other'),
      tokenExpiresAt: 1_795_009_999,
    });
    expect((await store.findByHash(HASH))?.gitPin).toEqual({
      installationId: 11,
      repositoryId: 101,
    });

    const rows = await db.select().from(relayTokens);
    expect(JSON.stringify(rows)).not.toContain(rawGitToken);
  });

  it('upserts a session token and finds it by workspace and session', async () => {
    expect(await store.findForSession(W, 's1')).toBeNull();
    const first: RelayRun = {
      workspaceId: W,
      sessionId: 's1',
      factoryId: null,
      servers: [],
      createdAt: '2026-11-29T10:00:00.000Z',
      gitPin: { installationId: 11, repositoryId: 101 },
    };
    await store.upsert(first, HASH);
    expect(await store.findForSession(W, 's1')).toEqual(first);
    expect(await store.findForSession('other-workspace', 's1')).toBeNull();

    const sealer = createSecretSealer(Buffer.alloc(32, 6).toString('base64'));
    const sealed = sealer.seal('ghs_sprocket_upserted');
    const updated: RelayRun = {
      ...first,
      createdAt: '2026-11-29T10:05:00.000Z',
      gitToken: { sealed, expiresAt: 1_795_003_600 },
    };
    await store.upsert(updated, OTHER_HASH);
    expect(await store.findByHash(HASH)).toBeNull();
    expect(await store.findByHash(OTHER_HASH)).toEqual(updated);
    expect(await store.findForSession(W, 's1')).toEqual(updated);
  });
});
