import type { Caller } from '../domain/caller.js';
import { seenFactory } from './factories.js';
import type { FactoryStarStore, FactoryStore, TeamStore } from './ports.js';

/*
 * The factories a person starred, for the caller a request's session names: their own stars in
 * their workspace, never anyone else's. A person stars only a factory they see now
 * (`seenFactory`), so a factory they do not see is one that is not there (`not-found`), as it is
 * for every factory route. A star they made before they stopped seeing a factory stays, and is
 * read only beside the factories they see (`withStar`), so it shows again if they see it again.
 */

const NOT_FOUND = { kind: 'not-found' } as const;

/** When the caller starred each factory they starred in their workspace, by the factory's id. */
export function factoryStarsOf(
  stars: FactoryStarStore,
  caller: Caller,
): Promise<ReadonlyMap<string, string>> {
  return stars.starredBy(caller.workspaceId, caller.personId);
}

export type FactoryStarring = { kind: 'starred' } | { kind: 'not-found' };

/** Stars a factory the caller sees; one already starred keeps when it was first starred. */
export async function starFactory(
  teams: TeamStore,
  factories: FactoryStore,
  stars: FactoryStarStore,
  caller: Caller,
  factoryId: string,
): Promise<FactoryStarring> {
  const factory = await seenFactory(teams, factories, caller, factoryId);
  if (!factory) return NOT_FOUND;
  const starred = await stars.star(caller.workspaceId, caller.personId, factory.id);
  return starred === 'not-found' ? NOT_FOUND : { kind: 'starred' };
}

export type FactoryUnstarring = { kind: 'unstarred' } | { kind: 'not-found' };

/** Takes the caller's star off a factory they see; one not starred changes nothing. */
export async function unstarFactory(
  teams: TeamStore,
  factories: FactoryStore,
  stars: FactoryStarStore,
  caller: Caller,
  factoryId: string,
): Promise<FactoryUnstarring> {
  const factory = await seenFactory(teams, factories, caller, factoryId);
  if (!factory) return NOT_FOUND;
  await stars.unstar(caller.workspaceId, caller.personId, factory.id);
  return { kind: 'unstarred' };
}
