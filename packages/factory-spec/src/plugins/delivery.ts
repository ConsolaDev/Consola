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
import { CARRIED_CHARACTERS_MAX, PLUGIN_MANIFEST_PATH, SERVER_FILES_NAMED_MAX } from './limits';
import { baseName, byText, insidePath, isUnder, joined } from './paths';
import { sha256Hex } from '../sha256';
import { isRecord, oneLine, own, Problems, readJsonObject } from './text';
import type { JsonRecord } from './text';
import type {
  CarriedFile,
  MarketplaceEntry,
  Plugin,
  PluginCarried,
  PluginFiles,
  PluginSkill,
} from './types';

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

/** What `fields` names for servers or hooks, its `experimental` fields' included, as written. */
function namesIn(fields: JsonRecord): unknown[] {
  const experimental = own(fields, 'experimental');
  return [fields, ...(isRecord(experimental) ? [experimental] : [])].flatMap((each) =>
    FILE_KEYS.flatMap((key) => {
      const value = own(each, key);
      // Never more than tell that there are too many: a list may be as long as its file.
      const items: unknown[] = Array.isArray(value) ? value : [value];
      return items.slice(0, SERVER_FILES_NAMED_MAX + 1);
    }),
  );
}

/**
 * The files the manifest and the marketplace's entry name for servers or hooks, each a path inside
 * the plugin, folded: whichever of the two Claude Code would read, every one is left out. Undefined
 * when they name more than Consola reads, or the manifest does not read: then no file can be told
 * from one of those.
 */
function namedServerFiles(
  folder: Folder,
  entry: MarketplaceEntry | undefined,
): string[] | undefined {
  const text = folder.text(PLUGIN_MANIFEST_PATH);
  const read = text === undefined ? undefined : readJsonObject(text);
  // A manifest that does not read may name any: its plugin is refused, and nothing is carried.
  if (read?.ok === false) return undefined;
  const named = [
    ...(read === undefined ? [] : namesIn(read.value)),
    ...(entry !== undefined && isRecord(entry.manifest) ? namesIn(entry.manifest) : []),
  ].filter((item) => typeof item === 'string');
  if (named.length > SERVER_FILES_NAMED_MAX) return undefined;
  return named.flatMap((item) => {
    const inside = insidePath(item.replace(/^\$\{CLAUDE_PLUGIN_ROOT\}(?=\/|$)/, '.'));
    return inside === undefined || inside === '' ? [] : [foldPath(inside)];
  });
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

/** The most files of servers and hooks a skill's entry is asked whether it names. */
const WITHHELD_ASKED_MAX = 50;

/** A file a run carries, as written, and the skill it belongs to, when it is in one's folder. */
type Chosen = { path: string; content: string; skill: PluginSkill | undefined };

/** Which of a plugin's files a run carries, as they are written: the one place that decides. */
type Choice = {
  files: Chosen[];
  characters: number;
  binaries: ReadonlyMap<PluginSkill, number>;
  /** The files of servers or hooks left out, which a skill may name. */
  withheld: string[];
  /** Why none is carried, when the plugin has skills for agents, in words. */
  refused: string | null;
};

function chosenFiles(plugin: Plugin, folder: Folder, entry: MarketplaceEntry | undefined): Choice {
  const none = (refused: string | null): Choice => ({
    files: [],
    characters: 0,
    binaries: new Map(),
    withheld: [],
    refused,
  });
  if (!plugin.skills.some((skill) => !skill.personOnly)) return none(null);
  const named = namedServerFiles(folder, entry);
  if (named === undefined) {
    return none(
      `It names more than ${SERVER_FILES_NAMED_MAX} files of servers or hooks, so agents are given none of its files.`,
    );
  }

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

  const files: Chosen[] = [];
  const binaries = new Map<PluginSkill, number>();
  const withheld: string[] = [];
  let characters = 0;
  for (const path of folder.paths) {
    if (isServerOrHookFile(path)) {
      withheld.push(path);
      continue;
    }
    if (isOtherPart(path)) continue;
    const skill = skillOf(path, plugin.skills);
    if (skill?.personOnly === true) continue;
    const content = folder.text(path);
    if (content === undefined) {
      if (skill !== undefined) binaries.set(skill, (binaries.get(skill) ?? 0) + 1);
      continue;
    }
    characters += content.length;
    if (characters > CARRIED_CHARACTERS_MAX) {
      return none(
        `Its files for agents hold more than the ${CARRIED_CHARACTERS_MAX / 1024 / 1024} MB one run carries, so agents are given none of them.`,
      );
    }
    files.push({ path, content, skill });
  }
  const paths = new Set(files.map((file) => file.path));
  const listed = plugin.skills.some(
    (skill) => !skill.personOnly && paths.has(joined(skill.path, SKILL_FILE)),
  );
  if (!listed) return none('The files of its skills are not ones agents are given.');
  return { files, characters, binaries, withheld, refused: null };
}

/**
 * Exactly the files a run carries of a plugin, each with its text's digest: what a preview shows, an
 * admin approves, and a run is held to. It is decided by the same code that carries them
 * (`pluginSkillFiles`), before any placeholder is filled in, so it is the same whatever folder or
 * name they are carried under.
 */
export function pluginCarried(
  plugin: Plugin,
  files: PluginFiles,
  entry?: MarketplaceEntry,
): PluginCarried {
  const chosen = chosenFiles(plugin, folderOfFiles(files, new Problems()), entry);
  const carried = chosen.files
    .map(
      ({ path, content }): CarriedFile => ({
        path,
        sha256: sha256Hex(content),
        characters: content.length,
      }),
    )
    .sort((a, b) => byText(a.path, b.path));
  return {
    files: carried,
    characters: chosen.characters,
    digest: carriedDigest(carried),
    refused: chosen.refused,
  };
}

/** The digest of exactly these carried files: no path holds a line break. */
export const carriedDigest = (files: ReadonlyArray<{ path: string; sha256: string }>): string =>
  sha256Hex(files.map(({ path, sha256 }) => `${sha256} ${path}\n`).join(''));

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
 * names (`withheld`, of the first few). `${CLAUDE_PLUGIN_ROOT}` becomes the plugin's folder in the
 * sandbox, and `${CLAUDE_SKILL_DIR}` the folder of the skill a file belongs to, braced, or bare where
 * no letter, digit or `_` follows (`$CLAUDE_PLUGIN_ROOT/`); any other placeholder is left as written.
 * A file that is not text is never carried: each entry says how many of its skill's folder there
 * were. A plugin with no skill an agent may use carries nothing, nor does one that names more files
 * of servers or hooks than Consola reads, or whose files hold more than one run carries.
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
  const chosen = chosenFiles(plugin, folder, entry);
  const none: TeamSkillsFromPlugin = { plugin: name, skills: [], files: [] };
  if (chosen.files.length === 0) return none;

  let end = root.length;
  while (end > 0 && root[end - 1] === '/') end -= 1;
  const pluginRoot = `${root.slice(0, end)}/${PLUGINS_FOLDER}/${name}`;
  const inFactory = (path: string) => `${PLUGINS_FOLDER}/${name}/${path}`;

  const carried = chosen.files.map(({ path, content, skill }): TeamFile => {
    const skillDir = skill === undefined ? undefined : joined(pluginRoot, skill.path);
    return { path: inFactory(path), content: filledIn(content, pluginRoot, skillDir) };
  });
  const paths = new Set(carried.map((file) => file.path));
  const asked = chosen.withheld.slice(0, WITHHELD_ASKED_MAX);
  const skills: PluginSkillEntry[] = plugin.skills.flatMap((skill) => {
    const skillFile = joined(skill.path, SKILL_FILE);
    const path = inFactory(skillFile);
    if (skill.personOnly || !paths.has(path)) return [];
    const text = folder.text(skillFile) ?? '';
    return [
      {
        name: `${name}:${skill.name}`,
        description: oneLine(skill.description, PLUGIN_SKILL_DESCRIPTION_MAX),
        path,
        binaries: chosen.binaries.get(skill) ?? 0,
        withheld: asked.filter((file) => names(text, file, skill)).length,
      },
    ];
  });
  return { plugin: name, skills, files: carried };
}
