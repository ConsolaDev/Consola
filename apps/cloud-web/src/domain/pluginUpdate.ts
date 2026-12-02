import { describe } from './plugins';
import type { CarriedChanges, PluginCarried } from './plugins';

/**
 * How an update stands against what was approved (CON-268), decided once, here, for the whole
 * dialog: `same` only when the API says what agents get is what was approved, `changes` when it
 * lists what differs from it, and `new` for anything else. What stands as `new` cannot be compared,
 * so its every file is shown as new, with why.
 */
export type UpdateStanding =
  | { kind: 'same' }
  | { kind: 'changes' }
  | { kind: 'new'; reasons: string[] };

/** Said of an answer that does not say what changed, in a way this build can read. */
export const CANNOT_COMPARE =
  'Consola can’t tell what changed since this was approved, so every file is shown as new.';

/** Said when agents get nothing from the plugin, so there is nothing to compare. */
export const GIVES_NOTHING = 'Agents get nothing from this plugin: it has no skill for them.';

/**
 * What the decision is made from. Every part may be missing or be something else than this build
 * knows: an answer is someone else's, and what it does not say is never taken as "nothing changed".
 */
export type UpdateFacts = {
  /** Why agents are given nothing of the installed plugin, null when they are given it. */
  notGiven: unknown;
  /** What agents would get of it. */
  carried: unknown;
  /** What the API says changes. */
  changes: unknown;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** A reason in the API's words, or this page's when it gave none. */
function reasonOf(value: unknown): string {
  const said = typeof value === 'string' ? describe(value) : '';
  return said === '' ? CANNOT_COMPARE : said;
}

/** The lists of what changes, or null when one did not come as a list. */
function listsOf(changes: Record<string, unknown>): unknown[][] | null {
  const { files } = changes;
  if (!isObject(files)) return null;
  const lists: unknown[][] = [];
  for (const list of [changes.facts, changes.skills, files.added, files.removed, files.changed]) {
    if (!Array.isArray(list)) return null;
    lists.push(list);
  }
  return lists;
}

/** Why agents would get nothing, or null when they would get something. */
function nothingGiven(carried: unknown): string | null {
  if (!isObject(carried)) return CANNOT_COMPARE;
  if (carried.refused !== null) return reasonOf(carried.refused);
  const { skills, shared } = carried;
  if (!Array.isArray(skills) || !Array.isArray(shared)) return CANNOT_COMPARE;
  const files = skills.reduce(
    (count: number, skill: unknown) =>
      isObject(skill) && Array.isArray(skill.files) ? count + skill.files.length : count,
    shared.length,
  );
  return files === 0 ? GIVES_NOTHING : null;
}

/** How an update stands. Whatever is not known stands as `new`. */
export function updateStanding({ notGiven, carried, changes }: UpdateFacts): UpdateStanding {
  const reasons = new Set<string>();
  if (notGiven !== null) reasons.add(reasonOf(notGiven));
  const nothing = nothingGiven(carried);
  if (nothing !== null) reasons.add(nothing);
  const lists = isObject(changes) ? listsOf(changes) : null;
  if (!isObject(changes) || lists === null) reasons.add(CANNOT_COMPARE);
  else if (changes.beforeUnknown !== null) reasons.add(reasonOf(changes.beforeUnknown));
  // The page's own words add nothing beside a reason that says more.
  if (reasons.size > 1) reasons.delete(CANNOT_COMPARE);
  if (reasons.size > 0) return { kind: 'new', reasons: [...reasons] };
  if (lists?.some((list) => list.length > 0)) return { kind: 'changes' };
  // Nothing is listed: the same only when the API says it is, or is one that does not say either way.
  const unchanged = isObject(changes) ? changes.unchanged : false;
  return unchanged === true || unchanged === undefined
    ? { kind: 'same' }
    : { kind: 'new', reasons: [CANNOT_COMPARE] };
}

/** The same, of a preview as it was read. */
export function standingOf(
  preview: {
    plugins: ReadonlyArray<{ carried: PluginCarried }>;
    changes: { carried: CarriedChanges };
  },
  notGiven: string | null,
): UpdateStanding {
  return updateStanding({
    notGiven,
    carried: preview.plugins[0]?.carried,
    changes: preview.changes.carried,
  });
}
