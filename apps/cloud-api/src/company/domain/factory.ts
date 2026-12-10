import type { WorkspaceRole } from '../../shared/workspaceRole.js';
import {
  checkAgentTeamFiles,
  FACTORY_ALIAS_PATTERN,
  factoryYmlOf,
  MAX_FACTORY_NAME_LENGTH,
  MAX_FACTORY_TEXT_BYTES,
  newFactoryYmlText,
  renameFactoryYmlText,
} from '@consola/factory-spec';
import type { FactorySpecIssue } from '@consola/factory-spec';
import { teamsSeenBy } from './team.js';
import type { Team } from './team.js';

/**
 * A workspace's factories, held in Consola: a name and an alias, the team that owns it, where its
 * files come from, and its files, versioned. Each save of the files is a new version, numbered
 * from 1, and every earlier version stays readable. A factory is born with a `factory.yml`: its
 * first version holds that file alone, naming it (`newFactoryFiles`).
 *
 * The files are an agent team's, in the layout `packages/factory-spec` reads (`parseAgentTeam`):
 * `factory.yml` (its name, its alias, its repositories and the agents' defaults),
 * `agents/<name>/agent.md`, `automations/<name>/automation.md` and `skills/<name>/…`, each a path
 * inside the factory's folder and its text. The steps design's files are not a factory's any more
 * (dropped 2026-11-28). A set is stored only when factory-spec's `checkAgentTeamFiles` finds no
 * issue in it, so the app holds no version an agent run would refuse to read.
 *
 * The file is the truth for the factory's name and alias. The factory's own name and alias are a
 * copy of its latest version's `factory.yml`, written with that version, so a list reads no file
 * and the workspace keeps both unique. A rename is a save of the latest files with `factory.yml`
 * renamed (`renamedFactoryFiles`). A version saved before `factory.yml` named its factory leaves
 * the name and alias the factory had until its next save.
 *
 * Who sees a factory follows its team (decided 2026-11-21): a person sees the factories of the
 * teams they see (`teamsSeenBy`), so owners and admins see every factory and a member the
 * factories of the teams they are in. Whoever sees a factory may save its files and rename it, and
 * may make one for any team they see, or move one they see to it.
 */

/** Where a factory's files come from. Only stored here, for now; a repository's comes later. */
export type FactorySource = { kind: 'stored' };

/** A factory as the app holds it, without its files. */
export type Factory = {
  /** The factory's id, which the app gives it. */
  readonly id: string;
  /** Its name, as its latest version's `factory.yml` says it (or as it was before any did). */
  readonly name: string;
  /** Its short handle, unique in the workspace, as its latest version's `factory.yml` says it. */
  readonly alias: string;
  /** The team that owns it, which always exists: a team that owns a factory is not deleted. */
  readonly teamId: string;
  readonly source: FactorySource;
  /** Its latest version's number: 1 until it is first saved, its `factory.yml` alone. */
  readonly latestVersion: number;
  /** When its latest version was saved, as an ISO 8601 time. */
  readonly updatedAt: string;
};

/** A factory as one person reads it: with when they starred it, or null for not starred. */
export type StarredFactory = Factory & { readonly starredAt: string | null };

/**
 * `factory` as the person whose stars `stars` holds reads it (`FactoryStarStore.starredBy`: when
 * they starred each factory, by its id).
 */
export function withStar(factory: Factory, stars: ReadonlyMap<string, string>): StarredFactory {
  return { ...factory, starredAt: stars.get(factory.id) ?? null };
}

/** One file of a factory: its path inside the factory's folder, and its text. */
export type FactoryFile = { readonly path: string; readonly content: string };

/** One version of a factory's files, as saved. */
export type FactoryVersion = {
  readonly factoryId: string;
  readonly version: number;
  /** When it was saved, as an ISO 8601 time. */
  readonly savedAt: string;
  /** The id of the person who saved it. */
  readonly savedBy: string;
  /** Its files, by path. */
  readonly files: FactoryFile[];
};

/** A problem with a set of files, in factory-spec's shape: `file` names the file it is in. */
export type FactoryIssue = FactorySpecIssue;

/** The longest a factory's name may be, in characters, once trimmed: `factory.yml`'s rule. */
export const FACTORY_NAME_MAX = MAX_FACTORY_NAME_LENGTH;

export const FACTORY_NAME_PROBLEMS = ['name_missing', 'name_too_long', 'name_invalid'] as const;

/** Why a factory's name is refused. */
export type FactoryNameProblem = (typeof FACTORY_NAME_PROBLEMS)[number];

/** The longest a factory's alias may be, in characters: `factory.yml`'s rule. */
export const FACTORY_ALIAS_MAX = 63;

export const FACTORY_ALIAS_PROBLEMS = ['alias_missing', 'alias_too_long', 'alias_invalid'] as const;

/** Why a factory's alias is refused. */
export type FactoryAliasProblem = (typeof FACTORY_ALIAS_PROBLEMS)[number];

/** Why a factory's name or alias is refused, every problem of both at once. */
export const FACTORY_PROBLEMS = [...FACTORY_NAME_PROBLEMS, ...FACTORY_ALIAS_PROBLEMS] as const;

export type FactoryProblem = FactoryNameProblem | FactoryAliasProblem;

/** What names a factory: its name, and its alias, as its `factory.yml` holds them. */
export type FactoryIdentity = { readonly name: string; readonly alias: string };

/** A control character: a line break, a tab, an escape. */
const CONTROL = /\p{Cc}/u;

/**
 * A factory's name, trimmed, when it is one: between 1 and `FACTORY_NAME_MAX` characters, with no
 * control character in it. Every problem is named at once. Names are unique in a workspace
 * whatever their case, which the app's store holds (`name-taken`).
 */
export function checkFactoryName(
  name: string,
): { ok: true; name: string } | { ok: false; problems: FactoryNameProblem[] } {
  const trimmed = name.trim();
  if (trimmed === '') return { ok: false, problems: ['name_missing'] };
  const problems: FactoryNameProblem[] = [];
  if ([...trimmed].length > FACTORY_NAME_MAX) problems.push('name_too_long');
  if (CONTROL.test(trimmed)) problems.push('name_invalid');
  return problems.length === 0 ? { ok: true, name: trimmed } : { ok: false, problems };
}

/** The characters an alias may hold, wherever they are, whatever its length. */
const ALIAS_CHARACTERS = /^[a-z0-9][a-z0-9_-]*$/;

/**
 * A factory's alias, trimmed, when it is one `factory.yml` takes (`FACTORY_ALIAS_PATTERN`): 1 to
 * `FACTORY_ALIAS_MAX` lowercase letters, digits, `-` and `_`, starting with a letter or a digit.
 * Every problem is named at once. Aliases are unique in a workspace, which the app's store holds
 * (`alias-taken`).
 */
export function checkFactoryAlias(
  alias: string,
): { ok: true; alias: string } | { ok: false; problems: FactoryAliasProblem[] } {
  const trimmed = alias.trim();
  if (trimmed === '') return { ok: false, problems: ['alias_missing'] };
  if (FACTORY_ALIAS_PATTERN.test(trimmed)) return { ok: true, alias: trimmed };
  const problems: FactoryAliasProblem[] = [];
  if (trimmed.length > FACTORY_ALIAS_MAX) problems.push('alias_too_long');
  if (!ALIAS_CHARACTERS.test(trimmed)) problems.push('alias_invalid');
  return { ok: false, problems };
}

/** The path of a factory's `factory.yml`, inside its folder. */
const FACTORY_YML = 'factory.yml';

/**
 * The files a new factory is born with, its first version: a `factory.yml` that names it, in the
 * current version, and nothing else. `identity` is checked first (`checkFactoryName`,
 * `checkFactoryAlias`): factory-spec throws on one its file cannot hold.
 */
export function newFactoryFiles(identity: FactoryIdentity): FactoryFile[] {
  return [{ path: FACTORY_YML, content: newFactoryYmlText(identity) }];
}

/**
 * `files` with their `factory.yml` renamed: its `name`, its `alias`, or both, set to what `change`
 * gives, its comments and every other key kept (factory-spec's `renameFactoryYmlText`). A set with
 * no `factory.yml` is answered as it is, and so is one whose file cannot be read: the check of the
 * set says why it cannot be saved.
 */
export function renamedFactoryFiles(
  files: readonly FactoryFile[],
  change: { readonly name?: string; readonly alias?: string },
): FactoryFile[] {
  return files.map((file) =>
    file.path === FACTORY_YML
      ? { path: file.path, content: renameFactoryYmlText(file.content, change) }
      : file,
  );
}

/** The most files a factory holds. */
export const FACTORY_FILES_MAX = 500;

/** The most a factory's files hold together, in bytes of UTF-8. */
export const FACTORY_BYTES_MAX = 8 * 1024 * 1024;

/** The longest a file's path may be, in characters. */
export const FACTORY_PATH_MAX = 256;

/** A UTF-16 surrogate with no partner, which no UTF-8 text can hold. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * A path inside a factory's folder: segments joined by `/`, none empty, `.` or `..` (so it neither
 * starts nor ends with `/`), no `\`, no control character, at most `FACTORY_PATH_MAX` characters.
 */
function isFactoryPath(path: string): boolean {
  if (path.length > FACTORY_PATH_MAX || path.includes('\\') || CONTROL.test(path)) return false;
  if (LONE_SURROGATE.test(path)) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

const utf8 = new TextEncoder();

const MEGABYTE = 1024 * 1024;

const setIssue = (message: string): FactoryIssue => ({ message, path: '' });
const fileIssue = (file: string, message: string): FactoryIssue => ({ message, file, path: '' });

/**
 * What is wrong with the set itself, before any file is parsed: too many files or bytes, a path
 * that is no path inside a factory or is given twice, and a file the app cannot store as it was
 * sent (over `MAX_FACTORY_TEXT_BYTES`, the most factory-spec reads of one file; a NUL, which a
 * database text cannot hold; or a lone surrogate, which no UTF-8 can).
 */
function setIssues(files: readonly FactoryFile[]): FactoryIssue[] {
  if (files.length > FACTORY_FILES_MAX) {
    return [setIssue(`A factory holds at most ${FACTORY_FILES_MAX} files.`)];
  }
  const issues: FactoryIssue[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const { path, content } of files) {
    const bytes = utf8.encode(content).length;
    total += bytes;
    if (!isFactoryPath(path)) {
      issues.push(
        fileIssue(
          path,
          `\`${path}\` is not a path inside a factory: name it like \`agents/reviewer/agent.md\`, with no empty, \`.\` or \`..\` part.`,
        ),
      );
      continue;
    }
    if (seen.has(path)) {
      issues.push(fileIssue(path, `\`${path}\` is given twice.`));
      continue;
    }
    seen.add(path);
    if (bytes > MAX_FACTORY_TEXT_BYTES) {
      const most = MAX_FACTORY_TEXT_BYTES / MEGABYTE;
      issues.push(fileIssue(path, `\`${path}\` is over ${most} MB, the most a file may hold.`));
    } else if (content.includes('\u0000')) {
      issues.push(fileIssue(path, `\`${path}\` holds a NUL character, which text cannot hold.`));
    } else if (LONE_SURROGATE.test(content)) {
      issues.push(fileIssue(path, `\`${path}\` is not valid text: it holds a lone surrogate.`));
    }
  }
  if (total > FACTORY_BYTES_MAX) {
    issues.unshift(
      setIssue(`A factory holds at most ${FACTORY_BYTES_MAX / MEGABYTE} MB of files.`),
    );
  }
  return issues;
}

/** What checking a set of files found. */
export type FilesCheck =
  /** The set may be stored, and names the factory so (its `factory.yml`'s name and alias). */
  | { ok: true; identity: FactoryIdentity }
  /** It may not: every issue found, each naming its file where it has one. */
  | { ok: false; issues: FactoryIssue[] };

/**
 * Whether a set of files may be stored as a version of a factory. The set itself is checked
 * first (`setIssues`); only a set with no problem of its own is read as an agent team, with
 * factory-spec's `checkAgentTeamFiles`: `factory.yml`, which every set holds, in the current
 * version, naming the factory; every agent, automation and skill and the references across them;
 * and any other path (a steps file among them, `automations/<name>.yaml`, `agents/<name>.md`)
 * refused with the words of where it goes now. The web app checks a set being edited with the
 * same function. Any issue refuses the set. `factory.yml` alone is a set too: a factory with no
 * team yet, which takes no session until it has an orchestrator. A set that may be stored answers
 * the name and alias its `factory.yml` gives, which the factory takes with it.
 */
export function checkFactoryFiles(files: readonly FactoryFile[]): FilesCheck {
  const issues = setIssues(files);
  if (issues.length > 0) return { ok: false, issues };
  const found = checkAgentTeamFiles(files);
  if (found.length > 0) return { ok: false, issues: found };
  const file = factoryYmlOf(files);
  // The stored check refuses a set whose factory.yml does not name the factory, so this holds.
  if (!file || file.name === null || file.alias === null) {
    throw new Error('factory-spec took a set whose factory.yml names no factory');
  }
  return { ok: true, identity: { name: file.name, alias: file.alias } };
}

/**
 * The factories a person sees: those of the teams they see (`teamsSeenBy`), so every factory for
 * owners and admins, and for a member the factories of the teams they are in.
 */
export function factoriesSeenBy(
  person: { personId: string; role: WorkspaceRole },
  teams: readonly Team[],
  factories: readonly Factory[],
): Factory[] {
  const seen = new Set(teamsSeenBy(person, teams).map((team) => team.id));
  return factories.filter((factory) => seen.has(factory.teamId));
}

/**
 * A change to a factory: a new name, a new alias, a new owning team, or any of them together.
 * What it leaves out stays.
 */
export type FactoryChange = {
  readonly name?: string;
  readonly alias?: string;
  readonly teamId?: string;
};

/**
 * Whether a person may make a change to a factory, as making one is judged: they must see the
 * factory (`not-found` when not, so a member learns nothing of another team's), and a move must
 * be to a team they see as well (`team-not-found` when not), so owners and admins may move it to
 * any team and a member only to a team they are in. Whoever sees a factory may rename it, or give
 * it another alias.
 */
export function judgeFactoryChange(
  person: { personId: string; role: WorkspaceRole },
  teams: readonly Team[],
  factory: Factory,
  change: FactoryChange,
): 'allowed' | 'not-found' | 'team-not-found' {
  const seen = new Set(teamsSeenBy(person, teams).map((team) => team.id));
  if (!seen.has(factory.teamId)) return 'not-found';
  if (change.teamId !== undefined && !seen.has(change.teamId)) return 'team-not-found';
  return 'allowed';
}
