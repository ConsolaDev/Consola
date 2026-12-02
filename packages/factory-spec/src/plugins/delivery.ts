/*
 * An installed plugin's skills, as an agent run carries them into its sandbox: the plugin's text
 * files under `plugins/<plugin>/` of the factory's folder, with the placeholders for where they are
 * filled in, and one catalogue entry for each skill an agent may use. Pure, and never throws. Which
 * plugins one run carries, and what of theirs fits, is the run's plan to decide (`planAgentRun`).
 */
import type { PluginSkillEntry, TeamFile, TeamSkillsFromPlugin } from '../team/types';
import { foldPath } from '../skills';
import { folderOfFiles } from './folder';
import type { Folder } from './folder';
import { PLUGIN_MANIFEST_PATH } from './limits';
import { insidePath, isUnder, joined } from './paths';
import { oneLine, own, Problems, readJsonObject } from './text';
import type { Plugin, PluginFiles, PluginSkill } from './types';

/** The folder of the factory's that holds the installed plugins' files, each in one of its name. */
export const PLUGINS_FOLDER = 'plugins';

/** The longest description a skill's catalogue entry keeps, in characters. */
export const PLUGIN_SKILL_DESCRIPTION_MAX = 300;

const SKILL_FILE = 'SKILL.md';

/** A plugin's other parts, which no skill is: its manifests, hooks, commands and subagents. */
const OTHER_PARTS = ['.claude-plugin', 'hooks', 'commands', 'agents'];
/** Its files of servers: MCP's, and the language servers'. */
const SERVER_FILES: ReadonlySet<string> = new Set(['.mcp.json', '.lsp.json']);
/** The manifest's keys that may name a file of servers or of hooks. */
const FILE_KEYS = ['mcpServers', 'lspServers', 'hooks'];

/** Where a plugin's own files are, as Claude Code fills it in. */
const PLUGIN_ROOT = '${CLAUDE_PLUGIN_ROOT}';
/** Where the skill a file belongs to is, as Claude Code fills it in. */
const SKILL_DIR = '${CLAUDE_SKILL_DIR}';

/** The files the manifest names for its servers or hooks, each a path inside the plugin. */
function namedServerFiles(folder: Folder): string[] {
  const text = folder.text(PLUGIN_MANIFEST_PATH);
  if (text === undefined) return [];
  const read = readJsonObject(text);
  if (!read.ok) return [];
  return FILE_KEYS.flatMap((key) => {
    const value = own(read.value, key);
    return (Array.isArray(value) ? value : [value]).flatMap((item) => {
      if (typeof item !== 'string') return [];
      const inside = insidePath(item.replace(/^\$\{CLAUDE_PLUGIN_ROOT\}(?=\/|$)/, '.'));
      return inside === undefined || inside === '' ? [] : [foldPath(inside)];
    });
  });
}

/** The skill a file belongs to: the one whose folder holds it most closely, if any does. */
function skillOf(path: string, skills: readonly PluginSkill[]): PluginSkill | undefined {
  let found: PluginSkill | undefined;
  for (const skill of skills) {
    if (!isUnder(path, skill.path)) continue;
    if (found === undefined || skill.path.length > found.path.length) found = skill;
  }
  return found;
}

/**
 * `text` with each placeholder replaced by what it names: split and joined, so nothing in the value
 * is read as a pattern.
 */
function filledIn(text: string, pluginRoot: string, skillDir: string | undefined): string {
  const withRoot = text.split(PLUGIN_ROOT).join(pluginRoot);
  return skillDir === undefined ? withRoot : withRoot.split(SKILL_DIR).join(skillDir);
}

/**
 * What a run carries of one installed plugin, its files under `plugins/<name>/` (factory-relative)
 * and `root` the factory's folder in the sandbox. `name` is the name it is installed under, its
 * marketplace entry's, which routes and installs use: never its manifest's own (`plugin.name`),
 * which may differ. Every skill an agent may use (not `personOnly`), named `<name>:<skill>`, with
 * its description on one line and its `SKILL.md`'s path; and the
 * plugin's text files its skills may read, which are all of them but its other parts (its manifests,
 * `hooks/`, `commands/`, `agents/`, its MCP and language servers' files, and the files of a skill
 * only a person may run). `${CLAUDE_PLUGIN_ROOT}` becomes the plugin's folder in the sandbox, and
 * `${CLAUDE_SKILL_DIR}` the folder of the skill a file belongs to; any other placeholder is left as
 * written. A file that is not text is never carried: each entry says how many of its skill's
 * folder there were. A plugin with no skill an agent may use carries nothing.
 *
 * The paths are the plugin folder's own, as the reader keeps them: each inside the plugin, and once
 * where case and accents are ignored. Whether they fit one run, and beside the factory's own files,
 * is the run's plan to check.
 */
export function pluginSkillFiles(
  plugin: Plugin,
  files: PluginFiles,
  root: string,
  name: string,
): TeamSkillsFromPlugin {
  const folder = folderOfFiles(files, new Problems());
  const given = plugin.skills.filter((skill) => !skill.personOnly);
  const none: TeamSkillsFromPlugin = { plugin: name, skills: [], files: [] };
  if (given.length === 0) return none;

  let end = root.length;
  while (end > 0 && root[end - 1] === '/') end -= 1;
  const pluginRoot = `${root.slice(0, end)}/${PLUGINS_FOLDER}/${name}`;
  const inFactory = (path: string) => `${PLUGINS_FOLDER}/${name}/${path}`;

  const named = new Set(namedServerFiles(folder));
  const parts = new Set([...plugin.commands, ...plugin.agents].map((part) => foldPath(part.path)));
  const isOtherPart = (path: string): boolean => {
    const folded = foldPath(path);
    return (
      OTHER_PARTS.some((part) => isUnder(folded, part)) ||
      SERVER_FILES.has(folded) ||
      parts.has(folded) ||
      [...named].some((file) => folded === file || isUnder(folded, file))
    );
  };

  const carried: TeamFile[] = [];
  const binaries = new Map<PluginSkill, number>();
  for (const path of folder.paths) {
    if (isOtherPart(path)) continue;
    const skill = skillOf(path, plugin.skills);
    if (skill?.personOnly === true) continue;
    const text = folder.text(path);
    if (text === undefined) {
      if (skill !== undefined) binaries.set(skill, (binaries.get(skill) ?? 0) + 1);
      continue;
    }
    const skillDir = skill === undefined ? undefined : joined(pluginRoot, skill.path);
    carried.push({ path: inFactory(path), content: filledIn(text, pluginRoot, skillDir) });
  }

  const paths = new Set(carried.map((file) => file.path));
  const skills: PluginSkillEntry[] = given.flatMap((skill) => {
    const path = inFactory(joined(skill.path, SKILL_FILE));
    if (!paths.has(path)) return [];
    return [
      {
        name: `${name}:${skill.name}`,
        description: oneLine(skill.description, PLUGIN_SKILL_DESCRIPTION_MAX),
        path,
        binaries: binaries.get(skill) ?? 0,
      },
    ];
  });
  return skills.length === 0 ? none : { plugin: name, skills, files: carried };
}
