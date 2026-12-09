import { suggestFactoryAlias } from '@consola/factory-spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../adapters/persistence/database.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import type { Caller } from '../domain/caller.js';
import type { Factory } from '../domain/factory.js';
import { withStar } from '../domain/factory.js';
import { createFactory } from './factories.js';
import { factoryStarsOf, starFactory, unstarFactory } from './factoryStars.js';
import { callerAs as caller, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';
import type { FactoryStarStore, FactoryStore, TeamStore } from './ports.js';

let db: Database;
let close: () => Promise<void>;
let teams: TeamStore;
let factories: FactoryStore;
let stars: FactoryStarStore;
let membership: FakeMembership;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  ({ teams, factories, factoryStars: stars } = createDrizzleStores(db));
  membership = fakeMembership();
});

afterEach(async () => {
  await close();
});

const dana = () => caller('person-dana', 'owner');
const fay = () => caller('person-fay', 'member');
const gus = () => caller('person-gus', 'member');

/** Acme with Dana (owner), Fay and Gus (members), and a Platform team only Fay is in. */
async function acme(): Promise<{ deploys: Factory; reviews: Factory }> {
  await makeTestWorkspace(db, membership, 'acme', [
    ['person-dana', 'owner'],
    ['person-fay', 'member'],
    ['person-gus', 'member'],
  ]);
  const platform = await teams.create('acme', 'Platform');
  if (platform === 'name-taken') throw new Error('Platform was taken');
  await teams.addMember('acme', platform.id, 'person-fay');
  const [general] = await teams.list('acme');
  if (!general) throw new Error('Acme has no first team');
  return {
    deploys: await made(dana(), 'Deploys', platform.id),
    reviews: await made(dana(), 'Reviews', general.id),
  };
}

async function made(who: Caller, name: string, teamId: string): Promise<Factory> {
  const answer = await createFactory(teams, factories, who, {
    name,
    alias: suggestFactoryAlias(name),
    teamId,
  });
  if (answer.kind !== 'created') throw new Error(`${name} was not made: ${answer.kind}`);
  return answer.factory;
}

const starredIds = async (who: Caller) => [...(await factoryStarsOf(stars, who)).keys()];

describe('starring factories', () => {
  it('stars and unstars a factory the caller sees, for the caller alone', async () => {
    const { deploys, reviews } = await acme();
    expect(await starFactory(teams, factories, stars, fay(), reviews.id)).toEqual({
      kind: 'starred',
    });
    expect(await starFactory(teams, factories, stars, fay(), deploys.id)).toEqual({
      kind: 'starred',
    });
    expect(await starredIds(fay())).toEqual([reviews.id, deploys.id]);
    expect(await starredIds(dana())).toEqual([]);

    expect(await unstarFactory(teams, factories, stars, fay(), reviews.id)).toEqual({
      kind: 'unstarred',
    });
    expect(await starredIds(fay())).toEqual([deploys.id]);
  });

  it('refuses a factory the caller does not see, and writes nothing', async () => {
    const { deploys } = await acme();
    // Gus is not in Platform, which owns Deploys.
    expect(await starFactory(teams, factories, stars, gus(), deploys.id)).toEqual({
      kind: 'not-found',
    });
    expect(await unstarFactory(teams, factories, stars, gus(), deploys.id)).toEqual({
      kind: 'not-found',
    });
    expect(await starFactory(teams, factories, stars, dana(), 'no-such-factory')).toEqual({
      kind: 'not-found',
    });
    expect(await starredIds(gus())).toEqual([]);
    expect(await starredIds(dana())).toEqual([]);
  });

  it('reads a factory with the caller’s star, or none', async () => {
    const { deploys, reviews } = await acme();
    await starFactory(teams, factories, stars, fay(), deploys.id);
    const fays = await factoryStarsOf(stars, fay());
    expect(withStar(deploys, fays)).toEqual({ ...deploys, starredAt: fays.get(deploys.id) });
    expect(withStar(reviews, fays)).toEqual({ ...reviews, starredAt: null });
  });
});
