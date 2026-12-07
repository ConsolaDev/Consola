import type { Factory } from './factories';
import type { Refusal } from './refusal';

/*
 * The factories a person starred. Stars are the person's own and live in the API, which says on
 * every factory when the person starred it (`starredAt`, null for not starred), so the one list
 * the dashboard reads says them for every place that shows them.
 *
 * A press of a star shows at once, before the API has answered and the list is read again: the
 * dashboard holds each press (`StarPresses`) over the list (`shownWithPresses`) until the list
 * read after it agrees, or until it failed (`settled`). A factory pressed twice quickly shows the
 * last press, and only that press's settling lets it go.
 */

/** What starring or unstarring a factory came to. */
export type StarAnswer =
  | { kind: 'done' }
  /** The factory is gone, or now belongs to a team the person is not in. */
  | { kind: 'not-found' }
  | Refusal;

/** One press of a factory's star, shown until it settles: starred or not, and when. */
export type StarPress = {
  readonly starred: boolean;
  /** When it was pressed, as an ISO 8601 time: where a new star stands until the API says. */
  readonly at: string;
  /** Which press this is, so an earlier press's settling never lets a later one go. */
  readonly seq: number;
};

/** The presses not yet settled, by factory id. */
export type StarPresses = ReadonlyMap<string, StarPress>;

export const NO_PRESSES: StarPresses = new Map();

/** `presses` with `press` of `factoryId`'s star, which shows over any earlier one. */
export function pressed(presses: StarPresses, factoryId: string, press: StarPress): StarPresses {
  return new Map(presses).set(factoryId, press);
}

/** `presses` without `factoryId`'s press `seq`, once it settled; a later press stays. */
export function settled(presses: StarPresses, factoryId: string, seq: number): StarPresses {
  if (presses.get(factoryId)?.seq !== seq) return presses;
  const left = new Map(presses);
  left.delete(factoryId);
  return left;
}

/** When the list says the person starred `factory`, or null; anything else it says is none. */
function listedStar(factory: Factory): string | null {
  return typeof factory.starredAt === 'string' ? factory.starredAt : null;
}

/**
 * The factories as the person sees them while their presses are on their way: each pressed
 * factory starred or not as it was pressed, a star keeping the time the list says it was first
 * starred. The list itself when nothing is pressed.
 */
export function shownWithPresses(factories: Factory[], presses: StarPresses): Factory[] {
  if (presses.size === 0) return factories;
  return factories.map((factory) => {
    const press = presses.get(factory.id);
    if (!press) return factory;
    const starredAt = press.starred ? (listedStar(factory) ?? press.at) : null;
    return starredAt === factory.starredAt ? factory : { ...factory, starredAt };
  });
}

/** Whether the person starred `factory`, as the list (with their presses over it) says. */
export function isStarred(factory: Factory): boolean {
  return listedStar(factory) !== null;
}

/** The starred factories, in the order they were starred, oldest first (then by name). */
export function starredOf(factories: readonly Factory[]): Factory[] {
  const at = (factory: Factory) => listedStar(factory) ?? '';
  return factories
    .filter((factory) => listedStar(factory) !== null)
    .sort((a, b) =>
      // ISO 8601 times in UTC order as their text does.
      at(a) === at(b) ? a.name.localeCompare(b.name) : at(a) < at(b) ? -1 : 1,
    );
}
