import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RelayTokenStore } from '../../application/connectionPorts.js';
import type { CloudSession } from '../../domain/cloudSession.js';
import type { RelayRun } from '../../domain/relay.js';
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

const run = (sessionId: string, agent = 'review'): RelayRun => ({
  workspaceId: W,
  sessionId,
  agent,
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
  it('keeps an agent’s token by its hash, and finds it by its session', async () => {
    await store.insert([{ run: run('s1'), tokenHash: HASH }]);
    expect(await store.findByHash(HASH)).toEqual(run('s1'));
    expect(await store.findByHash(OTHER_HASH)).toBeNull();
    expect(await store.findForSessions(['s1', 's2', 'nobody'])).toEqual([run('s1')]);
    expect(await store.findForSessions([])).toEqual([]);
    const [row] = await db.select().from(relayTokens);
    expect(row?.tokenHash).toBe(HASH);
  });

  it('keeps a token for each agent of a session, each found by its own hash', async () => {
    await store.insert([
      { run: run('s1', 'orchestrator'), tokenHash: HASH },
      { run: run('s1', 'review'), tokenHash: OTHER_HASH },
    ]);
    expect((await store.findByHash(HASH))?.agent).toBe('orchestrator');
    expect((await store.findByHash(OTHER_HASH))?.agent).toBe('review');
    expect((await store.findForSessions(['s1'])).map((each) => each.agent).sort()).toEqual([
      'orchestrator',
      'review',
    ]);
    await store.insert([]);
  });

  it('keeps one token per agent of a session, and each hash once', async () => {
    await store.insert([{ run: run('s1'), tokenHash: HASH }]);
    await expect(store.insert([{ run: run('s1'), tokenHash: OTHER_HASH }])).rejects.toThrow();
    await expect(store.insert([{ run: run('s2'), tokenHash: HASH }])).rejects.toThrow();
    expect(await store.findForSessions(['s1', 's2'])).toEqual([run('s1')]);
  });

  it('keeps all of a run’s tokens or none', async () => {
    await store.insert([{ run: run('s1', 'orchestrator'), tokenHash: HASH }]);
    await expect(
      store.insert([
        { run: run('s1', 'tests'), tokenHash: OTHER_HASH },
        { run: run('s1', 'orchestrator'), tokenHash: 'c'.repeat(64) },
      ]),
    ).rejects.toThrow();
    expect((await store.findForSessions(['s1'])).map((each) => each.agent)).toEqual([
      'orchestrator',
    ]);
  });

  it('keeps no token for a session the app does not hold', async () => {
    await expect(store.insert([{ run: run('nobody'), tokenHash: HASH }])).rejects.toThrow();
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
        agent: 'review',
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
});
