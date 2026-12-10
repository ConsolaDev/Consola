import type { Caller } from '../domain/caller.js';
import {
  checkFactoryAlias,
  checkFactoryFiles,
  checkFactoryName,
  factoriesSeenBy,
  judgeFactoryChange,
  newFactoryFiles,
  renamedFactoryFiles,
} from '../domain/factory.js';
import type {
  Factory,
  FactoryChange,
  FactoryFile,
  FactoryIssue,
  FactoryProblem,
  FactoryVersion,
} from '../domain/factory.js';
import { FACTORY_TEMPLATES } from '../domain/factoryTemplates.js';
import type { FactoryTemplate } from '../domain/factoryTemplates.js';
import { teamsSeenBy } from '../domain/team.js';
import type { FactoryStore, TeamStore } from './ports.js';

/*
 * A workspace's factories, for the caller a request's session names. Every use case reads and
 * writes the caller's workspace alone (`caller.workspaceId`), and judges what the caller sees by
 * their role there (`caller.role`, read for this request), the way the teams' use cases do: a
 * person sees the factories of the teams they see (`factoriesSeenBy`). Whoever sees a factory may
 * save its files and rename it; a factory they do not see is one that is not there (`not-found`),
 * so a member learns nothing of another team's factories.
 *
 * A factory's name and alias are its latest `factory.yml`'s: making one writes the file, a save
 * takes the names its file gives, and a rename is a save of the latest files with the file renamed.
 * So the factory and its file never disagree, and both stay unique in the workspace.
 *
 * A use case answers in the order it checks: whether what was sent reads, whether the caller sees
 * the team or factory, and only then what the store finds. What the caller sees is read just
 * before the write, not in its transaction: a change applied in between is one write late, never
 * more.
 */

const NOT_FOUND = { kind: 'not-found' } as const;

/** The factory, if the caller sees it now; null when there is none, or it is not theirs to see. */
export async function seenFactory(
  teams: TeamStore,
  factories: FactoryStore,
  caller: Caller,
  factoryId: string,
): Promise<Factory | null> {
  const factory = await factories.get(caller.workspaceId, factoryId);
  if (!factory) return null;
  const [seen] = factoriesSeenBy(caller, await teams.list(caller.workspaceId), [factory]);
  return seen ?? null;
}

export type FactoriesList = { kind: 'listed'; factories: Factory[] };

/**
 * The factories the caller sees: every factory for owners and admins, the factories of the
 * teams they are in for a member.
 */
export async function listFactories(
  teams: TeamStore,
  factories: FactoryStore,
  caller: Caller,
): Promise<FactoriesList> {
  const { workspaceId } = caller;
  const seen = factoriesSeenBy(
    caller,
    await teams.list(workspaceId),
    await factories.list(workspaceId),
  );
  return { kind: 'listed', factories: seen };
}

/**
 * A name and an alias as sent, each trimmed, when both are given and are ones a factory may have;
 * else every problem with either at once. One left out is neither checked nor answered.
 */
function checkNames(input: {
  name?: string;
  alias?: string;
}): { ok: true; names: Names } | { ok: false; problems: FactoryProblem[] } {
  const names: Names = {};
  const problems: FactoryProblem[] = [];
  if (input.name !== undefined) {
    const name = checkFactoryName(input.name);
    if (name.ok) names.name = name.name;
    else problems.push(...name.problems);
  }
  if (input.alias !== undefined) {
    const alias = checkFactoryAlias(input.alias);
    if (alias.ok) names.alias = alias.alias;
    else problems.push(...alias.problems);
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, names };
}

/** A name and an alias, each when it was sent, checked. */
type Names = { name?: string; alias?: string };

export type FactoryCreation =
  | { kind: 'created'; factory: Factory }
  | { kind: 'invalid'; problems: FactoryProblem[] }
  /** The workspace has no team with that id that the caller sees. */
  | { kind: 'team-not-found' }
  | { kind: 'name-taken' }
  | { kind: 'alias-taken' };

/**
 * Makes a factory in the caller's workspace, owned by `teamId`, its files stored here: its first
 * version holds a `factory.yml` naming it (`newFactoryFiles`), and nothing else. The caller may
 * make one for any team they see: any team for owners and admins, a team they are in for a
 * member.
 */
export async function createFactory(
  teams: TeamStore,
  factories: FactoryStore,
  caller: Caller,
  input: { name: string; alias: string; teamId: string },
): Promise<FactoryCreation> {
  const names = checkNames(input);
  if (!names.ok) return { kind: 'invalid', problems: names.problems };
  const { workspaceId, personId } = caller;
  const seen = teamsSeenBy(caller, await teams.list(workspaceId));
  if (!seen.some((team) => team.id === input.teamId)) return { kind: 'team-not-found' };

  const identity = {
    name: names.names.name ?? input.name,
    alias: names.names.alias ?? input.alias,
  };
  const factory = await factories.create(workspaceId, {
    ...identity,
    teamId: input.teamId,
    personId,
    files: newFactoryFiles(identity),
  });
  if (typeof factory === 'string') return { kind: factory };
  return { kind: 'created', factory };
}

export type FactoryRead =
  | { kind: 'found'; factory: Factory; version: FactoryVersion }
  | { kind: 'not-found' };

/** A factory the caller sees, with its latest version's files. */
export async function readFactory(
  teams: TeamStore,
  factories: FactoryStore,
  caller: Caller,
  factoryId: string,
): Promise<FactoryRead> {
  const factory = await seenFactory(teams, factories, caller, factoryId);
  if (!factory) return NOT_FOUND;
  // A version is never changed once saved, so the latest the factory names is read whole, even
  // if another is saved meanwhile.
  const version = await factories.version(caller.workspaceId, factory.id, factory.latestVersion);
  if (!version) throw new Error(`factory ${factory.id} has no version ${factory.latestVersion}`);
  return { kind: 'found', factory, version };
}

export type FactoryChanging =
  | { kind: 'changed'; factory: Factory }
  | { kind: 'invalid'; problems: FactoryProblem[] }
  /**
   * A rename, and the factory's latest files cannot be saved as they are (or, renamed): every
   * issue, as a save of them would answer. Nothing changed; the definition is fixed first.
   */
  | { kind: 'invalid-files'; issues: FactoryIssue[] }
  | { kind: 'not-found' }
  /** The workspace has no team with that id that the caller sees, to move the factory to. */
  | { kind: 'team-not-found' }
  | { kind: 'name-taken' }
  | { kind: 'alias-taken' }
  /** Others saved the factory each time the rename was about to: it was saved no more. */
  | { kind: 'moved'; latestVersion: number };

/** How many times a rename reads the latest version again when a save lands before it. */
const RENAME_LOOKS = 3;

/**
 * Renames a factory the caller sees, gives it another alias, moves it to another team they see,
 * or any of them at once (`judgeFactoryChange`): any team for owners and admins, a team they are
 * in for a member. A move alone changes the factory and nothing else. A new name or alias is a
 * save, by the caller, of the latest files with `factory.yml` renamed (`renamedFactoryFiles`),
 * checked as any save is, so the file and the factory never disagree; a move asked with it lands
 * in the same statement. Latest files that cannot be saved as they are (no `factory.yml` in the
 * current version, or any other issue) are `invalid-files`, with their own issues, and nothing
 * changes. A name and alias the
 * factory has already write nothing, judged anew on each look, so a save that landed first with
 * the same rename is not written again. A change that names nothing changes nothing, and answers
 * the factory as it is.
 */
export async function changeFactory(
  teams: TeamStore,
  factories: FactoryStore,
  caller: Caller,
  factoryId: string,
  input: { name?: string; alias?: string; teamId?: string },
): Promise<FactoryChanging> {
  const names = checkNames(input);
  if (!names.ok) return { kind: 'invalid', problems: names.problems };
  const { workspaceId, personId } = caller;
  let factory = await factories.get(workspaceId, factoryId);
  if (!factory) return NOT_FOUND;
  const change: FactoryChange =
    input.teamId === undefined ? names.names : { ...names.names, teamId: input.teamId };
  const judged = judgeFactoryChange(caller, await teams.list(workspaceId), factory, change);
  if (judged !== 'allowed') return { kind: judged };

  for (let look = 1; ; look++) {
    // Asked again on every look: a save that landed first may have made this very rename.
    const renames =
      (change.name !== undefined && change.name !== factory.name) ||
      (change.alias !== undefined && change.alias !== factory.alias);
    if (!renames) {
      if (change.teamId === undefined || change.teamId === factory.teamId) {
        return { kind: 'changed', factory };
      }
      const moved = await factories.move(workspaceId, factory.id, change.teamId);
      if (typeof moved === 'string') return { kind: moved };
      return { kind: 'changed', factory: moved };
    }

    const latest = await factories.version(workspaceId, factory.id, factory.latestVersion);
    if (!latest) throw new Error(`factory ${factory.id} has no version ${factory.latestVersion}`);
    // The latest files as they are first, so the problems named are the definition's own.
    const asItIs = checkFactoryFiles(latest.files);
    if (!asItIs.ok) return { kind: 'invalid-files', issues: asItIs.issues };
    const files = renamedFactoryFiles(latest.files, change);
    const check = checkFactoryFiles(files);
    if (!check.ok) return { kind: 'invalid-files', issues: check.issues };
    const saving: Parameters<FactoryStore['save']>[2] = {
      baseVersion: factory.latestVersion,
      files,
      personId,
      identity: check.identity,
    };
    if (change.teamId !== undefined) saving.teamId = change.teamId;
    const saved = await factories.save(workspaceId, factory.id, saving);
    if (saved.kind === 'saved') {
      const changed = await factories.get(workspaceId, factory.id);
      return changed ? { kind: 'changed', factory: changed } : NOT_FOUND;
    }
    if (saved.kind !== 'moved') return saved;
    // Someone saved first: the rename is made again on what they saved.
    if (look === RENAME_LOOKS) return saved;
    factory = await factories.get(workspaceId, factory.id);
    if (!factory) return NOT_FOUND;
  }
}

export type FactoryVersionRead =
  | { kind: 'found'; version: FactoryVersion }
  | { kind: 'not-found' }
  /** The factory is the caller's to see, and has no version with that number. */
  | { kind: 'version-not-found' };

/** One version of a factory the caller sees, an earlier one or the latest. */
export async function readFactoryVersion(
  teams: TeamStore,
  factories: FactoryStore,
  caller: Caller,
  factoryId: string,
  version: number,
): Promise<FactoryVersionRead> {
  const factory = await seenFactory(teams, factories, caller, factoryId);
  if (!factory) return NOT_FOUND;
  const read = await factories.version(caller.workspaceId, factory.id, version);
  return read ? { kind: 'found', version: read } : { kind: 'version-not-found' };
}

export type FactorySaving =
  | { kind: 'saved'; version: FactoryVersion }
  /** The files are not an agent team factory-spec reads with no issue: every issue, each naming its file. */
  | { kind: 'invalid'; issues: FactoryIssue[] }
  | { kind: 'not-found' }
  /** The factory's latest version is no longer `baseVersion`: someone saved since. */
  | { kind: 'moved'; latestVersion: number }
  /** The files' `factory.yml` names the factory as another of the workspace is named. */
  | { kind: 'name-taken' }
  /** The files' `factory.yml` gives the factory the alias another of the workspace has. */
  | { kind: 'alias-taken' };

/**
 * Saves `files` as the next version of a factory the caller sees, if they are an agent team with no
 * issue (`checkFactoryFiles`) and the factory's latest version is still `baseVersion`, the one they
 * were edited from. So a save never undoes one it did not see: the second of two saves from one
 * version is `moved`, and its files are saved again only from the latest. The factory takes the
 * name and alias the files' `factory.yml` gives, with the version: a name or alias another factory
 * of the workspace has saves nothing (`name-taken`, `alias-taken`).
 */
export async function saveFactoryFiles(
  teams: TeamStore,
  factories: FactoryStore,
  caller: Caller,
  factoryId: string,
  input: { baseVersion: number; files: readonly FactoryFile[] },
): Promise<FactorySaving> {
  const check = checkFactoryFiles(input.files);
  if (!check.ok) return { kind: 'invalid', issues: check.issues };
  const factory = await seenFactory(teams, factories, caller, factoryId);
  if (!factory) return NOT_FOUND;
  // Asked again by the store's compare-and-set, which a save in between would fail. Asked here
  // first, so a version that cannot be the latest never reaches the database.
  if (input.baseVersion !== factory.latestVersion) {
    return { kind: 'moved', latestVersion: factory.latestVersion };
  }

  const saved = await factories.save(caller.workspaceId, factory.id, {
    baseVersion: input.baseVersion,
    files: input.files,
    personId: caller.personId,
    identity: check.identity,
  });
  switch (saved.kind) {
    case 'saved':
      return { kind: 'saved', version: saved.version };
    case 'team-not-found':
      // A save that moves nothing breaks no key to a team.
      throw new Error(`factory ${factory.id}'s save found no team, which it does not change`);
    default:
      return saved;
  }
}

/**
 * The ready-made factory files a person can start from. Each is offered as it is written, and
 * its files reach a factory only through `saveFactoryFiles`, which checks them as any others.
 */
export function factoryTemplates(): readonly FactoryTemplate[] {
  return FACTORY_TEMPLATES;
}
