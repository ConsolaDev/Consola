/**
 * Declarative factory-level (`factory.yml` `plugins:`, `skills:`, `agents:`) and per-agent
 * (`agents/<name>/agent.md` `skills:`) reference parsing and validation. Shared between
 * `parseAgentTeam` and `checkAgentTeamFiles` so both enforce identical bounds and rules.
 */
import { BAD_NAME as BAD_PLUGIN_NAME, foldName, isObjectMember, nameOf } from '../plugins/text';
import type { FactoryPluginReference, FactoryPluginReferences } from './types';

/** An agent's, an automation's, or a local skill's name: its folder's. */
export const TEAM_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,62}$/;

/** A skill name segment inside `<plugin>:<skill>` or `{ <plugin>: { skills: [...] } }`. */
const PLUGIN_SKILL_PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export const FACTORY_PLUGINS_MAX = 50;
export const FACTORY_SKILLS_MAX = 100;
export const FACTORY_AGENTS_MAX = 32;
export const PLUGIN_REF_ITEMS_MAX = 50;
export const AGENT_SKILLS_MAX = 50;

const BAD_TEAM_NAME =
  'lowercase letters, digits, `-` and `_`, starting with a letter or a digit, at most 63 characters';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOwn = (record: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(record, key);

const isPluginSkillPart = (value: string): boolean =>
  PLUGIN_SKILL_PART.test(value) && !value.includes('..') && !isObjectMember(value);

/** Whether `value` is a valid skill reference (`local-skill`, `<plugin>:<skill>`, or `<plugin>:*`). */
export function isSkillRef(value: string): boolean {
  const colon = value.indexOf(':');
  if (colon === -1) return TEAM_NAME_PATTERN.test(value);
  if (value.indexOf(':', colon + 1) !== -1) return false;
  const plugin = value.slice(0, colon);
  const skill = value.slice(colon + 1);
  return nameOf(plugin) !== undefined && (skill === '*' || isPluginSkillPart(skill));
}

/** Whether `value` is a valid plugin subagent reference (`<plugin>:<agent>` or `<plugin>:*`). */
export function isPluginAgentRef(value: string): boolean {
  const colon = value.indexOf(':');
  if (colon === -1 || value.indexOf(':', colon + 1) !== -1) return false;
  const plugin = value.slice(0, colon);
  const agent = value.slice(colon + 1);
  return TEAM_NAME_PATTERN.test(plugin) && (agent === '*' || TEAM_NAME_PATTERN.test(agent));
}

type ReportProblem = (message: string, path: Array<string | number>) => void;

/**
 * Parses a list of skill references (`local-skill`, `<plugin>:<skill>`, or `<plugin>:*`).
 * Returns `undefined` when `value` is not an array or exceeds the cap; otherwise returns the valid
 * entries while reporting any invalid or duplicate item via `problem`.
 */
export function readSkillRefList(
  value: unknown,
  key: string,
  max: number,
  problem: ReportProblem,
): string[] | undefined {
  if (!Array.isArray(value)) {
    problem(
      `Expected \`${key}\` to be a list of skill names (\`local-skill\`, \`<plugin>:<skill>\`, or \`<plugin>:*\`).`,
      [key],
    );
    return undefined;
  }
  if (value.length > max) {
    problem(`\`${key}\` lists at most ${max} skills.`, [key]);
    return undefined;
  }
  const seen = new Set<string>();
  const refs: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index];
    if (typeof item !== 'string' || !isSkillRef(item)) {
      problem(
        `\`${key}[${index}]\` is not a valid skill reference: use a local skill name (${BAD_TEAM_NAME}), \`<plugin>:<skill>\`, or \`<plugin>:*\`.`,
        [key, index],
      );
      continue;
    }
    const folded = foldName(item);
    if (seen.has(folded)) {
      problem(`\`${item}\` is listed twice in \`${key}\`.`, [key, index]);
      continue;
    }
    seen.add(folded);
    refs.push(item);
  }
  return refs;
}

/** Parses `factory.yml`'s `agents:` list (`<plugin>:<agent>` or `<plugin>:*`). */
function readFactoryAgentsList(value: unknown, problem: ReportProblem): string[] {
  if (!Array.isArray(value)) {
    problem('Expected `agents` to be a list of plugin subagents (`<plugin>:<agent>`).', ['agents']);
    return [];
  }
  if (value.length > FACTORY_AGENTS_MAX) {
    problem(`\`agents\` lists at most ${FACTORY_AGENTS_MAX} plugin subagents.`, ['agents']);
    return [];
  }
  const seen = new Set<string>();
  const refs: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index];
    if (typeof item !== 'string' || !isPluginAgentRef(item)) {
      problem(
        `\`agents[${index}]\` must be \`<plugin>:<agent>\` (or \`<plugin>:*\`), with each part using ${BAD_TEAM_NAME}.`,
        ['agents', index],
      );
      continue;
    }
    const folded = foldName(item);
    if (seen.has(folded)) {
      problem(`\`${item}\` is listed twice in \`agents\`.`, ['agents', index]);
      continue;
    }
    seen.add(folded);
    refs.push(item);
  }
  return refs;
}

function readPluginSubList(
  value: unknown,
  plugin: string,
  field: 'skills' | 'agents',
  path: Array<string | number>,
  problem: ReportProblem,
): string[] | undefined {
  if (!Array.isArray(value)) {
    problem(
      `Expected \`${plugin}.${field}\` to be a list of ${field === 'skills' ? 'skill' : 'agent'} names (or \`*\`).`,
      path,
    );
    return undefined;
  }
  if (value.length > PLUGIN_REF_ITEMS_MAX) {
    problem(`\`${plugin}.${field}\` lists at most ${PLUGIN_REF_ITEMS_MAX} items.`, path);
    return undefined;
  }
  const seen = new Set<string>();
  const items: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index];
    const valid =
      typeof item === 'string' &&
      (item === '*' ||
        (field === 'skills' ? isPluginSkillPart(item) : TEAM_NAME_PATTERN.test(item)));
    if (!valid) {
      problem(
        field === 'skills'
          ? `\`${plugin}.skills[${index}]\` is not a valid skill name (or \`*\`).`
          : `\`${plugin}.agents[${index}]\` must be \`*\` or a valid agent name (${BAD_TEAM_NAME}).`,
        [...path, index],
      );
      continue;
    }
    const folded = foldName(item);
    if (seen.has(folded)) {
      problem(`\`${item}\` is listed twice in \`${plugin}.${field}\`.`, [...path, index]);
      continue;
    }
    seen.add(folded);
    items.push(item);
  }
  if (field === 'agents' && items.length > 0 && !TEAM_NAME_PATTERN.test(plugin)) {
    problem(
      `Plugin \`${plugin}\` cannot expose subagents because its plugin name must use ${BAD_TEAM_NAME}.`,
      path,
    );
    return [];
  }
  return items;
}

/**
 * Parses `factory.yml`'s `plugins:` list: each entry is either a plugin name string
 * (`"linear-engineering"`) or `{ <plugin>: { skills?: string[]; agents?: string[] } }`.
 */
function readFactoryPluginsList(value: unknown, problem: ReportProblem): FactoryPluginReference[] {
  if (!Array.isArray(value)) {
    problem(
      'Expected `plugins` to be a list of plugin names or `{ <plugin>: { skills?, agents? } }` entries.',
      ['plugins'],
    );
    return [];
  }
  if (value.length > FACTORY_PLUGINS_MAX) {
    problem(`\`plugins\` lists at most ${FACTORY_PLUGINS_MAX} plugins.`, ['plugins']);
    return [];
  }
  const seen = new Set<string>();
  const refs: FactoryPluginReference[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item: unknown = value[index];
    if (typeof item === 'string') {
      const plugin = nameOf(item);
      if (plugin === undefined) {
        problem(`\`plugins[${index}]\` is not a valid plugin name: ${BAD_PLUGIN_NAME}.`, [
          'plugins',
          index,
        ]);
        continue;
      }
      const folded = foldName(plugin);
      if (seen.has(folded)) {
        problem(`\`${plugin}\` is listed twice in \`plugins\`.`, ['plugins', index]);
        continue;
      }
      seen.add(folded);
      refs.push({ plugin });
      continue;
    }
    if (!isRecord(item) || Object.keys(item).length !== 1) {
      problem(
        `\`plugins[${index}]\` must be a plugin name or a single-key mapping \`{ <plugin>: { skills?, agents? } }\`.`,
        ['plugins', index],
      );
      continue;
    }
    const [rawName] = Object.keys(item);
    const plugin = nameOf(rawName);
    if (plugin === undefined) {
      problem(`\`plugins[${index}]\` names an invalid plugin: ${BAD_PLUGIN_NAME}.`, [
        'plugins',
        index,
      ]);
      continue;
    }
    const folded = foldName(plugin);
    if (seen.has(folded)) {
      problem(`\`${plugin}\` is listed twice in \`plugins\`.`, ['plugins', index]);
      continue;
    }
    const config = item[rawName];
    if (!isRecord(config)) {
      problem(
        `Expected \`plugins[${index}].${plugin}\` to be a mapping with \`skills\` and/or \`agents\`.`,
        ['plugins', index, plugin],
      );
      continue;
    }
    let unknownFound = false;
    for (const key of Object.keys(config)) {
      if (key !== 'skills' && key !== 'agents') {
        unknownFound = true;
        problem(
          `Unknown key \`${key}\` in \`plugins[${index}].${plugin}\`: it takes \`skills\` and \`agents\`.`,
          ['plugins', index, plugin, key],
        );
      }
    }
    const hasSkills = hasOwn(config, 'skills');
    const hasAgents = hasOwn(config, 'agents');
    if (!hasSkills && !hasAgents) {
      if (!unknownFound) {
        problem(
          `Expected \`plugins[${index}].${plugin}\` to specify \`skills\` and/or \`agents\`, or list \`${plugin}\` as a string.`,
          ['plugins', index, plugin],
        );
      }
      continue;
    }
    seen.add(folded);
    const entry: FactoryPluginReference = { plugin };
    if (hasSkills) {
      const skills = readPluginSubList(
        config.skills,
        plugin,
        'skills',
        ['plugins', index, plugin, 'skills'],
        problem,
      );
      if (skills !== undefined) entry.skills = skills;
    }
    if (hasAgents) {
      const agents = readPluginSubList(
        config.agents,
        plugin,
        'agents',
        ['plugins', index, plugin, 'agents'],
        problem,
      );
      if (agents !== undefined) entry.agents = agents;
    }
    refs.push(entry);
  }
  return refs;
}

/**
 * Reads optional `plugins:`, `skills:`, and `agents:` from a parsed `factory.yml` mapping.
 * Returns `undefined` when none of those keys is present.
 */
export function parseFactoryReferences(
  root: Record<string, unknown>,
  problem: ReportProblem,
): FactoryPluginReferences | undefined {
  const hasPlugins = hasOwn(root, 'plugins');
  const hasSkills = hasOwn(root, 'skills');
  const hasAgents = hasOwn(root, 'agents');
  if (!hasPlugins && !hasSkills && !hasAgents) return undefined;

  const plugins = hasPlugins ? readFactoryPluginsList(root.plugins, problem) : [];
  const skills = hasSkills
    ? (readSkillRefList(root.skills, 'skills', FACTORY_SKILLS_MAX, problem) ?? [])
    : [];
  const agents = hasAgents ? readFactoryAgentsList(root.agents, problem) : [];
  return { plugins, skills, agents };
}
