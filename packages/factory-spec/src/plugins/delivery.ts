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
import { baseName, insidePath, isUnder, joined } from './paths';
import { isRecord, oneLine, own, Problems, readJsonObject } from './text';
import type { JsonRecord } from './text';
import type { MarketplaceEntry, Plugin, PluginFiles, PluginSkill } from './types';

/** The folder of the factory's that holds the installed plugins' files, each in one of its name. */
export const PLUGINS_FOLDER = 'plugins';

/** The longest description a skill's catalogue entry keeps, in characters. */
export const PLUGIN_SKILL_DESCRIPTION_MAX = 300;

const SKILL_FILE = 'SKILL.md';

/** A plugin's other parts, which no skill is: its manifests, hooks, commands and subagents. */
const OTHER_PARTS = ['.claude-plugin', 'hooks', 'commands', 'agents'];
/** The names of the files of servers or hooks, in any folder, where case is ignored. */
const SERVER_FILES: ReadonlySet<string> = new Set([
  '.mcp.json',
  'mcp.json',
  '.lsp.json',
  'hooks.json',
]);
/** The endings of a bundle of an MCP server. */
const BUNDLES = ['.mcpb', '.dxt'];
/** The keys of a manifest, or of a marketplace's entry, that may name files of servers or hooks. */
const FILE_KEYS = ['mcpServers', 'lspServers', 'hooks'];

/** Where a plugin's own files are, as Claude Code fills it in. */
const PLUGIN_ROOT = '${CLAUDE_PLUGIN_ROOT}';
/** Where the skill a file belongs to is, as Claude Code fills it in. */
const SKILL_DIR = '${CLAUDE_SKILL_DIR}';
/** The same two, as a shell writes them with no braces. */
const BARE_PLUGIN_ROOT = '$CLAUDE_PLUGIN_ROOT';
const BARE_SKILL_DIR = '$CLAUDE_SKILL_DIR';

/** The paths `fields` names for servers or hooks, its `experimental` fields' included, folded. */
function namedIn(fields: JsonRecord): string[] {
  const experimental = own(fields, 'experimental');
  return [fields, ...(isRecord(experimental) ? [experimental] : [])].flatMap((each) =>
    FILE_KEYS.flatMap((key) => {
      const value = own(each, key);
      return (Array.isArray(value) ? value : [value]).flatMap((item) => {
        if (typeof item !== 'string') return [];
        const inside = insidePath(item.replace(/^\$\{CLAUDE_PLUGIN_ROOT\}(?=\/|$)/, '.'));
        return inside === undefined || inside === '' ? [] : [foldPath(inside)];
      });
    }),
  );
}

/**
 * The files the manifest and the marketplace's entry name for servers or hooks, each a path inside
 * the plugin: whichever of the two Claude Code would read, every one is left out.
 */
function namedServerFiles(folder: Folder, entry: MarketplaceEntry | undefined): string[] {
  const text = folder.text(PLUGIN_MANIFEST_PATH);
  const read = text === undefined ? undefined : readJsonObject(text);
  return [
    ...(read?.ok === true ? namedIn(read.value) : []),
    ...(entry !== undefined && isRecord(entry.manifest) ? namedIn(entry.manifest) : []),
  ];
}

/** A JSON file that holds servers or hooks, whatever names it or does not. */
function holdsServersOrHooks(text: string): boolean {
  const read = readJsonObject(text);
  return read.ok && FILE_KEYS.some((key) => own(read.value, key) !== undefined);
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

/** A letter, a digit or `_`: what may go on a variable's name in a shell. */
const isNameCharacter = (code: number): boolean =>
  (code >= 0x30 && code <= 0x39) ||
  (code >= 0x41 && code <= 0x5a) ||
  (code >= 0x61 && code <= 0x7a) ||
  code === 0x5f;

/** `text` with `token` replaced by `value` wherever no character that goes on a name follows it. */
function bareFilledIn(text: string, token: string, value: string): string {
  const [first = '', ...rest] = text.split(token);
  let filled = first;
  for (const after of rest) {
    const continues = after.length > 0 && isNameCharacter(after.charCodeAt(0));
    filled += (continues ? token : value) + after;
  }
  return filled;
}

/**
 * `text` with each placeholder replaced by what it names, braced (`${CLAUDE_PLUGIN_ROOT}`), or bare
 * where no letter, digit or `_` follows it (`$CLAUDE_PLUGIN_ROOT/`): split and joined, so nothing in
 * the text or the value is read as a pattern.
 */
function filledIn(text: string, pluginRoot: string, skillDir: string | undefined): string {
  const braced = text.split(PLUGIN_ROOT).join(pluginRoot);
  const withRoot = bareFilledIn(braced, BARE_PLUGIN_ROOT, pluginRoot);
  if (skillDir === undefined) return withRoot;
  return bareFilledIn(withRoot.split(SKILL_DIR).join(skillDir), BARE_SKILL_DIR, skillDir);
}

/**
 * Whether a skill's `SKILL.md` names a file: by its path in the plugin, its path from the skill's
 * folder, or its own name, anywhere in the text. It may say so of a file it does not mean, never
 * the other way.
 */
function names(text: string, path: string, skill: PluginSkill): boolean {
  const inSkill = skill.path === '' || isUnder(path, skill.path);
  const fromSkill = skill.path === '' ? path : path.slice(skill.path.length + 1);
  return (
    text.includes(path) || (inSkill && text.includes(fromSkill)) || text.includes(baseName(path))
  );
}

/**
 * What a run carries of one installed plugin, its files under `plugins/<name>/` (factory-relative)
 * and `root` the factory's folder in the sandbox. `name` is the name it is installed under, its
 * marketplace entry's, which routes and installs use: never its manifest's own (`plugin.name`),
 * which may differ. Every skill an agent may use (not `personOnly`), named `<name>:<skill>`, with
 * its description on one line and its `SKILL.md`'s path; and the
 * plugin's text files its skills may read, which are all of them but its other parts (its manifests,
 * `hooks/`, `commands/`, `agents/`, and the files of a skill only a person may run) and every file
 * of servers or hooks, whoever names it: a `.mcp.json`, `mcp.json`, `.lsp.json` or `hooks.json` in
 * any folder, a server's bundle (`.mcpb`, `.dxt`), what the manifest's or the marketplace `entry`'s
 * `mcpServers`, `lspServers` or `hooks` name (with or without a manifest), and a JSON file that
 * holds one of those keys whatever names it. An entry says how many such files its `SKILL.md`
 * names (`withheld`). `${CLAUDE_PLUGIN_ROOT}` becomes the plugin's folder in the sandbox, and
 * `${CLAUDE_SKILL_DIR}` the folder of the skill a file belongs to, braced, or bare where no letter,
 * digit or `_` follows (`$CLAUDE_PLUGIN_ROOT/`); any other placeholder is left as written. A file
 * that is not text is never carried: each entry says how many of its skill's folder there were. A
 * plugin with no skill an agent may use carries nothing.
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
  entry?: MarketplaceEntry,
): TeamSkillsFromPlugin {
  const folder = folderOfFiles(files, new Problems());
  const given = plugin.skills.filter((skill) => !skill.personOnly);
  const none: TeamSkillsFromPlugin = { plugin: name, skills: [], files: [] };
  if (given.length === 0) return none;

  let end = root.length;
  while (end > 0 && root[end - 1] === '/') end -= 1;
  const pluginRoot = `${root.slice(0, end)}/${PLUGINS_FOLDER}/${name}`;
  const inFactory = (path: string) => `${PLUGINS_FOLDER}/${name}/${path}`;

  const named = namedServerFiles(folder, entry);
  const parts = new Set([...plugin.commands, ...plugin.agents].map((part) => foldPath(part.path)));
  const isOtherPart = (path: string): boolean => {
    const folded = foldPath(path);
    return OTHER_PARTS.some((part) => isUnder(folded, part)) || parts.has(folded);
  };
  const isServerOrHookFile = (path: string): boolean => {
    const folded = foldPath(path);
    const fileName = baseName(folded);
    if (SERVER_FILES.has(fileName) || BUNDLES.some((ending) => fileName.endsWith(ending))) {
      return true;
    }
    if (named.some((file) => folded === file || isUnder(folded, file))) return true;
    const text = folder.text(path);
    return fileName.endsWith('.json') && text !== undefined && holdsServersOrHooks(text);
  };

  const carried: TeamFile[] = [];
  const binaries = new Map<PluginSkill, number>();
  /** The files of servers or hooks left out, which a skill may name. */
  const withheld: string[] = [];
  for (const path of folder.paths) {
    if (isServerOrHookFile(path)) {
      withheld.push(path);
      continue;
    }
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
    const skillFile = joined(skill.path, SKILL_FILE);
    const path = inFactory(skillFile);
    if (!paths.has(path)) return [];
    const text = folder.text(skillFile) ?? '';
    return [
      {
        name: `${name}:${skill.name}`,
        description: oneLine(skill.description, PLUGIN_SKILL_DESCRIPTION_MAX),
        path,
        binaries: binaries.get(skill) ?? 0,
        withheld: withheld.filter((file) => names(text, file, skill)).length,
      },
    ];
  });
  return skills.length === 0 ? none : { plugin: name, skills, files: carried };
}
