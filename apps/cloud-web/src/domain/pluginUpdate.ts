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
  /** `toApprove`: there is something to approve, whether or not the commit is another one. */
  | { kind: 'new'; reasons: string[]; toApprove: boolean };

/**
 * What an installed plugin gives agents: its files (`given`), nothing since it has no skill for them
 * (`nothing`), nothing though it was approved that way (`refused`), or nothing until an admin
 * approves it again (`again`).
 */
export type InstalledGiven =
  | { kind: 'given' }
  | { kind: 'nothing' }
  | { kind: 'refused'; reason: string }
  | { kind: 'again'; reason: string };

/** Said of an answer that does not say what changed, in a way this build can read. */
export const CANNOT_COMPARE =
  'Consola can’t tell what changed since this was approved, so every file is shown as new.';

/** Said when what an installed plugin gives agents is not known. */
export const NOT_KNOWN_GIVEN = 'Consola can’t tell whether agents are given what was approved.';

/** Said when the installed version gives agents nothing, and an update may. */
export const GAVE_NOTHING = 'The installed version gives agents nothing: it has no skill for them.';

/** Said when agents get nothing from the plugin, so there is nothing to compare. */
export const GIVES_NOTHING = 'Agents get nothing from this plugin: it has no skill for them.';

/**
 * What the decision is made from. Every part may be missing or be something else than this build
 * knows: an answer is someone else's, and what it does not say is never taken as "nothing changed".
 */
export type UpdateFacts = {
  /** What the installed plugin gives agents (`installedGiven`). */
  installed: InstalledGiven;
  /** What agents would get of it. */
  carried: unknown;
  /** What the API says changes. */
  changes: unknown;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** A reason in the API's words, or this page's when it gave none. */
function reasonOf(value: unknown, none = CANNOT_COMPARE): string {
  const said = typeof value === 'string' ? describe(value) : '';
  return said === '' ? none : said;
}

/**
 * What an installed plugin gives agents, from the API's word for it and its reason. A word this
 * build does not know, none, or one that does not go with the reason is one to approve again.
 */
export function installedGiven({
  given,
  notGiven,
}: {
  given: unknown;
  notGiven: unknown;
}): InstalledGiven {
  if (given === 'given' && notGiven === null) return { kind: 'given' };
  if (given === 'nothing' && notGiven === null) return { kind: 'nothing' };
  const reason = reasonOf(notGiven, NOT_KNOWN_GIVEN);
  return given === 'refused' && reason !== NOT_KNOWN_GIVEN
    ? { kind: 'refused', reason }
    : { kind: 'again', reason };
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
export function updateStanding({ installed, carried, changes }: UpdateFacts): UpdateStanding {
  const reasons = new Set<string>();
  if (installed.kind === 'again' || installed.kind === 'refused') reasons.add(installed.reason);
  const nothing = nothingGiven(carried);
  if (nothing !== null) reasons.add(nothing);
  else if (installed.kind === 'nothing') reasons.add(GAVE_NOTHING);

  const lists = isObject(changes) ? listsOf(changes) : null;
  const unchanged = isObject(changes) ? changes.unchanged : false;
  const isListed = lists?.some((list) => list.length > 0) ?? false;
  // Nothing is listed: the same only when the API says it is, or is one that does not say either way.
  const isSame = lists !== null && !isListed && (unchanged === true || unchanged === undefined);
  const isKnown = isObject(changes) && lists !== null && changes.beforeUnknown === null;
  if (!isObject(changes) || lists === null) reasons.add(CANNOT_COMPARE);
  else if (changes.beforeUnknown !== null) reasons.add(reasonOf(changes.beforeUnknown));
  else if (!isListed && !isSame) reasons.add(CANNOT_COMPARE);

  // The page's own words add nothing beside a reason that says more.
  if (reasons.size > 1) reasons.delete(CANNOT_COMPARE);
  if (reasons.size > 0) {
    const toApprove = installed.kind === 'again' || !isKnown || !isSame;
    return { kind: 'new', reasons: [...reasons], toApprove };
  }
  return isListed ? { kind: 'changes' } : { kind: 'same' };
}

/** The same, of a preview as it was read. */
export function standingOf(
  preview: {
    plugins: ReadonlyArray<{ carried: PluginCarried }>;
    changes: { carried: CarriedChanges };
  },
  installed: InstalledGiven,
): UpdateStanding {
  return updateStanding({
    installed,
    carried: preview.plugins[0]?.carried,
    changes: preview.changes.carried,
  });
}
