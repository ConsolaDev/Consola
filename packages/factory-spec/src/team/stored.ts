/**
 * A factory's files checked as an agent team's, the one kind of factory Consola Cloud keeps since
 * it dropped the steps design (2026-11-28). The cloud's API checks a set with this before it stores
 * it, and its web app the set a person is editing, so the two always say the same.
 *
 *   factory.yml                         what the factory is and its runs' settings, required
 *   agents/<name>/agent.md              an agent
 *   automations/<name>/automation.md    an automation
 *   skills/<name>/…                     a skill: its `SKILL.md` and the files beside it
 *
 * Any other path is a problem of its own, worded for what it is: a steps file
 * (`automations/<name>.yaml`, `agents/<name>.md`, `environments/…`) says where the team keeps the
 * same thing, and so do `factory.yml`'s steps keys (`automations:`, `mcpServers:`). `factory.yml`
 * alone is a factory too: one with no team yet. `factory.yml` must be in the current version
 * (`readFactoryYml`); an older one is refused with how to move it, though a run still reads it.
 *
 * Every issue `parseAgentTeam` finds is one here, so a set this passes is one an agent run reads
 * with no issue. A skill also keeps the rules of `parseSkill` (its frontmatter's `name` and
 * `description`, no hooks, no command run as it loads), as it had while both designs read the same
 * folder; a skill `parseSkill` refuses gets only its words, not the team's for the same fault.
 * The steps design's parser (`parseFactory`) is not used here: the desktop's folder still runs on
 * it. Pure; never throws.
 */
import type { FactorySpecIssue } from '../issues';
import { parseSkill } from '../skills';
import type { SkillFileEntry } from '../skills';
import { MISSING_FACTORY_YML, readFactoryYml } from './factoryYml';
import { parseAgentTeam } from './parse';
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
  if (!files.some((file) => file.path === FACTORY_YML)) {
    issues.push({ message: MISSING_FACTORY_YML, file: FACTORY_YML, path: '' });
  }
  const skills = new Map<string, SkillFileEntry[]>();
  for (const { path, content } of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    if (path === FACTORY_YML) {
      issues.push(...readFactoryYml(content).issues);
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
    const skill = SKILL_OF.exec(file)?.[1];
    if (skill !== undefined && refusedSkills.has(skill)) continue;
    issues.push({ message, file, path: '' });
  }
  issues.push(...skillIssuesFound);
  return issues;
}
