import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../adapters/persistence/database.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import type { CloudSessionStore, FactoryStore, RunStore, TeamStore } from './ports.js';
import { listRuns, readRun } from './runs.js';
import { seedEveryWorkspace } from './seedDemoRuns.js';
import { callerAs as caller, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import { factoryMaking } from '../domain/factory.test-helpers.js';

let db: Database;
let close: () => Promise<void>;
let teams: TeamStore;
let factories: FactoryStore;
let runs: RunStore;
let sessions: CloudSessionStore;
let membership: FakeMembership;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  ({ teams, factories, runs, cloudSessions: sessions } = createDrizzleStores(db));
  membership = fakeMembership();
});

afterEach(async () => {
  await close();
});

const NOW = Date.UTC(2026, 10, 23, 12, 0);

const ports = () => ({ teams, factories, runs, sessions, membership });

describe('seedEveryWorkspace', () => {
  it('seeds every workspace accounts lists, each with the template and its agent runs', async () => {
    await makeTestWorkspace(db, membership, 'acme', [
      ['person-dana', 'owner'],
      ['person-fay', 'member'],
    ]);
    await makeTestWorkspace(db, membership, 'sprocket', [['person-ida', 'owner']]);

    const seeded = await seedEveryWorkspace(ports(), NOW);
    expect(seeded).toEqual(
      ['acme', 'sprocket'].map((workspaceId) => ({
        workspaceId,
        template: { kind: 'created', factoryId: expect.any(String), version: 2 },
        agentRuns: { created: 3, unchanged: 0 },
      })),
    );

    const again = await seedEveryWorkspace(ports(), NOW + 60_000);
    expect(again.map(({ template, agentRuns }) => [template.kind, agentRuns])).toEqual([
      ['unchanged', { created: 0, unchanged: 3 }],
      ['unchanged', { created: 0, unchanged: 3 }],
    ]);
  });

  it('records agent runs a page can show honestly: one that finished, and two that never ran', async () => {
    await makeTestWorkspace(db, membership, 'acme', [['person-dana', 'owner']]);
    await seedEveryWorkspace(ports(), NOW);
    const dana = caller('person-dana', 'owner');

    const listed = await listRuns(teams, factories, runs, dana, {
      phases: [],
      factoryId: null,
      teamId: null,
      mine: false,
      q: null,
      cursor: null,
      limit: 50,
    });
    if (listed.kind !== 'listed') throw new Error(`not listed: ${listed.kind}`);
    expect(listed.runs.map((run) => [run.id, run.status, run.trigger, run.item?.number])).toEqual([
      ['demo-agent-run-acme', 'completed', 'event', 7],
      ['demo-agent-run-acme-no-runner', 'failed', 'event', 9],
      ['demo-agent-run-acme-stopped', 'cancelled', 'event', 8],
    ]);

    const failed = await readRun(teams, factories, runs, dana, 'demo-agent-run-acme-no-runner');
    expect(failed).toMatchObject({
      kind: 'found',
      run: { error: "No runner of Consola's pool was online, so nothing ran." },
      agent: 'orchestrator',
      conversation: 'demo-agent-run-acme-no-runner',
    });
    // Neither session that never ran claims a host, so no page looks for a conversation there.
    for (const id of ['demo-agent-run-acme-no-runner', 'demo-agent-run-acme-stopped']) {
      expect(await sessions.find(id)).toMatchObject({ hostUrl: null, agentRun: null });
    }
  });

  it('leaves a workspace whose template name is another team’s alone, with no runs', async () => {
    await makeTestWorkspace(db, membership, 'acme', [['person-dana', 'owner']]);
    const platform = await teams.create('acme', 'Platform');
    if (platform === 'name-taken') throw new Error('Platform was taken');
    const made = await factories.create(
      'acme',
      factoryMaking('Code review team', platform.id, 'person-dana'),
    );
    if (typeof made === 'string') throw new Error(`not made: ${made}`);

    expect(await seedEveryWorkspace(ports(), NOW)).toEqual([
      { workspaceId: 'acme', template: { kind: 'taken', factoryId: made.id }, agentRuns: null },
    ]);
    expect(await sessions.find('demo-agent-run-acme')).toBeNull();
  });
});
