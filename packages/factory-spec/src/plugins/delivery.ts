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
import { baseName, byText, folderOf, insidePath, isUnder, joined } from './paths';
import { sha256Hex } from '../sha256';
import { isRecord, oneLine, own, Problems, readJsonObject } from './text';
import type { JsonRecord } from './text';
import type {
  CarriedAgent,
  CarriedFile,
  CarriedSkill,
  MarketplaceEntry,
  Plugin,
  PluginAgent,
  PluginCarried,
  PluginFiles,
  PluginForRun,
  PluginSkill,
} from './types';

/** The folder of the factory's that holds the installed plugins' files, each in one of its name. */
export const PLUGINS_FOLDER = 'plugins';

/** The longest description a skill's catalogue entry keeps, in characters. */
export const PLUGIN_SKILL_DESCRIPTION_MAX = 300;
/** The longest description a carried plugin subagent keeps, matching runner-protocol. */
const PLUGIN_AGENT_DESCRIPTION_MAX = 1000;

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

/**
 * What `fields` names for servers or hooks, its `experimental` fields' included: paths in the plugin,
 * folded. Undefined when that cannot be known: a list longer than Consola reads, whatever is in it,
 * a value of a kind none of these keys takes, or a path Consola cannot read as one. Servers and hooks
 * written in place (an object) name no file, nor does an address.
 */
function namedIn(fields: JsonRecord): string[] | undefined {
  const experimental = own(fields, 'experimental');
  const held: JsonRecord[] = [fields];
  if (isRecord(experimental)) held.push(experimental);
  else if (experimental !== undefined && experimental !== null) return undefined;
  const named: string[] = [];
  for (const each of held) {
    for (const key of FILE_KEYS) {
      const value = own(each, key);
      if (value === undefined || value === null) continue;
      const items: unknown[] = Array.isArray(value) ? value : [value];
      if (items.length > SERVER_FILES_NAMED_MAX) return undefined;
      for (const item of items) {
        if (isRecord(item)) continue;
        if (typeof item !== 'string') return undefined;
        if (/^https?:\/\//i.test(item)) continue;
        const inside = insidePath(item.replace(/^\$\{CLAUDE_PLUGIN_ROOT\}(?=\/|$)/, '.'));
        // Its root, or a path out of it that may lead back in: any file could be the one it means.
        if (inside === undefined || inside === '') return undefined;
        named.push(foldPath(inside));
      }
    }
  }
  return named;
}

/**
 * The files the manifest and the marketplace's entry name for servers or hooks: whichever of the two
 * Claude Code would read, every one is left out. Undefined when they cannot be known: then no file
 * can be told from one of those, and none is carried.
 */
function namedServerFiles(
  folder: Folder,
  entry: MarketplaceEntry | undefined,
): string[] | undefined {
  const fields: JsonRecord[] = [];
  const text = folder.text(PLUGIN_MANIFEST_PATH);
  if (text !== undefined) {
    const read = readJsonObject(text);
    if (!read.ok) return undefined;
    fields.push(read.value);
  } else if (folder.has(PLUGIN_MANIFEST_PATH)) return undefined;
  if (entry !== undefined) {
    if (!isRecord(entry.manifest)) return undefined;
    fields.push(entry.manifest);
  }
  const named: string[] = [];
  for (const each of fields) {
    const its = namedIn(each);
    if (its === undefined) return undefined;
    named.push(...its);
  }
  return named.length > SERVER_FILES_NAMED_MAX ? undefined : named;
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

/**
 * `text` with each placeholder replaced by what it names, braced (`${CLAUDE_PLUGIN_ROOT}`), or bare
 * where no letter, digit or `_` follows it (`$CLAUDE_PLUGIN_ROOT/`). Undefined when it would be longer
 * than `room`: a short placeholder can name a long path, so the length is counted as it is filled in,
 * and what is too long is never built. Nothing in the text or the values is read as a pattern.
 */
function filledIn(
  text: string,
  pluginRoot: string,
  skillDir: string | undefined,
  room: number,
): string | undefined {
  const values: Array<{ token: string; value: string; isBare: boolean }> = [
    { token: PLUGIN_ROOT, value: pluginRoot, isBare: false },
    { token: BARE_PLUGIN_ROOT, value: pluginRoot, isBare: true },
  ];
  if (skillDir !== undefined) {
    values.push({ token: SKILL_DIR, value: skillDir, isBare: false });
    values.push({ token: BARE_SKILL_DIR, value: skillDir, isBare: true });
  }
  const pieces: string[] = [];
  let built = 0;
  let from = 0;
  let at = text.indexOf('$');
  while (at !== -1) {
    const found = values.find(
      ({ token, isBare }) =>
        text.startsWith(token, at) &&
        !(
          isBare &&
          at + token.length < text.length &&
          isNameCharacter(text.charCodeAt(at + token.length))
        ),
    );
    if (found === undefined) {
      at = text.indexOf('$', at + 1);
      continue;
    }
    built += at - from + found.value.length;
    if (built > room) return undefined;
    pieces.push(text.slice(from, at), found.value);
    from = at + found.token.length;
    at = text.indexOf('$', from);
  }
  if (built + text.length - from > room) return undefined;
  if (pieces.length === 0) return text;
  pieces.push(text.slice(from));
  return pieces.join('');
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

/** A declared plugin subagent a run carries, with its Markdown body as written. */
type ChosenAgent = { agent: PluginAgent; body: string };

/** Which of a plugin's files and subagents a run carries, as they are written: the one place that decides. */
type Choice = {
  files: Chosen[];
  agents: ChosenAgent[];
  characters: number;
  binaries: ReadonlyMap<PluginSkill, number>;
  /** The files of servers or hooks left out, which a skill may name. */
  withheld: string[];
  /** Why none is carried, when the plugin has skills or subagents for agents, in words. */
  refused: string | null;
};

function chosenFiles(plugin: Plugin, folder: Folder, entry: MarketplaceEntry | undefined): Choice {
  const none = (refused: string | null): Choice => ({
    files: [],
    agents: [],
    characters: 0,
    binaries: new Map(),
    withheld: [],
    refused,
  });
  const hasSkills = plugin.skills.some((skill) => !skill.personOnly);
  const hasAgents = plugin.agents.length > 0;
  if (!hasSkills && !hasAgents) return none(null);
  const named = namedServerFiles(folder, entry);
  if (named === undefined) {
    return none(
      'Consola cannot tell which of its files are for servers or hooks, so agents are given none of them.',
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
      return none(TOO_MUCH);
    }
    files.push({ path, content, skill });
  }

  const agents: ChosenAgent[] = [];
  for (const agent of plugin.agents) {
    if (isServerOrHookFile(agent.path)) continue;
    const read = folder.markdown(agent.path);
    if (read === undefined) continue;
    const body = read.body.trim();
    if (body === '') continue;
    characters += body.length;
    if (characters > CARRIED_CHARACTERS_MAX) {
      return none(TOO_MUCH);
    }
    agents.push({ agent, body });
  }

  const paths = new Set(files.map((file) => file.path));
  const listed = plugin.skills.some(
    (skill) => !skill.personOnly && paths.has(joined(skill.path, SKILL_FILE)),
  );
  if (!listed && agents.length === 0) {
    return none(hasSkills ? 'The files of its skills are not ones agents are given.' : null);
  }
  return { files, agents, characters, binaries, withheld, refused: null };
}

/** Why a plugin of too much is carried whole or not at all, in words. */
const TOO_MUCH = `Its files for agents hold more than the ${CARRIED_CHARACTERS_MAX / 1024 / 1024} MB one run carries, so agents are given none of them.`;

/** What a run carries of a plugin, and why it carries nothing, when it has skills or subagents for agents. */
function carriedOf(
  plugin: Plugin,
  files: PluginFiles,
  root: string,
  name: string,
  entry: MarketplaceEntry | undefined,
): TeamSkillsFromPlugin & { agents: CarriedAgent[]; refused: string | null } {
  const folder = folderOfFiles(files, new Problems());
  const chosen = chosenFiles(plugin, folder, entry);
  const none = (refused: string | null) => ({
    plugin: name,
    skills: [],
    files: [],
    agents: [],
    refused,
  });
  if (chosen.files.length === 0 && chosen.agents.length === 0) return none(chosen.refused);

  let end = root.length;
  while (end > 0 && root[end - 1] === '/') end -= 1;
  const pluginRoot = `${root.slice(0, end)}/${PLUGINS_FOLDER}/${name}`;
  const inFactory = (path: string) => `${PLUGINS_FOLDER}/${name}/${path}`;

  const carried: TeamFile[] = [];
  let room = CARRIED_CHARACTERS_MAX;
  for (const { path, content, skill } of chosen.files) {
    const skillDir = skill === undefined ? undefined : joined(pluginRoot, skill.path);
    const filled = filledIn(content, pluginRoot, skillDir, room);
    if (filled === undefined) return none(TOO_MUCH);
    room -= filled.length;
    carried.push({ path: inFactory(path), content: filled });
  }

  const carriedAgents: CarriedAgent[] = [];
  for (const { agent, body } of chosen.agents) {
    const filled = filledIn(body, pluginRoot, undefined, room);
    if (filled === undefined) return none(TOO_MUCH);
    room -= filled.length;
    carriedAgents.push({
      name: agent.name,
      description: oneLine(agent.description, PLUGIN_AGENT_DESCRIPTION_MAX),
      ...(agent.model !== undefined ? { model: agent.model } : {}),
      path: agent.path,
      instructions: filled,
      ...(agent.mcpServers !== undefined ? { mcpServers: agent.mcpServers } : {}),
      ...(agent.skills !== undefined ? { skills: agent.skills } : {}),
    });
  }
  carriedAgents.sort((a, b) => byText(a.path, b.path) || byText(a.name, b.name));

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
  return { plugin: name, skills, files: carried, agents: carriedAgents, refused: null };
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
  const {
    refused: _words,
    agents: _agents,
    ...carried
  } = carriedOf(plugin, files, root, name, entry);
  return carried.skills.length === 0 ? { plugin: carried.plugin, skills: [], files: [] } : carried;
}

/**
 * The digest of a marketplace entry's own fields, which say what its plugin is beside its files: one
 * that changes may change what a run gets with no file of the plugin changing.
 */
export const entryDigest = (entry: MarketplaceEntry): string =>
  sha256Hex(JSON.stringify(entry.manifest));

/** The version of what a digest is of. One that changes means nothing approved before matches. */
export const PLUGIN_FOR_RUN_VERSION = 2;

/**
 * What a run gets of a plugin: the one object its plan reads of it, which a preview shows, whose
 * digest an admin approves (`forRunDigest`), which an update is compared by, and which a run's start
 * makes again and holds to what was approved. Nothing else of a plugin reaches an agent.
 */
export function pluginForRun(
  plugin: Plugin,
  files: PluginFiles,
  place: {
    /** The factory's folder in the sandbox. */
    root: string;
    /** The name it is installed under, its marketplace entry's. */
    name: string;
    /** The GitHub repository its files came from, which the catalogue names. */
    repository: string;
    /** The repository of the marketplace that lists it, which the catalogue names first. */
    marketplace: string;
  },
  entry?: MarketplaceEntry,
): PluginForRun {
  const { root, name, repository, marketplace } = place;
  const { refused, ...given } = carriedOf(plugin, files, root, name, entry);
  return { ...given, repository, marketplace, refused };
}

/**
 * The digest of everything a run gets of a plugin: the name it is installed under, where it is from,
 * every skill offered with its name, description and path and what the catalogue says of its files,
 * every file with its path and text, placeholders filled in, and every carried subagent with its
 * name, description, model, path, instructions, servers and skills, in whatever order they come. As
 * canonical JSON under a version, so no two different objects have one.
 */
export function forRunDigest(given: PluginForRun): string {
  const skills = [...given.skills]
    .sort((a, b) => byText(a.path, b.path) || byText(a.name, b.name))
    .map(({ name, description, path, binaries, withheld }) => [
      name,
      description,
      path,
      binaries,
      withheld,
    ]);
  const files = [...given.files]
    .sort((a, b) => byText(a.path, b.path))
    .map(({ path, content }) => [path, sha256Hex(content)]);
  const agents = [...(given.agents ?? [])]
    .sort((a, b) => byText(a.path, b.path) || byText(a.name, b.name))
    .map(({ name, description, model, path, instructions, mcpServers, skills: agentSkills }) => [
      name,
      description,
      model ?? null,
      path,
      sha256Hex(instructions),
      mcpServers ? mcpServers.map((server) => [server.name, server.tools ?? null]) : null,
      agentSkills ? [...agentSkills] : null,
    ]);
  return sha256Hex(
    JSON.stringify([
      'consola-plugin-for-run',
      PLUGIN_FOR_RUN_VERSION,
      given.plugin,
      given.repository,
      given.marketplace,
      skills,
      files,
      agents,
    ]),
  );
}

/**
 * What a run gets of a plugin, as a person is shown it before they approve it: the same texts, each
 * file under the skill whose folder holds it most closely, the rest shared by them all, and each
 * carried subagent. Nothing else is read for it, so what is shown is exactly what is carried.
 */
export function forRunShown(given: PluginForRun): PluginCarried {
  const start = `${PLUGINS_FOLDER}/${given.plugin}/`;
  const skills = given.skills.map(({ path, ...skill }): CarriedSkill => {
    return { ...skill, path: path.slice(start.length), files: [] };
  });
  const shared: CarriedFile[] = [];
  const files = [...given.files].sort((a, b) => byText(a.path, b.path));
  for (const { path, content } of files) {
    const inPlugin = path.slice(start.length);
    let holder: CarriedSkill | undefined;
    for (const skill of skills) {
      if (!isUnder(inPlugin, folderOf(skill.path))) continue;
      if (holder === undefined || skill.path.length > holder.path.length) holder = skill;
    }
    (holder?.files ?? shared).push({
      path: inPlugin,
      sha256: sha256Hex(content),
      characters: content.length,
      text: content,
    });
  }
  const agents = [...(given.agents ?? [])].sort(
    (a, b) => byText(a.path, b.path) || byText(a.name, b.name),
  );
  const fileCharacters = given.files.reduce((total, file) => total + file.content.length, 0);
  const agentCharacters = agents.reduce((total, agent) => total + agent.instructions.length, 0);
  return {
    digest: forRunDigest(given),
    skills,
    shared,
    agents,
    characters: fileCharacters + agentCharacters,
    refused: given.refused,
  };
}
