/*
 * A plugin: its folder, its `.claude-plugin/plugin.json` and the marketplace's entry for it. Pure,
 * and never throws: each problem is words, and what cannot be read leaves the rest alone.
 */
import { agentsOf, commandsOf, skillsOf } from './components';
import type { Declaration } from './components';
import { folderOfFiles, tooLarge } from './folder';
import type { Folder } from './folder';
import { hooksOf } from './hooks';
import { ENTRY_MAX, MARKETPLACE_PATH, PLUGIN_MANIFEST_PATH, PLUGIN_SUMMARY_MAX } from './limits';
import { mcpServersOf } from './mcp';
import { authorOf, dependenciesOf, homepageOf, keywordsOf } from './meta';
import {
  BAD_NAME,
  descriptionOf,
  isRecord,
  isSet,
  lineOf,
  nameOf,
  own,
  plainValue,
  Problems,
  quoted,
  readJsonObject,
} from './text';
import type { JsonRecord } from './text';
import type { MarketplaceEntry, Plugin, PluginFiles, PluginRead } from './types';

/** The fields with which an entry adds parts to a plugin that has its own manifest. */
const ENTRY_PARTS = ['commands', 'agents', 'skills', 'hooks', 'outputStyles', 'themes'];

/** The parts Consola does not use: the fields that declare one, and the files that are one. */
const UNUSED_PARTS: ReadonlyArray<{ name: string; keys: string[]; places: string[] }> = [
  { name: 'lspServers', keys: ['lspServers'], places: ['.lsp.json'] },
  { name: 'outputStyles', keys: ['outputStyles'], places: ['output-styles/'] },
  { name: 'themes', keys: ['themes'], places: ['themes/'] },
  { name: 'monitors', keys: ['monitors'], places: ['monitors/'] },
  { name: 'workflows', keys: ['workflows'], places: ['workflows/'] },
  { name: 'channels', keys: ['channels'], places: [] },
  { name: 'userConfig', keys: ['userConfig'], places: [] },
  { name: 'bin', keys: [], places: ['bin/'] },
];

function unusedOf(folder: Folder, fieldSets: readonly JsonRecord[], modules: boolean): string[] {
  const declared = fieldSets.flatMap((fields) => {
    const experimental = own(fields, 'experimental');
    return isRecord(experimental) ? [fields, experimental] : [fields];
  });
  const unused = UNUSED_PARTS.filter(
    ({ keys, places }) =>
      keys.some((key) => declared.some((fields) => isSet(fields, key))) ||
      places.some((place) =>
        place.endsWith('/') ? folder.under(place.slice(0, -1)).length > 0 : folder.has(place),
      ),
  ).map((part) => part.name);
  return modules ? [...unused, 'hook modules'] : unused;
}

/** A field's text, from the first of the manifest and the entry that has one. */
const optional = <K extends string>(key: K, ...values: Array<string | undefined>) => {
  const value = values.find((one) => one !== undefined);
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: string };
};

/** The entry's fields, unless the plugin's own manifest leaves it none to add. */
function entryParts(
  entry: JsonRecord,
  hasManifest: boolean,
  problems: Problems,
): JsonRecord | undefined {
  const parts = ENTRY_PARTS.filter((key) => isSet(entry, key));
  if (parts.length === 0) return undefined;
  // Anything but a yes is taken as the stricter answer.
  if (hasManifest && isSet(entry, 'strict') && own(entry, 'strict') !== true) {
    problems.add(
      MARKETPLACE_PATH,
      `The marketplace's entry names ${parts.map((key) => `\`${key}\``).join(', ')} and is \`strict: false\`, but the plugin has its own \`plugin.json\`: only that is read.`,
    );
    return undefined;
  }
  return entry;
}

/**
 * What a plugin's folder holds, its paths relative to the plugin's root. The manifest wins over the
 * entry; with no manifest, the entry is the manifest. What the entry names beside one is added to it.
 */
export function readPlugin(files: PluginFiles, entry?: MarketplaceEntry): PluginRead {
  const problems = new Problems();
  const refuse = (path: string, message: string): PluginRead => {
    problems.add(path, message);
    return { ok: false, problems: problems.list() };
  };

  if (entry !== undefined && JSON.stringify(entry).length > ENTRY_MAX) {
    return refuse('', `The marketplace's entry for it is over ${ENTRY_MAX / 1024} KB.`);
  }
  const large = tooLarge(files);
  if (large !== undefined) return refuse('', large);
  const folder = folderOfFiles(files, problems);

  const given = entry === undefined ? {} : plainValue(entry.manifest);
  const entryFields: JsonRecord = isRecord(given) ? given : {};
  const hasManifest = folder.has(PLUGIN_MANIFEST_PATH);
  let manifest: JsonRecord = entryFields;
  if (hasManifest) {
    const text = folder.text(PLUGIN_MANIFEST_PATH);
    const read =
      text === undefined
        ? { ok: false as const, message: 'It is not text.' }
        : readJsonObject(text);
    if (!read.ok) return refuse(PLUGIN_MANIFEST_PATH, read.message);
    manifest = read.value;
  } else if (entry === undefined) {
    return refuse(PLUGIN_MANIFEST_PATH, 'The plugin has no manifest, and no marketplace lists it.');
  }

  const manifestPath = hasManifest ? PLUGIN_MANIFEST_PATH : MARKETPLACE_PATH;
  let name = nameOf(own(manifest, 'name'));
  if (name === undefined && hasManifest) {
    const written = own(manifest, 'name');
    problems.add(
      PLUGIN_MANIFEST_PATH,
      written === undefined || written === ''
        ? 'The plugin has no `name`.'
        : `The plugin is named ${quoted(written)}, but ${BAD_NAME}.`,
    );
  }
  name ??= nameOf(entry?.name);
  if (name === undefined) return { ok: false, problems: problems.list() };

  const added = hasManifest ? entryParts(entryFields, hasManifest, problems) : undefined;
  const declarations: Declaration[] = [
    { path: manifestPath, fields: manifest },
    ...(added === undefined ? [] : [{ path: MARKETPLACE_PATH, fields: added }]),
  ];

  // An entry at its marketplace's root that names skills has those alone: several may share a root.
  const listsItsSkills =
    entry?.source.kind === 'path' &&
    entry.source.path === '' &&
    (added !== undefined || !hasManifest) &&
    isSet(entryFields, 'skills');

  const hooks = hooksOf(
    folder,
    declarations.map(({ path, fields }) => ({ path, value: own(fields, 'hooks') })),
    problems,
  );
  const say = (message: string) => problems.add(manifestPath, message);
  const plugin: Omit<Plugin, 'problems'> = {
    name,
    ...optional('displayName', lineOf(own(manifest, 'displayName')), entry?.displayName),
    description: descriptionOf(own(manifest, 'description')) ?? entry?.description ?? '',
    ...optional('version', lineOf(own(manifest, 'version')), entry?.version),
    ...optional('author', authorOf(own(manifest, 'author')), entry?.author),
    ...optional('homepage', homepageOf(manifest, say), entry?.homepage),
    ...optional('license', lineOf(own(manifest, 'license')), lineOf(own(entryFields, 'license'))),
    keywords: keywordsOf(own(manifest, 'keywords'), entry?.keywords),
    dependencies: isSet(manifest, 'dependencies')
      ? dependenciesOf(own(manifest, 'dependencies'), manifestPath, problems)
      : dependenciesOf(own(entryFields, 'dependencies'), MARKETPLACE_PATH, problems),
    skills: skillsOf(
      folder,
      declarations,
      { onlyDeclared: listsItsSkills, pluginName: name },
      problems,
    ),
    commands: commandsOf(folder, declarations, problems),
    agents: agentsOf(folder, declarations, problems),
    mcpServers: mcpServersOf(folder, own(manifest, 'mcpServers'), manifestPath, problems),
    hooks: hooks.hooks,
    unused: unusedOf(
      folder,
      declarations.map(({ fields }) => fields),
      hooks.modules,
    ),
  };
  const read = { ...plugin, problems: problems.list() };
  if (JSON.stringify(read).length > PLUGIN_SUMMARY_MAX) {
    // Alone: whatever else was found, this is why.
    const message = `It describes more parts than Consola keeps of one plugin (${PLUGIN_SUMMARY_MAX / 1024} KB).`;
    return { ok: false, problems: [{ path: '', message }] };
  }
  return { ok: true, plugin: read };
}
