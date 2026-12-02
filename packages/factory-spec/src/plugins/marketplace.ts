/*
 * A marketplace: `.claude-plugin/marketplace.json`, or a repository that is itself one plugin. Pure,
 * and never throws: each problem is words, and an entry that cannot be read leaves the rest alone.
 */
import { MARKETPLACE_PATH, MARKETPLACE_PLUGINS_MAX, PLUGIN_MANIFEST_PATH } from './limits';
import { authorOf, homepageOf, keywordsOf } from './meta';
import { insidePath, OUTSIDE } from './paths';
import { sourceOf } from './source';
import {
  BAD_NAME,
  descriptionOf,
  foldName,
  isRecord,
  lineOf,
  nameOf,
  own,
  Problems,
  quoted,
  readJsonObject,
} from './text';
import type { JsonRecord } from './text';
import type { Marketplace, MarketplaceEntry, MarketplaceRead, PluginFiles } from './types';

/** The entry's fields that describe its plugin when the plugin has no `plugin.json`. */
const MANIFEST_KEYS = [
  'name',
  'displayName',
  'description',
  'version',
  'author',
  'homepage',
  'license',
  'keywords',
  'dependencies',
  'strict',
  'skills',
  'commands',
  'agents',
  'hooks',
  'mcpServers',
  'lspServers',
  'outputStyles',
  'workflows',
  'themes',
  'monitors',
  'experimental',
  'channels',
  'userConfig',
] as const;

const optional = <K extends string>(key: K, value: string | undefined) =>
  (value === undefined ? {} : { [key]: value }) as { [P in K]?: string };

function entryOf(
  item: unknown,
  where: string,
  pluginRoot: string | undefined,
  problem: (message: string) => void,
): MarketplaceEntry | undefined {
  if (!isRecord(item)) {
    problem(`${where} is not a plugin's entry (\`{ "name": …, "source": … }\`).`);
    return undefined;
  }
  const name = nameOf(own(item, 'name'));
  if (name === undefined) {
    const written = own(item, 'name');
    problem(
      written === undefined || written === ''
        ? `${where} has no \`name\`.`
        : `${where} is named ${quoted(written)}, but ${BAD_NAME}.`,
    );
    return undefined;
  }
  const manifest: JsonRecord = {};
  for (const key of MANIFEST_KEYS) {
    const value = own(item, key);
    if (value !== undefined) manifest[key] = value;
  }
  const source = sourceOf(own(item, 'source'), pluginRoot);
  return {
    name,
    ...optional('displayName', lineOf(own(item, 'displayName'))),
    description: descriptionOf(own(item, 'description')) ?? '',
    ...optional('version', lineOf(own(item, 'version'))),
    ...optional('category', lineOf(own(item, 'category'))),
    keywords: keywordsOf(own(item, 'keywords'), own(item, 'tags')),
    ...optional('author', authorOf(own(item, 'author'))),
    ...optional(
      'homepage',
      homepageOf(item, (message) => problem(`${quoted(name)}: ${message}`)),
    ),
    source,
    manifest,
  };
}

/** `metadata.pluginRoot`: the folder bare names are looked for in. */
function pluginRootOf(
  metadata: JsonRecord,
  problem: (message: string) => void,
): string | undefined {
  const written = own(metadata, 'pluginRoot');
  if (written === undefined || written === null || written === '') return undefined;
  const root = typeof written === 'string' ? insidePath(written) : undefined;
  if (root === undefined) problem(`\`metadata.pluginRoot\` ${quoted(written)} ${OUTSIDE}.`);
  return root;
}

/**
 * A marketplace's file. Unknown keys are passed over, as Claude Code does. An entry without a name,
 * or with one an earlier entry has, is left out with a problem; one whose source Consola cannot
 * fetch stays, saying why.
 */
export function readMarketplace(text: string): MarketplaceRead {
  const problems = new Problems();
  const problem = (message: string) => problems.add(MARKETPLACE_PATH, message);
  const refuse = (message: string): MarketplaceRead => {
    problem(message);
    return { ok: false, problems: problems.list() };
  };

  const read = readJsonObject(text);
  if (!read.ok) return refuse(read.message);
  const file = read.value;
  const name = nameOf(own(file, 'name'));
  if (name === undefined) {
    const written = own(file, 'name');
    return refuse(
      written === undefined || written === ''
        ? 'The marketplace has no `name`.'
        : `The marketplace is named ${quoted(written)}, but ${BAD_NAME}.`,
    );
  }
  const listed = own(file, 'plugins');
  if (!Array.isArray(listed)) return refuse('The marketplace lists no plugins (`plugins`).');

  const given = own(file, 'metadata');
  const metadata = isRecord(given) ? given : {};
  const pluginRoot = pluginRootOf(metadata, problem);
  const owner = authorOf(own(file, 'owner'));
  if (owner === undefined) problem('The marketplace does not name its `owner`.');

  const plugins: MarketplaceEntry[] = [];
  const named = new Map<string, string>();
  for (const [index, item] of listed.entries()) {
    if (index === MARKETPLACE_PLUGINS_MAX) {
      problem(
        `It lists ${listed.length} plugins; Consola reads the first ${MARKETPLACE_PLUGINS_MAX}.`,
      );
      break;
    }
    const entry = entryOf(item, `Plugin ${index + 1}`, pluginRoot, problem);
    if (entry === undefined) continue;
    const earlier = named.get(foldName(entry.name));
    if (earlier !== undefined) {
      problem(
        earlier === entry.name
          ? `It lists ${quoted(entry.name)} twice; the first is read.`
          : `It lists ${quoted(earlier)} and ${quoted(entry.name)}, one name in two cases; the first is read.`,
      );
      continue;
    }
    named.set(foldName(entry.name), entry.name);
    plugins.push(entry);
  }

  const marketplace: Marketplace = {
    name,
    description:
      descriptionOf(own(file, 'description')) ?? descriptionOf(own(metadata, 'description')) ?? '',
    ...optional('owner', owner),
    plugins,
  };
  return { ok: true, marketplace, problems: problems.list() };
}

/**
 * A repository with no `marketplace.json` that is itself one plugin: a marketplace of that plugin,
 * at the repository's root, named as it is.
 */
export function marketplaceOfOne(manifestText: string): MarketplaceRead {
  const problems = new Problems();
  const problem = (message: string) => problems.add(PLUGIN_MANIFEST_PATH, message);
  const read = readJsonObject(manifestText);
  const manifest = read.ok ? read.value : {};
  const name = nameOf(own(manifest, 'name'));
  if (!read.ok) problem(read.message);
  else if (name === undefined) {
    const written = own(manifest, 'name');
    problem(
      written === undefined || written === ''
        ? 'The plugin has no `name`.'
        : `The plugin is named ${quoted(written)}, but ${BAD_NAME}.`,
    );
  }
  if (name === undefined) return { ok: false, problems: problems.list() };

  const description = descriptionOf(own(manifest, 'description')) ?? '';
  const author = authorOf(own(manifest, 'author'));
  const entry: MarketplaceEntry = {
    name,
    ...optional('displayName', lineOf(own(manifest, 'displayName'))),
    description,
    ...optional('version', lineOf(own(manifest, 'version'))),
    keywords: keywordsOf(own(manifest, 'keywords')),
    ...optional('author', author),
    ...optional('homepage', homepageOf(manifest, problem)),
    source: { kind: 'path', path: '' },
    // The plugin has its own `plugin.json`, which says the rest.
    manifest: {},
  };
  return {
    ok: true,
    marketplace: { name, description, ...optional('owner', author), plugins: [entry] },
    problems: problems.list(),
  };
}

/**
 * A repository's marketplace, from the files of its `.claude-plugin` folder, by their paths in that
 * folder: its `marketplace.json`, or else its `plugin.json` as a marketplace of one.
 */
export function readMarketplaceFolder(folder: PluginFiles): MarketplaceRead {
  const readers = [
    [MARKETPLACE_PATH, readMarketplace],
    [PLUGIN_MANIFEST_PATH, marketplaceOfOne],
  ] as const;
  for (const [path, read] of readers) {
    const name = path.slice(path.indexOf('/') + 1);
    const file = folder.texts.find((each) => each.path === name);
    if (file) return read(file.content);
    if (folder.binaries.includes(name)) {
      return { ok: false, problems: [{ path, message: 'It is not text.' }] };
    }
  }
  const message =
    'The repository has no `marketplace.json`, and is no plugin of its own (`plugin.json`).';
  return { ok: false, problems: [{ path: MARKETPLACE_PATH, message }] };
}
