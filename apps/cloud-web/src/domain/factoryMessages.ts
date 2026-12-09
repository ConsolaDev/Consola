import { FACTORY_ALIAS_MAX, FACTORY_NAME_MAX } from './factories';
import type {
  FactoriesState,
  FactoryChange,
  FactorySave,
  FactorySourceKind,
  NewFactoryProblem,
  SourceOption,
} from './factories';
import type { BroughtIn, ChangeSummary } from './factoryDraft';
import { kindOfPath, PATH_MAX } from './factoryKinds';
import type { NameCheck, NamingTarget, NewKind } from './factoryKinds';
import type { FactoryPageId } from './factoryNav';
import type { StarAnswer } from './factoryStars';
import type { FactoryYmlFix } from './factoryYml';
import { messageForTeamsState } from './teamMessages';

/** What the Factories section says, for each rule and each answer. */

export const FACTORIES_INTRO =
  'A factory holds automations, agents and skills as files. Its team sees it and changes it.';

/** Who sees which factories, said under the intro to everyone, whatever their role. */
export const FACTORIES_ACCESS_NOTE =
  'Owners and admins see every factory. Everyone else sees their teams’ factories.';

/** Said in the panel's Factory group when the person sees none. */
export const NO_FACTORIES = 'No factories yet';

/** Said where a factory would be made, to someone the API lists in no team. */
export const NO_TEAMS_TO_OWN =
  'You’re not in a team yet, so you can’t make a factory. Ask an owner or admin to add you to one.';

export const TEAM_HINT = 'Its team’s members see it and change it.';

export const MOVE_HINT =
  'Its new team’s members will see it and change it. Owners and admins always see it.';

/** What Move asks before it gives a factory to another team, which changes who sees it. */
export function moveQuestion(factory: string, from: string, to: string): string {
  return `Give ${factory} to ${to}? People in ${from} who aren’t in ${to} won’t see it any more, unless they’re owners or admins.`;
}

/** Said when the only team a person could move a factory to is the one it has. */
export const NO_OTHER_TEAM = 'You’re in no other team to move it to.';

export const SOURCE_HINT = 'Where its files come from can’t change yet.';

/** The name of each source the page shows, the ones that come later included. */
const SOURCE_NAMES: Record<SourceOption['kind'], string> = {
  stored: 'Stored by Consola',
  github: 'GitHub repository',
};

/** What each source means, said under its name. */
const SOURCE_DESCRIPTIONS: Record<SourceOption['kind'], string> = {
  stored: 'Consola keeps its files, and every version of them.',
  github: 'Consola reads its files from a repository you choose.',
};

export function sourceName(kind: FactorySourceKind | SourceOption['kind']): string {
  return SOURCE_NAMES[kind];
}

export function sourceDescription(kind: FactorySourceKind | SourceOption['kind']): string {
  return SOURCE_DESCRIPTIONS[kind];
}

/**
 * A factory's team, named. The API lists every team that owns a factory the person sees, so
 * one missing is a list read between a change and the next load.
 */
export function teamLabel(team: { name: string } | null): string {
  return team ? team.name : 'Another team';
}

const PROBLEMS: Record<NewFactoryProblem, string> = {
  name_missing: 'Give the factory a name.',
  name_too_long: `Keep the name to ${FACTORY_NAME_MAX} characters.`,
  name_invalid: 'Use a name without line breaks or tabs.',
  alias_missing: 'Give the factory an alias.',
  alias_too_long: `Keep the alias to ${FACTORY_ALIAS_MAX} characters.`,
  alias_invalid:
    'Use lowercase letters, digits, dashes and underscores, starting with a letter or a digit.',
  team_missing: 'Choose the team that owns it.',
};

export function messageForFactoryProblem(problem: NewFactoryProblem): string {
  return PROBLEMS[problem];
}

/** What the alias field says, before anything is wrong with it. */
export const ALIAS_HINT =
  'Its short handle: lowercase letters, digits, dashes and underscores. No two factories in this workspace share one.';

/**
 * What a form says, by the field it is about: its name, its alias, its team, or the form as a
 * whole.
 */
export type FactoryFormMessages = { name?: string; alias?: string; team?: string; form?: string };

/** The field a problem with a new factory is said under. */
function fieldOf(problem: NewFactoryProblem): 'name' | 'alias' | 'team' {
  if (problem === 'team_missing') return 'team';
  return problem.startsWith('alias_') ? 'alias' : 'name';
}

/** The problems with a new factory, each under its field, a field's problems in one sentence. */
export function messagesForFactoryProblems(
  problems: readonly NewFactoryProblem[],
): FactoryFormMessages {
  const messages: FactoryFormMessages = {};
  for (const problem of problems) {
    const field = fieldOf(problem);
    const text = messageForFactoryProblem(problem);
    messages[field] = messages[field] ? `${messages[field]} ${text}` : text;
  }
  return messages;
}

/** Why the factories could not be shown. */
export function messageForFactoriesState(
  state: Exclude<FactoriesState, { kind: 'listed' }>,
): string {
  return messageForTeamsState(state);
}

/** What a factory missing from the list says: it is gone, or now another team's. */
export const FACTORY_GONE = 'This factory was deleted, or moved to a team you’re not in.';

/**
 * Why a rename was refused for the factory's files: they have problems that a save would refuse,
 * so the person fixes the definition first.
 */
export function definitionProblemsWords(count: number): string {
  return count === 1
    ? 'This factory’s definition has a problem to fix before it can be renamed.'
    : `This factory’s definition has ${count} problems to fix before it can be renamed.`;
}

/**
 * What the Problems panel says of the change it offers a factory whose `factory.yml` is from
 * before every factory named itself in one (`factoryYmlFixOf`): why, the press's label, and what
 * is said once it is pressed. Nothing is saved until the person saves.
 */
export function factoryYmlFixWords(fix: FactoryYmlFix) {
  if (fix.kind === 'add') {
    return {
      words: 'This factory has no factory.yml, which names it. Add one with its name and alias.',
      label: 'Add factory.yml',
      done: 'factory.yml added, naming this factory. Save to keep it.',
    };
  }
  return {
    words: `factory.yml is version ${fix.from}, from before every factory named itself in it. Moving it to version ${fix.to} adds this factory’s name and alias, and keeps its repositories and comments.`,
    label: `Move to version ${fix.to}`,
    done: `factory.yml moved to version ${fix.to}. Review it, then save.`,
  };
}

/** The way to the definition, beside why a rename waits on it. */
export const OPEN_DEFINITION = 'Open the definition';

/**
 * What a change that did not go through says, under the field it is about, or nothing for one
 * that did. `about` is the field the person changed, which an unexplained refusal goes under.
 */
export function messagesForFactoryChange(
  change: FactoryChange,
  about: 'name' | 'alias' = 'name',
): FactoryFormMessages {
  switch (change.kind) {
    case 'changed':
      return {};
    case 'invalid':
      return change.problems.length > 0
        ? messagesForFactoryProblems(change.problems)
        : { [about]: `That ${about} can’t be used.` };
    case 'name-taken':
      return { name: 'Another factory already has that name.' };
    case 'alias-taken':
      return { alias: 'Another factory already has that alias.' };
    case 'invalid-files':
      return { form: definitionProblemsWords(Math.max(change.issues.length, 1)) };
    case 'version-moved':
      return {
        form: 'Someone saved this factory as it was being renamed, so nothing changed. Try again.',
      };
    case 'team-not-found':
      return {
        team: 'That team was deleted, or you’re not in it any more. The list is up to date now.',
      };
    case 'factory-not-found':
      return { form: FACTORY_GONE };
    case 'switched':
    case 'signed-out':
    case 'unavailable':
      return { form: messageForFactoriesState(change) };
  }
}

/**
 * Said beside a factory's name and alias while its definition has unsaved changes in this tab: a
 * rename is saved as a version of its own, under them.
 */
export const RENAME_OVER_EDITS =
  'Your unsaved changes to the definition stay. Renaming saves a version of its own, which the definition asks you to bring in before you save them.';

/** Each page of a factory, as the panel lists it and the breadcrumb bar names it. */
export const FACTORY_PAGE_LABELS: Record<FactoryPageId, string> = {
  session: 'New session',
  definition: 'Factory definition',
  settings: 'Settings',
};

/** The current factory's runs, as the panel lists them under the picker. */
export const FACTORY_RUNS_LABEL = 'Runs';

/** What opens the picker, beside the factory's name in the panel and in the bar. */
export const SWITCH_FACTORY = 'Switch factory';

/** The picker's trigger in the panel, named for a screen reader: the factory, then what it does. */
export function pickerTriggerLabel(factoryName: string): string {
  return `${factoryName}, ${SWITCH_FACTORY.toLowerCase()}`;
}

/** The picker's search field: where the keyboard lands as it opens. */
export const PICKER_PLACEHOLDER = 'Switch to…';
export const PICKER_SEARCH_LABEL = 'Find a factory';

/** The picker's foot, and the Factories page's button. */
export const ALL_FACTORIES = 'All factories';
export const NEW_FACTORY = 'New factory';

/** What the picker and the Factories page offer when nothing matches what was typed. */
export function newFactoryNamed(name: string): string {
  return `New factory named “${name}”`;
}

/** Said where the picker's or the Factories page's search matches no factory. */
export function noFactoryMatches(query: string): string {
  return `No factory matches “${query.trim()}”.`;
}

/** The Factories page's search. */
export const SEARCH_FACTORIES = 'Search factories…';

/** The Factories page with no factory to list: what fills it. */
export const NO_FACTORIES_TITLE = 'No factories yet';
export const NO_FACTORIES_WORDS =
  'A factory holds the automations, agents and skills a team runs. Make the first one, and its team can start sessions with it.';

/** A factory's latest version, as the Factories page lists it. */
export function versionWords(version: number): string {
  return `Version ${version}`;
}

/** The panel's one line for factories it could not list, short beside the page's sentences. */
export function sidebarLineForFactoriesState(
  state: Exclude<FactoriesState, { kind: 'listed' }>,
): string {
  switch (state.kind) {
    case 'unavailable':
      return 'Consola Cloud isn’t answering.';
    case 'switched':
      return 'Another workspace is open now. Reload.';
    case 'signed-out':
      return 'Signed out. Reload to sign in.';
  }
}

export const LOADING_FACTORIES = 'Loading…';

/** The panel's group of the factories the person starred. */
export const STARRED = 'Starred';

/** A star's button, named for its factory: whether it is starred is its pressed state. */
export function starLabel(factoryName: string): string {
  return `Star ${factoryName}`;
}

/** What pressing a star does, as its tip says. */
export function starTip(starred: boolean): string {
  return starred ? 'Unstar' : 'Star';
}

/** Why a press of a factory's star did not hold, in one line. */
export function starFailureLine(
  factoryName: string,
  starred: boolean,
  answer: Exclude<StarAnswer, { kind: 'done' }>,
): string {
  const tried = `Couldn’t ${starred ? 'star' : 'unstar'} ${factoryName}`;
  switch (answer.kind) {
    case 'not-found':
      return `${tried}: it was deleted, or moved to a team you’re not in.`;
    case 'unavailable':
      return `${tried}. Consola Cloud isn’t answering.`;
    case 'switched':
      return `${tried}: another workspace is open now. Reload.`;
    case 'signed-out':
      return `${tried}: you’ve been signed out. Reload to sign in.`;
  }
}

/** Said where a factory's definition has no files yet, and what fills it. */
export const NO_FILES = 'No files yet.';
export const NO_FILES_HINT =
  'Start with an agent: the first one leads the factory, and its automations hand it their events. Nothing is kept until you save.';

/** What the New menu and each folder's + offer. */
export const NEW_LABELS: Record<NewKind, string> = {
  agent: 'New agent',
  automation: 'New automation',
  skill: 'New skill',
};

/** A skill's +: a file inside it. */
export function newInSkillLabel(skill: string): string {
  return `New file in ${skill}`;
}

/** A row's ⋯, named for a screen reader. */
export function moreLabel(name: string): string {
  return `More for ${name}`;
}

/** The foot of the tree, where removed files wait until Save. */
export const REMOVED_ON_SAVE = 'Removed on save';

/** Why Restore waits: a file is at a path the removed one would take. */
export function restoreBlocked(path: string): string {
  return `${path} is a file again: rename or remove it to restore this.`;
}

/** Said to a screen reader as a file, or a skill, leaves the tree, and as it comes back. */
export function removedSaid(label: string): string {
  return `${label} is under Removed on save, where Restore brings it back.`;
}

export function restoredSaid(label: string): string {
  return `Restored ${label}.`;
}

/** A renamed file's mark, as its title says it. */
export function renamedTitle(from: string): string {
  return `Renamed from ${from}`;
}

/** A naming field's name, for a screen reader. */
export function namingLabel(target: NamingTarget): string {
  switch (target.type) {
    case 'new':
      return `Name the new ${target.kind}`;
    case 'new-in-skill':
      return `Path of the new file in ${target.skill}`;
    case 'rename':
      return `New name for ${target.path}`;
    case 'rename-skill':
      return `New name for the skill ${target.skill}`;
  }
}

/** What a naming field says while the name is fine, or nothing is typed yet. */
export const NAME_HINT = 'Lowercase letters, numbers and dashes.';
export const SKILL_FILE_HINT = 'A path inside the skill, such as refs/queries.md.';

/** What a folder is, by its tree, said where a new name would take it: `agents/x/` is an agent. */
function folderKind(folder: string): string {
  if (folder.startsWith('agents/')) return 'an agent';
  if (folder.startsWith('automations/')) return 'an automation';
  return 'a skill';
}

/**
 * The one sentence under a naming field: what a name needs, or why the one typed cannot be made.
 * A refused name's sentence differs from the hint, so a screen reader hears it change.
 */
export function nameSentence(
  target: NamingTarget,
  check: NameCheck,
): { text: string; refused: boolean } {
  const inSkill =
    target.type === 'new-in-skill' ||
    (target.type === 'rename' && kindOfPath(target.path) === 'skill-file');
  const hint = { text: inSkill ? SKILL_FILE_HINT : NAME_HINT, refused: false };
  if (check.ok || check.problem === 'empty') return hint;
  const path = check.path ?? '';
  const refused = (text: string) => ({ text, refused: true });
  switch (check.problem) {
    case 'rule':
      return refused(
        'Use only lowercase letters, numbers and dashes, starting with a letter or number, up to 63 characters.',
      );
    case 'path':
      return refused(
        String.raw`Use a path inside the skill, with no empty, “.” or “..” part and no “\”.`,
      );
    case 'long':
      return refused(`Keep the whole path to ${PATH_MAX} characters.`);
    case 'taken':
      return refused(
        path.endsWith('/')
          ? `There’s already ${folderKind(path)} at ${path}.`
          : `There’s already a file at ${path}.`,
      );
    case 'removed':
      return refused(`${path} is under Removed on save. Restore it, or choose another name.`);
  }
}

/** What Save will do, in a line: "2 new · 1 removed · 3 changed"; empty for nothing. */
export function changeLine(summary: ChangeSummary): string {
  const parts: string[] = [];
  if (summary.added > 0) parts.push(`${summary.added} new`);
  if (summary.renamed > 0) parts.push(`${summary.renamed} renamed`);
  if (summary.removed > 0) parts.push(`${summary.removed} removed`);
  if (summary.changed > 0) parts.push(`${summary.changed} changed`);
  return parts.join(' · ');
}

/** What the panel's dot on a factory's definition means. */
export const UNSAVED_EDITS = 'Unsaved changes';

/** Said where a factory's definition would be, when the page's code could not be loaded. */
export const DEFINITION_NOT_LOADED =
  'The factory’s files couldn’t be loaded on this page. Reload it to try again.';

/** The banner over a factory's definition, until the person hides it for good. */
export const DEFINITION_BANNER_TITLE = 'Your factory is defined in code';
export const DEFINITION_BANNER_TEXT =
  'Its automations, agents and skills live as files. Add, edit, rename and remove them here, and Save keeps them as the next version.';

/** Said in the file list when its filter matches no file. */
export function noFileMatches(filter: string): string {
  return `No file matches “${filter.trim()}”.`;
}

/** How many problems the files have, as the Problems panel heads them. */
export function problemsCount(count: number): string {
  if (count === 0) return 'No problems';
  return count === 1 ? '1 problem' : `${count} problems`;
}

/** Why Save is off while the files have problems. */
export function fixToSave(count: number): string {
  return count === 1 ? 'Fix the problem to save.' : `Fix the ${count} problems to save.`;
}

/** Said in place of the problems while the page's check cannot run, as a save still can. */
export const CHECK_UNAVAILABLE =
  'The files can’t be checked on this page right now. Saving still checks them.';

/** Said on factory.yml's `name:` when a save found another factory of the workspace has it. */
export const NAME_TAKEN_IN_FILE =
  'Another factory in this workspace already has this name. Give this one another `name`.';

/** Said on factory.yml's `alias:` when a save found another factory of the workspace has it. */
export const ALIAS_TAKEN_IN_FILE =
  'Another factory in this workspace already has this alias. Give this one another `alias`.';

/** Said over the problems the API found that the page's own check did not. */
export const API_FOUND_PROBLEMS = 'Saving found problems, so nothing was saved.';

/** What Discard asks before it drops the person's changes. */
export function discardQuestion(files: number): string {
  return files === 1
    ? 'Discard your changes to 1 file? This can’t be undone.'
    : `Discard your changes to ${files} files? This can’t be undone.`;
}

/** Said when someone saved a newer version while the person was editing. */
export function versionMovedLine(latestVersion: number): string {
  return `Version ${latestVersion} was saved while you were editing. Saving now would undo it, so bring it in first.`;
}

export function bringInLabel(latestVersion: number): string {
  return `Bring in version ${latestVersion}`;
}

/** What bringing a newer version in came to: the files to check before saving, if any. */
export function broughtInLine(
  version: number,
  { bothChanged, goneThere, removedChanged, followed }: Omit<BroughtIn, 'draft'>,
): string {
  const said = [`Brought in version ${version}.`];
  if (bothChanged.length > 0) {
    said.push(
      `You and they both changed ${listOf(bothChanged)}: yours is kept, so check it before saving.`,
    );
  }
  if (goneThere.length > 0) {
    said.push(`Version ${version} removed ${listOf(goneThere)}: saving adds your copy back.`);
  }
  if (removedChanged.length > 0) {
    const one = removedChanged.length === 1;
    said.push(
      `Version ${version} changed ${listOf(removedChanged)}, which you removed: ${one ? 'it stays' : 'they stay'} removed, and Restore brings back yours.`,
    );
  }
  if (followed.length > 0) {
    const one = followed.length === 1;
    said.push(
      one
        ? `Version ${version} changed ${listOf(followed)} under its old name: the change moved with your rename, so check it before saving.`
        : `Version ${version} changed ${listOf(followed)} under their old names: the changes moved with your renames, so check them before saving.`,
    );
  }
  if (said.length === 1) said.push('Your changes are on top of it.');
  return said.join(' ');
}

const LIST = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

function listOf(paths: readonly string[]): string {
  return LIST.format(paths);
}

/** What a save that did not land says; a refusal of the files themselves shows as problems. */
export function messageForSave(
  answer: Exclude<
    FactorySave,
    | { kind: 'saved' }
    | { kind: 'invalid' }
    | { kind: 'version-moved' }
    | { kind: 'name-taken' }
    | { kind: 'alias-taken' }
  >,
): string {
  switch (answer.kind) {
    case 'too-large':
      return 'These files are more than a factory can hold, so nothing was saved.';
    case 'not-found':
      return FACTORY_GONE;
    default:
      return messageForFactoriesState(answer);
  }
}

const RELATIVE = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const ON_DATE = new Intl.DateTimeFormat('en', { dateStyle: 'medium' });

/**
 * When something was saved, said: "just now", "5 minutes ago", "3 hours ago", "yesterday", "4
 * days ago", then its date. Null for a time that cannot be read.
 */
export function whenSaved(savedAt: string, now: Date): string | null {
  const date = new Date(savedAt);
  if (Number.isNaN(date.getTime())) return null;
  const seconds = Math.max(0, Math.round((now.getTime() - date.getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return RELATIVE.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return RELATIVE.format(-hours, 'hour');
  const startOf = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate());
  // Rounded, so a day that is 23 or 25 hours long (a clock change) still counts as one.
  const days = Math.round((startOf(now).getTime() - startOf(date).getTime()) / 86_400_000);
  if (days <= 6) return RELATIVE.format(-Math.max(days, 1), 'day');
  return ON_DATE.format(date);
}

/** A factory's version, as its definition heads it: "Version 3, saved 2 hours ago". */
export function versionLine(version: { version: number; savedAt: string }, now: Date): string {
  const when = whenSaved(version.savedAt, now);
  return when ? `Version ${version.version}, saved ${when}` : `Version ${version.version}`;
}

/**
 * When a version was saved, and by the person if it was them: "saved 2 hours ago", "saved just
 * now by you". Someone else is not named: the page holds no one's name but the person's.
 */
export function savedWords(
  version: { savedAt: string; savedBy: string },
  now: Date,
  personId: string,
): string | null {
  const when = whenSaved(version.savedAt, now);
  if (!when) return null;
  return version.savedBy === personId ? `saved ${when} by you` : `saved ${when}`;
}

/** The definition's control that offers ready-made files. */
export const ADD_TEMPLATE = 'Add a template';

/** Over the templates offered: what adding one does. */
export const TEMPLATES_NOTE =
  'A template’s files join this factory’s as unsaved changes. A file at the same path is replaced, but factory.yml keeps this factory’s name, alias and repositories, and takes only the defaults it doesn’t set. Nothing is saved until you save.';

/** While the templates are read. */
export const TEMPLATES_LOADING = 'Loading the templates…';

/** No template to offer. */
export const NO_TEMPLATES = 'There are no templates to add yet.';

const filesWord = (count: number) => (count === 1 ? '1 file' : `${count} files`);

/** How many files a template holds, on its row. */
export function templateFilesCount(count: number): string {
  return filesWord(count);
}

/**
 * What adding a template did, said once it is added: how many files it added and replaced, and
 * that nothing is saved until the person saves.
 */
export function templateAddedLine(
  name: string,
  added: readonly string[],
  replaced: readonly string[],
  skipped: readonly string[] = [],
): string {
  const changed = added.length + replaced.length;
  const left =
    skipped.length > 0
      ? ` It left ${filesWord(skipped.length)} under Removed on save alone: restore ${
          skipped.length === 1 ? 'it' : 'them'
        } and add ${name} again to take its version.`
      : '';
  if (changed === 0) {
    return skipped.length > 0
      ? `${name} changed nothing.${left}`
      : `This factory already holds every file of ${name} as it is. Nothing changed.`;
  }
  const done = [
    added.length > 0 ? `added ${filesWord(added.length)}` : null,
    replaced.length > 0 ? `replaced ${filesWord(replaced.length)}` : null,
  ].filter((part) => part !== null);
  const them = changed === 1 ? 'it' : 'them';
  return `${name} ${done.join(' and ')}. Save to keep ${them}, or Discard to drop ${them}.${left}`;
}
