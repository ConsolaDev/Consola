/*
 * A plugin's skills, commands and subagents: the Markdown files of its folder. Internal.
 */
import { MAX_AGENT_SKILLS, readAgentServers } from '../agents';
import type { AgentServer } from '../agents';
import type { Folder } from './folder';
import { COMPONENTS_MAX, PLUGIN_MANIFEST_PATH } from './limits';
import { describedBy, isPersonOnly, readMarkdown } from './markdown';
import { baseName, folderOf, joined } from './paths';
import { descriptionOf, foldName, isRecord, isSet, labelOf, lineOf, own, quoted } from './text';
import type { JsonRecord, Problems } from './text';
import type { PluginAgent, PluginCommand, PluginSkill } from './types';

/** A manifest's or an entry's fields, and the file they are written in. */
export type Declaration = { path: string; fields: JsonRecord };

const SKILL_FILE = 'SKILL.md';

type NamedFile = { path: string; name: string };

/** Each path once and no more than the cap, settled before any of them is read. */
function settled<F>(
  files: readonly F[],
  pathOf: (file: F) => string,
  what: string,
  problems: Problems,
): F[] {
  const byPath = new Map<string, F>();
  for (const file of files) if (!byPath.has(pathOf(file))) byPath.set(pathOf(file), file);
  if (byPath.size > COMPONENTS_MAX) {
    problems.add('', `It has more than the ${COMPONENTS_MAX} ${what} Consola reads.`);
  }
  return [...byPath.values()].slice(0, COMPONENTS_MAX);
}

/** Keeps the first component of each name, where case is ignored. */
function firstOfEachName<C extends { name: string; path: string }>(
  components: readonly C[],
  what: string,
  problems: Problems,
): C[] {
  const named = new Map<string, C>();
  for (const component of components) {
    const key = foldName(component.name);
    const earlier = named.get(key);
    if (earlier === undefined) named.set(key, component);
    else if (earlier.path !== component.path || component.path === PLUGIN_MANIFEST_PATH) {
      problems.add(
        component.path,
        `It is a ${what} named ${quoted(component.name)}, as ${quoted(earlier.path)} is, so it was left out.`,
      );
    }
  }
  return [...named.values()];
}

function skillAt(
  folder: Folder,
  path: string,
  ownName: string,
  problems: Problems,
): PluginSkill | undefined {
  const file = joined(path, SKILL_FILE);
  const read = folder.markdown(file);
  if (read === undefined) {
    problems.add(file, 'It is not text.');
    return undefined;
  }
  if (read.problem !== undefined) problems.add(file, read.problem);
  const name = labelOf(own(read.data, 'name')) ?? labelOf(path === '' ? ownName : baseName(path));
  if (name === undefined) {
    problems.add(file, 'It has no name a skill can have.');
    return undefined;
  }
  return {
    name,
    description: describedBy(read),
    path,
    personOnly: isPersonOnly(read),
    // A plugin that is itself a skill keeps its manifests to itself.
    files: folder.under(path).filter((one) => path !== '' || !one.startsWith('.claude-plugin/')),
  };
}

/** The folders that hold a `SKILL.md`, one step inside a folder. */
function skillFoldersIn(folder: Folder, parent: string, problems: Problems): string[] {
  const depth = parent === '' ? 2 : parent.split('/').length + 2;
  const found: string[] = [];
  for (const path of folder.under(parent)) {
    if (path.split('/').length !== depth) continue;
    const name = baseName(path);
    if (name === SKILL_FILE) found.push(folderOf(path));
    else if (name.toLowerCase() === SKILL_FILE.toLowerCase()) {
      problems.add(path, '`SKILL.md` is spelled another way, so it is not read as a skill.');
    }
  }
  return found;
}

/**
 * The skills of `skills/` and of each folder a declaration names: one that holds a `SKILL.md`, or
 * one of such folders. `onlyDeclared` leaves `skills/` out. With neither, a `SKILL.md` at the root
 * makes the plugin one skill, under its own name.
 */
export function skillsOf(
  folder: Folder,
  declarations: readonly Declaration[],
  options: { onlyDeclared: boolean; pluginName: string },
  problems: Problems,
): PluginSkill[] {
  const places: string[] = [];
  if (!options.onlyDeclared) {
    const inside = skillFoldersIn(folder, 'skills', problems);
    places.push(...inside);
    if (inside.length === 0 && folder.has(joined('skills', SKILL_FILE))) places.push('skills');
  }
  const isDeclared = declarations.some(({ fields }) => isSet(fields, 'skills'));
  for (const { path: file, fields } of declarations) {
    for (const path of folder.componentPaths('skills', own(fields, 'skills'), file, problems)) {
      if (folder.has(joined(path, SKILL_FILE))) places.push(path);
      else if (folder.has(path) && baseName(path) === SKILL_FILE) places.push(folderOf(path));
      else {
        const inside = skillFoldersIn(folder, path, problems);
        if (inside.length === 0 && path !== 'skills') {
          problems.add(file, `\`skills\` names ${quoted(path)}, which holds no skill.`);
        }
        places.push(...inside);
      }
    }
  }
  if (!isDeclared && folder.under('skills').length === 0 && folder.has(SKILL_FILE)) places.push('');

  const skills: PluginSkill[] = [];
  for (const place of settled(places, (path) => path, 'skills', problems)) {
    const skill = skillAt(folder, place, options.pluginName, problems);
    if (skill !== undefined) skills.push(skill);
  }
  return withOwnFiles(firstOfEachName(skills, 'skill', problems));
}

/** Each file in the skill whose folder holds it most closely, and in no other: so each is there once. */
function withOwnFiles(skills: readonly PluginSkill[]): PluginSkill[] {
  const folders = new Set(skills.map((skill) => skill.path));
  const closest = (file: string): string => {
    let path = folderOf(file);
    while (!folders.has(path) && path !== '') path = folderOf(path);
    return path;
  };
  return skills.map((skill) => ({
    ...skill,
    files: skill.files.filter((file) => closest(file) === skill.path),
  }));
}

const isMarkdown = (path: string): boolean =>
  /\.md$/i.test(path) && !baseName(path).startsWith('.');

/** A file's name from a folder: its folders and its own, joined with `:` (`db:migrate`). */
function namedFrom(path: string, parent: string): string {
  const rest = parent === '' ? path : path.slice(parent.length + 1);
  const parts = rest.replace(/\.md$/i, '').split('/');
  return (
    parts.length > 1 && parts[parts.length - 1] === 'SKILL' ? parts.slice(0, -1) : parts
  ).join(':');
}

/** The Markdown files a key's paths name, each with its name; a folder stands for all of its files. */
function declaredFiles(
  folder: Folder,
  key: string,
  { path: file, fields }: Declaration,
  problems: Problems,
): NamedFile[] {
  const files: NamedFile[] = [];
  for (const path of folder.componentPaths(key, own(fields, key), file, problems)) {
    if (!folder.has(path)) {
      for (const inside of folder.under(path).filter(isMarkdown)) {
        files.push({ path: inside, name: namedFrom(inside, path) });
      }
    } else if (isMarkdown(path)) files.push({ path, name: namedFrom(baseName(path), '') });
    else problems.add(file, `\`${key}\` names ${quoted(path)}, which is not a Markdown file.`);
  }
  return files;
}

/** The default folder's files, unless the plugin's own fields name others in their place. */
function defaultFiles(
  folder: Folder,
  key: 'commands' | 'agents',
  declarations: readonly Declaration[],
  problems: Problems,
): NamedFile[] {
  const files = folder
    .under(key)
    .filter(isMarkdown)
    .map((path) => ({ path, name: namedFrom(path, key) }));
  const [first] = declarations;
  if (first === undefined || !isSet(first.fields, key)) return files;
  const value = own(first.fields, key);
  const named = isRecord(value)
    ? Object.values(value).map((item) => (isRecord(item) ? own(item, 'source') : item))
    : Array.isArray(value)
      ? value
      : [value];
  const namesInside = named.some(
    (item) => typeof item === 'string' && new RegExp(`^(?:\\./)?${key}(?:/|$)`).test(item),
  );
  if (files.length > 0 && !namesInside) {
    problems.add(first.path, `\`${key}/\` is not read, because \`${key}\` names other files.`);
  }
  return [];
}

function commandAt(
  folder: Folder,
  { path, name }: NamedFile,
  problems: Problems,
): PluginCommand | undefined {
  const read = folder.markdown(path);
  const label = labelOf(name);
  if (read === undefined || label === undefined) {
    problems.add(
      path,
      read === undefined ? 'It is not text.' : 'It has no name a command can have.',
    );
    return undefined;
  }
  if (read.problem !== undefined) problems.add(path, read.problem);
  return { name: label, description: describedBy(read), path };
}

/** A `commands` map: each name with its `source` file, or its `content` written there. */
function mappedCommands(
  folder: Folder,
  map: JsonRecord,
  declaredIn: string,
  problems: Problems,
): PluginCommand[] {
  const commands: PluginCommand[] = [];
  const entries = Object.entries(map);
  if (entries.length > COMPONENTS_MAX) {
    problems.add('', `It has more than the ${COMPONENTS_MAX} commands Consola reads.`);
  }
  for (const [key, given] of entries.slice(0, COMPONENTS_MAX)) {
    const name = labelOf(key);
    if (name === undefined) {
      problems.add(declaredIn, `\`commands\` names ${quoted(key)}, which is not a name.`);
      continue;
    }
    const source = isRecord(given) ? own(given, 'source') : given;
    const content = isRecord(given) ? own(given, 'content') : undefined;
    const described = isRecord(given) ? descriptionOf(own(given, 'description')) : undefined;
    if (typeof source === 'string') {
      const path = folder.componentFile('commands', source, declaredIn, problems);
      const command = path === undefined ? undefined : commandAt(folder, { path, name }, problems);
      if (command !== undefined) {
        commands.push(described === undefined ? command : { ...command, description: described });
      }
    } else if (typeof content === 'string') {
      const description = described ?? describedBy(readMarkdown(content, folder.budget));
      commands.push({ name, description, path: declaredIn });
    } else {
      problems.add(
        declaredIn,
        `\`commands\` has ${quoted(name)} with neither a \`source\` file nor its \`content\`.`,
      );
    }
  }
  return commands;
}

export function commandsOf(
  folder: Folder,
  declarations: readonly Declaration[],
  problems: Problems,
): PluginCommand[] {
  const files = [...defaultFiles(folder, 'commands', declarations, problems)];
  const mapped: PluginCommand[] = [];
  for (const declaration of declarations) {
    const value = own(declaration.fields, 'commands');
    if (isRecord(value)) {
      mapped.push(...mappedCommands(folder, value, declaration.path, problems));
    } else files.push(...declaredFiles(folder, 'commands', declaration, problems));
  }
  const commands: PluginCommand[] = [];
  for (const file of settled(files, (one) => one.path, 'commands', problems)) {
    const command = commandAt(folder, file, problems);
    if (command !== undefined) commands.push(command);
  }
  return firstOfEachName([...commands, ...mapped], 'command', problems).slice(0, COMPONENTS_MAX);
}

function agentSkillsOf(raw: unknown, path: string, problems: Problems): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) {
    problems.add(path, 'Expected `skills` to be a list of skill names.');
    return undefined;
  }
  if (raw.length > MAX_AGENT_SKILLS) {
    problems.add(path, `\`skills\` names more than the ${MAX_AGENT_SKILLS} skills Consola reads.`);
  }
  const seen = new Set<string>();
  const skills: string[] = [];
  for (const item of raw.slice(0, MAX_AGENT_SKILLS)) {
    const label = labelOf(item);
    if (label === undefined) {
      problems.add(path, `\`skills\` names ${quoted(item)}, which is not a skill name.`);
      continue;
    }
    const key = foldName(label);
    if (seen.has(key)) continue;
    seen.add(key);
    skills.push(label);
  }
  return skills.length > 0 ? skills : undefined;
}

function agentServersOf(raw: unknown, path: string, problems: Problems): AgentServer[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  const parsed = readAgentServers(raw);
  if (typeof parsed === 'string') {
    problems.add(path, parsed);
    return undefined;
  }
  return parsed.length > 0 ? parsed : undefined;
}

function agentAt(
  folder: Folder,
  { path, name }: NamedFile,
  problems: Problems,
): PluginAgent | undefined {
  const read = folder.markdown(path);
  if (read === undefined) {
    problems.add(path, 'It is not text.');
    return undefined;
  }
  if (read.problem !== undefined) problems.add(path, read.problem);
  // Its own name takes the place of its file's; the folders it is in stay.
  const given = labelOf(own(read.data, 'name'));
  const folders = name.split(':').slice(0, -1);
  const label = labelOf(given === undefined ? name : [...folders, given].join(':'));
  if (label === undefined) {
    problems.add(path, 'It has no name a subagent can have.');
    return undefined;
  }
  const description = descriptionOf(own(read.data, 'description')) ?? '';
  if (description === '') problems.add(path, 'It has no `description`.');
  const model = lineOf(own(read.data, 'model'), 100);
  const mcpServers = agentServersOf(own(read.data, 'mcpServers'), path, problems);
  const skills = agentSkillsOf(own(read.data, 'skills'), path, problems);
  return {
    name: label,
    description,
    ...(model !== undefined ? { model } : {}),
    path,
    ...(mcpServers !== undefined ? { mcpServers } : {}),
    ...(skills !== undefined ? { skills } : {}),
  };
}

export function agentsOf(
  folder: Folder,
  declarations: readonly Declaration[],
  problems: Problems,
): PluginAgent[] {
  const files = [
    ...defaultFiles(folder, 'agents', declarations, problems),
    ...declarations.flatMap((declaration) =>
      declaredFiles(folder, 'agents', declaration, problems),
    ),
  ];
  const agents: PluginAgent[] = [];
  for (const file of settled(files, (one) => one.path, 'subagents', problems)) {
    const agent = agentAt(folder, file, problems);
    if (agent !== undefined) agents.push(agent);
  }
  return firstOfEachName(agents, 'subagent', problems);
}
