import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CloudSessionStore } from '../../application/ports.js';
import { agentRunRecord } from '../../domain/agentRun.js';
import { isSeenBy } from '../../domain/cloudSession.js';
import type { CloudSession, SessionOrigin } from '../../domain/cloudSession.js';
import { checkRun, isoOfSeconds } from '../../domain/run.js';
import type { CheckedRun } from '../../domain/run.js';
import { createCloudSessionStore } from './cloudSessions.js';
import type { Database } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { createFactoryStore } from './factories.js';
import { createRunStore } from './runs.js';
import { createTeamStore, openWorkspace } from './teams.js';
import { factoryMaking } from '../../domain/factory.test-helpers.js';

let db: Database;
let close: () => Promise<void>;
let sessions: CloudSessionStore;
let factoryId: string;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  sessions = createCloudSessionStore(db);
  await db.transaction((tx) => openWorkspace(tx, { workspaceId: 'acme', ownerId: 'person-dana' }));
  const [first] = await createTeamStore(db).list('acme');
  if (!first) throw new Error('acme has no first team');
  const factory = await createFactoryStore(db).create(
    'acme',
    factoryMaking('Code review', first.id, 'person-dana'),
  );
  if (typeof factory === 'string') throw new Error(factory);
  factoryId = factory.id;
});

afterEach(async () => {
  await close();
});

const automation = (): SessionOrigin => ({
  kind: 'automation',
  factoryId,
  factoryName: 'Code review',
  automation: 'review',
  agent: 'orchestrator',
  item: {
    kind: 'pull_request',
    repository: 'sprocket/catalog-portal',
    number: 7,
    url: 'https://github.com/sprocket/catalog-portal/pull/7',
    title: 'Prices',
    headSha: 'a'.repeat(40),
  },
});

const slack = (): SessionOrigin => ({
  kind: 'slack',
  factoryId,
  factoryName: 'Code review',
  agent: 'orchestrator',
  via: 'mention',
  message: {
    teamId: 'T0',
    channelId: 'C0',
    threadTs: '1.000100',
    messageTs: '1.000100',
    permalink: 'https://sprocket.slack.com/archives/C0/p1000100',
    title: 'Price it',
  },
});

const web = (): SessionOrigin => ({
  kind: 'web',
  factoryId,
  factoryName: 'Code review',
  agent: 'orchestrator',
  title: 'Price it',
});

const session = (
  id: string,
  personId: string | null,
  origin: SessionOrigin | null,
  over: Partial<CloudSession> = {},
): CloudSession => ({
  id,
  workspaceId: 'acme',
  personId,
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  status: 'running',
  title: id,
  hostUrl: null,
  error: null,
  errorCode: null,
  runnerId: 'runner-1',
  createdAt: 100,
  endedAt: null,
  origin,
  agentRun: null,
  ...over,
});

describe('who the store finds a session for', () => {
  const held = () => [
    session('dana-repo', 'person-dana', null),
    session('fay-repo', 'person-fay', null),
    session('automation-run', null, automation()),
    session('slack-request', null, slack()),
    session('dana-web', 'person-dana', web()),
    session('fay-web', 'person-fay', web()),
  ];

  it('finds, for each person, exactly what `isSeenBy` says they see', async () => {
    for (const each of held()) await sessions.insert(each);
    for (const personId of ['person-dana', 'person-fay', 'person-eve']) {
      for (const each of held()) {
        const found = await sessions.findSeen('acme', personId, each.id);
        expect([personId, each.id, found !== null]).toEqual([
          personId,
          each.id,
          isSeenBy(each, { workspaceId: 'acme', personId }),
        ]);
      }
    }
    // Another workspace finds none of them.
    expect(await sessions.findSeen('globex', 'person-dana', 'automation-run')).toBeNull();
  });

  it("lists a person's sessions on a repository alone as their own", async () => {
    for (const each of held()) await sessions.insert(each);
    expect((await sessions.listOwn('acme', 'person-dana')).map((s) => s.id)).toEqual(['dana-repo']);
    expect((await sessions.listOwned('acme', 'person-dana')).map((s) => s.id).sort()).toEqual([
      'dana-repo',
      'dana-web',
    ]);
  });
});

describe('a session inserted with its run', () => {
  const starting = () => session('dana-web', 'person-dana', web(), { status: 'starting' });
  const runOf = (each: CloudSession, factoryVersion = 1): CheckedRun => {
    const at = isoOfSeconds(each.createdAt);
    const facts = { factoryVersion, text: 'Price it.', createdAt: at, startedBy: each.personId };
    const record = agentRunRecord(each, facts, at);
    const checked = record && checkRun(record);
    if (!checked?.ok) throw new Error(JSON.stringify(checked));
    return checked.run;
  };
  const heldRun = () => createRunStore(db).get('acme', 'dana-web', null);

  it('is held with it', async () => {
    const each = starting();
    expect(await sessions.insertWithRun(each, runOf(each))).toBe('recorded');
    expect(await sessions.find('dana-web')).toEqual(each);
    expect((await heldRun())?.run).toMatchObject({ id: 'dana-web', status: 'queued' });
  });

  it('is not held when the run is refused', async () => {
    const each = starting();
    expect(await sessions.insertWithRun(each, runOf(each, 9))).toBe('factory-not-found');
    expect(await sessions.find('dana-web')).toBeNull();
    expect(await heldRun()).toBeNull();
  });

  it('leaves no run when the session cannot be inserted', async () => {
    const each = starting();
    await sessions.insert(session('dana-web', 'person-dana', null));
    await expect(sessions.insertWithRun(each, runOf(each))).rejects.toThrow();
    expect(await heldRun()).toBeNull();
  });
});
