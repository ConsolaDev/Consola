import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FactoryStarStore, FactoryStore, TeamStore } from '../../application/ports.js';
import type { Factory } from '../../domain/factory.js';
import type { Database } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { createFactoryStore } from './factories.js';
import { createFactoryStarStore } from './factoryStars.js';
import { createTeamStore, openWorkspace } from './teams.js';
import { factoryMaking } from '../../domain/factory.test-helpers.js';

let db: Database;
let close: () => Promise<void>;
let factories: FactoryStore;
let teams: TeamStore;
let stars: FactoryStarStore;

/** Opens `workspaceId` with one factory on its first team, and answers the factory. */
async function workspaceWith(workspaceId: string, name: string): Promise<Factory> {
  await db.transaction((tx) => openWorkspace(tx, { workspaceId, ownerId: 'person-dana' }));
  const [first] = await teams.list(workspaceId);
  if (!first) throw new Error(`${workspaceId} has no first team`);
  const factory = await factories.create(workspaceId, factoryMaking(name, first.id, 'person-dana'));
  if (typeof factory === 'string') throw new Error(`${name} was not made: ${factory}`);
  return factory;
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  factories = createFactoryStore(db);
  teams = createTeamStore(db);
  stars = createFactoryStarStore(db);
});

afterEach(async () => {
  await close();
});

describe('the factory star store', () => {
  it("keeps each person's stars apart, with when each was starred", async () => {
    const deploys = await workspaceWith('acme', 'Deploys');
    expect(await stars.starredBy('acme', 'person-dana')).toEqual(new Map());

    expect(await stars.star('acme', 'person-dana', deploys.id)).toBe('starred');
    const starred = await stars.starredBy('acme', 'person-dana');
    expect([...starred.keys()]).toEqual([deploys.id]);
    expect(starred.get(deploys.id)).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    expect(await stars.starredBy('acme', 'person-eli')).toEqual(new Map());
  });

  it('keeps the first time when a factory is starred again', async () => {
    const deploys = await workspaceWith('acme', 'Deploys');
    await stars.star('acme', 'person-dana', deploys.id);
    const first = (await stars.starredBy('acme', 'person-dana')).get(deploys.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await stars.star('acme', 'person-dana', deploys.id)).toBe('starred');
    expect((await stars.starredBy('acme', 'person-dana')).get(deploys.id)).toBe(first);
  });

  it('unstars, and unstarring one never starred changes nothing', async () => {
    const deploys = await workspaceWith('acme', 'Deploys');
    await stars.unstar('acme', 'person-dana', deploys.id);
    await stars.star('acme', 'person-dana', deploys.id);
    await stars.star('acme', 'person-eli', deploys.id);
    await stars.unstar('acme', 'person-dana', deploys.id);
    expect(await stars.starredBy('acme', 'person-dana')).toEqual(new Map());
    expect([...(await stars.starredBy('acme', 'person-eli')).keys()]).toEqual([deploys.id]);
  });

  it("never stars another workspace's factory, nor one that is not there", async () => {
    const deploys = await workspaceWith('acme', 'Deploys');
    await workspaceWith('globex', 'Reviews');
    expect(await stars.star('globex', 'person-dana', deploys.id)).toBe('not-found');
    expect(await stars.star('acme', 'person-dana', 'no-such-factory')).toBe('not-found');
    expect(await stars.starredBy('globex', 'person-dana')).toEqual(new Map());
    expect(await stars.starredBy('acme', 'person-dana')).toEqual(new Map());
  });

  it("reads one workspace's stars alone", async () => {
    const deploys = await workspaceWith('acme', 'Deploys');
    const reviews = await workspaceWith('globex', 'Reviews');
    await stars.star('acme', 'person-dana', deploys.id);
    await stars.star('globex', 'person-dana', reviews.id);
    expect([...(await stars.starredBy('acme', 'person-dana')).keys()]).toEqual([deploys.id]);
    expect([...(await stars.starredBy('globex', 'person-dana')).keys()]).toEqual([reviews.id]);
  });
});
