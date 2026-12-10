import { pathsOf, removedPaths } from './factoryDraft';
import type { FactoryDraft } from './factoryDraft';

/**
 * The kinds of file a factory holds, an agent team's, as the Definition page makes them:
 * `factory.yml`, an agent (`agents/<name>/agent.md`), an automation
 * (`automations/<name>/automation.md`), a skill (`skills/<name>/SKILL.md`) and a file inside a
 * skill. The person picks a kind and types a name, never a path, so the page never makes a path the
 * team does not read; and every new file starts from a skeleton factory-spec reads with no issue
 * of its own. A factory's first agent is made its orchestrator, which its automations hand their
 * events to; the automation's skeleton starts nothing until the person turns it on
 * (`enabled: false`).
 *
 * `factory.yml` is no kind a person names: every factory holds one, naming it, so it is never
 * renamed or deleted here, and one is added only to a factory made before that (`factoryYml.ts`).
 *
 * The name rule is the narrowest of factory-spec's (an agent's or automation's folder,
 * `TEAM_NAME_PATTERN`, and a skill's, `AUTOMATION_NAME_PATTERN`), so one name is good for every
 * kind; `factoryKinds.test.ts` pins it against the checker for every kind a name makes.
 */

/** An agent's, automation's or skill's name: its folder's. */
export const NAME_RULE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The kinds a person names, in the order the New menu offers them. */
export type NewKind = 'agent' | 'automation' | 'skill';
export const NEW_KINDS: readonly NewKind[] = ['agent', 'automation', 'skill'];

/** What a path is to an agent team; null for one it does not read (a steps file among them). */
export type FileKind = 'factory' | NewKind | 'skill-file';

/** The longest a file's path may be, in characters: the API's limit. */
export const PATH_MAX = 256;

/** Each kind's tree, and the file its folder holds. */
const KIND_TREES: Record<NewKind, string> = {
  agent: 'agents',
  automation: 'automations',
  skill: 'skills',
};
const KIND_FILES: Record<NewKind, string> = {
  agent: 'agent.md',
  automation: 'automation.md',
  skill: 'SKILL.md',
};

const AGENT_PATH = /^agents\/([^/]+)\/agent\.md$/;
const AUTOMATION_PATH = /^automations\/([^/]+)\/automation\.md$/;
const SKILL_PATH = /^skills\/([^/]+)\/(.+)$/;

export function kindOfPath(path: string): FileKind | null {
  if (path === 'factory.yml') return 'factory';
  if (AUTOMATION_PATH.test(path)) return 'automation';
  if (AGENT_PATH.test(path)) return 'agent';
  const skill = SKILL_PATH.exec(path);
  if (skill) return skill[2] === 'SKILL.md' ? 'skill' : 'skill-file';
  return null;
}

/** The skill a path is inside, by its folder's name; null for a path in no skill. */
export function skillOf(path: string): string | null {
  return SKILL_PATH.exec(path)?.[1] ?? null;
}

/** The folder a new file of `kind` named `name` sits in, with its slash: each kind is a folder. */
export function folderFor(kind: NewKind, name: string): string {
  return `${KIND_TREES[kind]}/${name}/`;
}

/** Where a new file of `kind` named `name` goes: its folder's own file. */
export function pathFor(kind: NewKind, name: string): string {
  return `${folderFor(kind, name)}${KIND_FILES[kind]}`;
}

/** Whether the files hold an agent: a factory's first one is made its orchestrator. */
export function holdsAgent(paths: Iterable<string>): boolean {
  for (const path of paths) if (AGENT_PATH.test(path)) return true;
  return false;
}

// A body is a paragraph on one line, as the editor's rendered view reads it best.
const AUTOMATION_SKELETON = `---
# Starts nothing until you set enabled: true.
enabled: false
triggers:
  - provider: github
    event: pull_request_opened
---

A pull request was opened. Read it, and say in your final message what it changes and what a reviewer should look at first.
`;

const ORCHESTRATOR_SKELETON = `---
description: Leads this factory, and dispatches its other agents.
agentType: ORCHESTRATOR
---

You lead this factory. Read each request, decide what it needs, dispatch the agent best placed for each part, and say in your final message what was done.
`;

const AGENT_SKELETON = `---
description: What this agent does, in one line.
agentType: CUSTOM
---

Say what this agent does, step by step, and what it reports back when it is done.
`;

const skillSkeleton = (name: string) => `---
name: ${name}
description: When to use this skill, in one line.
---

How to do it, step by step.
`;

/**
 * A new file's text: its kind's skeleton, with a skill's name filled in; a skill's file is empty.
 * An agent is the factory's orchestrator when it is its first (`firstAgent`), else one it
 * dispatches.
 */
export function skeletonFor(
  kind: NewKind | 'skill-file',
  name: string,
  { firstAgent = false }: { firstAgent?: boolean } = {},
): string {
  switch (kind) {
    case 'automation':
      return AUTOMATION_SKELETON;
    case 'agent':
      return firstAgent ? ORCHESTRATOR_SKELETON : AGENT_SKELETON;
    case 'skill':
      return skillSkeleton(name);
    case 'skill-file':
      return '';
  }
}

/** What a file's ⋯ (and its right-click, F2 and Delete) does to it. */
export type FileAction = 'rename' | 'delete';

/**
 * What a file's menu offers: `factory.yml` nothing, since every factory holds it and it names the
 * factory; a skill's `SKILL.md` nothing either, its skill's own menu acting on the folder; a file
 * the team does not read (a steps file among them) only Delete; any other file both.
 */
export function fileActionsOf(path: string): readonly FileAction[] {
  const kind = kindOfPath(path);
  if (kind === 'factory' || kind === 'skill') return [];
  if (kind === null) return ['delete'];
  return ['rename', 'delete'];
}

/**
 * The line a new file's caret starts on, from 1: its body's first line, past the front matter of
 * a Markdown file and its blank lines, or past a YAML file's leading comments.
 */
export function bodyLine(text: string): number {
  const lines = text.split('\n').map((line) => line.replace(/\r$/, ''));
  let at = 0;
  const fronted = lines[0] === '---';
  if (fronted) {
    const end = lines.indexOf('---', 1);
    at = end === -1 ? 0 : end + 1;
  }
  while (at < lines.length - 1) {
    const line = (lines[at] ?? '').trim();
    if (line !== '' && (fronted || !line.startsWith('#'))) break;
    at++;
  }
  return Math.min(at, Math.max(lines.length - 1, 0)) + 1;
}

/** What a naming field is for: a new file of a kind, or a new name for a file or a skill. */
export type NamingTarget =
  | { type: 'new'; kind: NewKind }
  | { type: 'new-in-skill'; skill: string }
  | { type: 'rename'; path: string }
  | { type: 'rename-skill'; skill: string };

/** What sits either side of the field: `agents/` and `/agent.md`. */
export function namingParts(target: NamingTarget): { before: string; after: string } {
  switch (target.type) {
    case 'new':
      return target.kind === 'skill' ? { before: 'skills/', after: '/' } : partsOf(target.kind);
    case 'new-in-skill':
      return { before: `skills/${target.skill}/`, after: '' };
    case 'rename-skill':
      return { before: 'skills/', after: '/' };
    case 'rename': {
      const kind = kindOfPath(target.path);
      if (kind === 'automation' || kind === 'agent') return partsOf(kind);
      return { before: `skills/${skillOf(target.path) ?? ''}/`, after: '' };
    }
  }
}

function partsOf(kind: 'automation' | 'agent'): { before: string; after: string } {
  return { before: `${KIND_TREES[kind]}/`, after: `/${KIND_FILES[kind]}` };
}

/** What the field holds as it opens: nothing for a new file, the current name for a rename. */
export function namingStart(target: NamingTarget): string {
  switch (target.type) {
    case 'new':
    case 'new-in-skill':
      return '';
    case 'rename-skill':
      return target.skill;
    case 'rename': {
      const { before, after } = namingParts(target);
      return target.path.slice(before.length, target.path.length - after.length);
    }
  }
}

/** What the draft holds that a name could clash with. */
export type NameFacts = {
  /** Every path in the tree. */
  readonly live: ReadonlySet<string>;
  /** Every path waiting under "Removed on save". */
  readonly removed: ReadonlySet<string>;
};

export function nameFactsOf(draft: FactoryDraft): NameFacts {
  return { live: new Set(pathsOf(draft)), removed: new Set(removedPaths(draft)) };
}

/** Why a name cannot be made. */
export type NameProblem =
  /** Nothing typed: Enter cancels. */
  | 'empty'
  /** It breaks the name rule. */
  | 'rule'
  /** A path inside a skill with an empty, `.` or `..` part, a `\` or a control character. */
  | 'path'
  /** A path inside a skill longer than a factory's paths may be. */
  | 'long'
  /** A file the tree holds, or a folder (an agent's, automation's or skill's) with one in it. */
  | 'taken'
  /** A file waiting under "Removed on save", or a folder with one in it. */
  | 'removed';

/**
 * A name typed in a naming field: the path it makes (a skill's folder, with its slash, for a
 * skill's new name), or why it cannot be made, with the path (or the folder, with its slash) it
 * clashes with. A rename to the file's own name is fine, and does nothing. An agent's or
 * automation's name is its folder's, so it is free only while nothing is in that folder.
 */
export type NameCheck =
  | { ok: true; path: string }
  | { ok: false; problem: NameProblem; path: string | null };

const CONTROL = /\p{Cc}/u;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function checkNaming(target: NamingTarget, text: string, facts: NameFacts): NameCheck {
  if (text === '') return { ok: false, problem: 'empty', path: null };
  const refused = (problem: NameProblem, path: string | null = null): NameCheck => ({
    ok: false,
    problem,
    path,
  });

  if (target.type === 'new' && target.kind === 'skill') return checkSkill(text, null, facts);
  if (target.type === 'rename-skill') return checkSkill(text, target.skill, facts);

  const own = target.type === 'rename' ? target.path : null;
  const { before, after } = namingParts(target);
  const kind = target.type === 'new' ? target.kind : own ? kindOfPath(own) : 'skill-file';
  if (kind === 'skill-file') {
    if (text.includes('\\') || CONTROL.test(text) || LONE_SURROGATE.test(text)) {
      return refused('path');
    }
    if (text.split('/').some((part) => part === '' || part === '.' || part === '..')) {
      return refused('path');
    }
  } else if (!NAME_RULE.test(text)) {
    return refused('rule');
  }
  const path = before + text + after;
  if (path.length > PATH_MAX) return refused('long');
  if (path === own) return { ok: true, path };
  if (kind === 'agent' || kind === 'automation') {
    const folder = folderFor(kind, text);
    const inside = (paths: ReadonlySet<string>) => [...paths].some((at) => at.startsWith(folder));
    if (inside(facts.live)) return refused('taken', facts.live.has(path) ? path : folder);
    if (inside(facts.removed)) return refused('removed', facts.removed.has(path) ? path : folder);
    return { ok: true, path };
  }
  if (facts.live.has(path)) return refused('taken', path);
  if (facts.removed.has(path)) return refused('removed', path);
  return { ok: true, path };
}

/** A skill's name, new (`own` null) or a skill's new one: free only while no path is inside it. */
function checkSkill(text: string, own: string | null, facts: NameFacts): NameCheck {
  if (!NAME_RULE.test(text)) return { ok: false, problem: 'rule', path: null };
  const folder = `skills/${text}/`;
  const made = own === null ? `${folder}SKILL.md` : folder;
  if (text === own) return { ok: true, path: made };
  const inside = (paths: ReadonlySet<string>) => [...paths].some((path) => path.startsWith(folder));
  if (inside(facts.live)) return { ok: false, problem: 'taken', path: folder };
  if (inside(facts.removed)) return { ok: false, problem: 'removed', path: folder };
  return { ok: true, path: made };
}
