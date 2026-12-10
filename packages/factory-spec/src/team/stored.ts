/**
 * A factory's files checked as an agent team's, the one kind of factory Consola Cloud keeps since
 * it dropped the steps design (2026-11-28). The cloud's API checks a set with this before it stores
 * it, and its web app the set a person is editing, so the two always say the same.
 *
 *   factory.yml                         `version: 1` and `repos:`, the repositories it works in
 *   agents/<name>/agent.md              an agent
 *   automations/<name>/automation.md    an automation
 *   skills/<name>/…                     a skill: its `SKILL.md` and the files beside it
 *
 * Any other path is a problem of its own, worded for what it is: a steps file
 * (`automations/<name>.yaml`, `agents/<name>.md`, `environments/…`) says where the team keeps the
 * same thing, and so do `factory.yml`'s steps keys (`automations:`, `mcpServers:`). No files, or
 * `factory.yml` alone, is a factory too: one with no team yet.
 *
 * Every issue `parseAgentTeam` finds is one here, so a set this passes is one an agent run reads
 * with no issue. A skill also keeps the rules of `parseSkill` (its frontmatter's `name` and
 * `description`, no hooks, no command run as it loads), as it had while both designs read the same
 * folder; a skill `parseSkill` refuses gets only its words, not the team's for the same fault.
 * The steps design's parser (`parseFactory`) is not used here: the desktop's folder still runs on
 * it. Pure; never throws.
 */
import { LineCounter, isMap, isPair, isScalar, parseDocument } from 'yaml';
import { z } from 'zod';
import type { Document } from 'yaml';
import { formatPath, toIssue } from '../issues';
import type { FactorySpecIssue } from '../issues';
import { reposSchema } from '../schema';
import { parseSkill } from '../skills';
import type { SkillFileEntry } from '../skills';
import { documentValue } from '../yamlValue';
import { parseAgentTeam } from './parse';
import { parseFactoryReferences } from './references';
import type { TeamFile } from './types';

const OLD_STEPS = 'the old steps format, which factories no longer run';

const LAYOUT =
  '`factory.yml`, `agents/<name>/agent.md`, `automations/<name>/automation.md` and `skills/<name>/…`';

/** What is wrong with where a file is, or null when it is in one of the team's places. */
function placeProblem(path: string): string | null {
  if (path === 'factory.yml') return null;
  const parts = path.split('/');
  const [top, second] = parts;
  if (top === 'skills') {
    return parts.length >= 3
      ? null
      : `\`${path}\` is not a skill: a skill is a folder, \`skills/<name>/SKILL.md\`.`;
  }
  if (top === 'agents' || top === 'automations') {
    const agents = top === 'agents';
    const own = agents ? 'agent.md' : 'automation.md';
    const kind = agents ? 'agent' : 'automation';
    if (parts.length === 3 && parts[2] === own) return null;
    if (parts.length >= 3) {
      return `\`${path}\` is not read: an ${kind}'s folder holds its \`${own}\` alone.`;
    }
    const steps = (agents ? /^(.+)\.md$/ : /^(.+)\.yaml$/).exec(second ?? '')?.[1];
    return steps
      ? `\`${path}\` is in ${OLD_STEPS}. An ${kind} is a folder now: \`${top}/${steps}/${own}\`.`
      : `\`${path}\` is not an ${kind}: an ${kind} is a folder, \`${top}/<name>/${own}\`.`;
  }
  if (top === 'environments' && parts.length >= 2) {
    return `\`${path}\` is in ${OLD_STEPS}, and an agent team has no environments: remove it.`;
  }
  return `\`${path}\` is not a file a factory reads. A factory holds ${LAYOUT}.`;
}

const FACTORY_YML = 'factory.yml';
const FACTORY_KEYS: ReadonlySet<string> = new Set([
  'version',
  'repos',
  'plugins',
  'skills',
  'agents',
]);

/** `factory.yml`'s keys the steps design read, and what the team does instead. */
const STEPS_KEYS: Readonly<Record<string, string>> = {
  automations: `\`automations:\` is in ${OLD_STEPS}. An automation is a file of its own now: \`automations/<name>/automation.md\`.`,
  mcpServers: `\`mcpServers:\` is in ${OLD_STEPS}. An agent names the MCP servers it uses in its own \`agent.md\`.`,
};

const envelope = z.object({
  version: z.literal(1, { error: 'Expected `version: 1` at the top of the file.' }),
  repos: reposSchema(),
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The line a top-level key is written on, from 1. */
function keyLine(
  doc: Document,
  lineOf: (offset: number | undefined) => number | undefined,
  key: string,
): number | undefined {
  if (!isMap(doc.contents)) return undefined;
  const pair = doc.contents.items.find(
    (item) => isPair(item) && isScalar(item.key) && item.key.value === key,
  );
  return pair && isScalar(pair.key) ? lineOf(pair.key.range?.[0]) : undefined;
}

/**
 * `factory.yml` as an agent team reads it: `version: 1`, `repos:` by the rules the steps design
 * reads it with (`factoryRepositories`), and optional declarative `plugins:`, `skills:` and
 * `agents:` references. An empty file is fine.
 */
function factoryYmlIssues(text: string): FactorySpecIssue[] {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false });
  const lineOf = (offset: number | undefined) =>
    offset === undefined ? undefined : lineCounter.linePos(offset).line;
  const issue = (message: string, line: number | undefined, path: Array<string | number> = []) => ({
    message,
    file: FACTORY_YML,
    path: formatPath(path),
    ...(line !== undefined ? { line } : {}),
  });

  if (doc.errors.length > 0) {
    return doc.errors.map((error) =>
      issue(
        error.message.split('\n')[0].trim(),
        error.linePos?.[0]?.line ?? lineOf(error.pos?.[0]),
      ),
    );
  }
  const value = documentValue(doc);
  if (!value.ok) return [issue(value.message, 1)];
  const root = value.value;
  if (root === null || root === undefined) return [];
  if (!isRecord(root)) return [issue('factory.yml is a mapping of keys, such as `version: 1`.', 1)];

  const issues: FactorySpecIssue[] = [];
  for (const key of Object.keys(root)) {
    if (FACTORY_KEYS.has(key)) continue;
    const message = Object.prototype.hasOwnProperty.call(STEPS_KEYS, key)
      ? STEPS_KEYS[key]
      : `Unknown key \`${key}\` in factory.yml: it takes \`version\`, \`repos\`, \`plugins\`, \`skills\` and \`agents\`.`;
    issues.push(issue(message, keyLine(doc, lineOf, key), [key]));
  }
  const read = envelope.safeParse(root);
  if (!read.success) {
    for (const each of read.error.issues) {
      issues.push({ ...toIssue(each, [], doc, lineOf), file: FACTORY_YML });
    }
  }
  parseFactoryReferences(root, (message, path) => {
    const topKey = typeof path[0] === 'string' ? path[0] : '';
    issues.push(issue(message, keyLine(doc, lineOf, topKey), path));
  });
  return issues;
}

const SKILL_PATH = /^skills\/([^/]+)\/(.+)$/;
const SKILL_OF = /^skills\/([^/]+)(?:\/|$)/;
const utf8 = new TextEncoder();

/** A skill's issues by `parseSkill`, or why it threw, as that skill's one issue. */
function skillIssues(name: string, entries: SkillFileEntry[]): FactorySpecIssue[] {
  try {
    return parseSkill(name, entries).issues;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return [
      {
        message: `Could not read \`skills/${name}\`: ${reason.split('\n')[0].trim().replace(/\.$/, '')}.`,
        file: `skills/${name}`,
        path: '',
      },
    ];
  }
}

/** Every problem with a factory's files read as an agent team, each naming its file. */
export function checkAgentTeamFiles(files: readonly TeamFile[]): FactorySpecIssue[] {
  const issues: FactorySpecIssue[] = [];
  const skills = new Map<string, SkillFileEntry[]>();
  for (const { path, content } of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    if (path === FACTORY_YML) {
      issues.push(...factoryYmlIssues(content));
      continue;
    }
    const problem = placeProblem(path);
    if (problem !== null) {
      issues.push({ message: problem, file: path, path: '' });
      continue;
    }
    const skill = SKILL_PATH.exec(path);
    if (skill?.[1] && skill[2]) {
      skills.set(skill[1], [
        ...(skills.get(skill[1]) ?? []),
        { path: skill[2], bytes: utf8.encode(content) },
      ]);
    }
  }

  const refusedSkills = new Set<string>();
  const skillIssuesFound: FactorySpecIssue[] = [];
  for (const [name, entries] of skills) {
    const found = skillIssues(name, entries);
    if (found.length > 0) refusedSkills.add(name);
    skillIssuesFound.push(...found);
  }

  for (const { file, message } of parseAgentTeam(files).issues) {
    if (file === FACTORY_YML) continue;
    const skill = SKILL_OF.exec(file)?.[1];
    if (skill !== undefined && refusedSkills.has(skill)) continue;
    issues.push({ message, file, path: '' });
  }
  issues.push(...skillIssuesFound);
  return issues;
}
