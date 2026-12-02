import { forRunDigest, PLUGIN_MANIFEST_PATH, readPlugin } from '@consola/factory-spec';
import type { MarketplaceEntry, PluginFiles } from '@consola/factory-spec';
import type { PluginOfRun, ReadOfRun } from './agentRun.js';
import { forRunOf } from './plugins.js';

/** An installed plugin, approved as it is, with all a run's start reads of it. */
export type PluginHeld = { plugin: PluginOfRun; read: ReadOfRun };

const MARKETPLACE = 'sprocket/claude-code-marketplace';

/** A plugin installed as `name`, of these files, with a manifest unless `manifestName` is null. */
export function pluginHeld(
  name: string,
  contents: Readonly<Record<string, string>>,
  {
    manifestName = name,
    fields = {},
  }: { manifestName?: string | null; fields?: MarketplaceEntry['manifest'] } = {},
): PluginHeld {
  const files: PluginFiles = {
    texts: [
      ...(manifestName === null
        ? []
        : [{ path: PLUGIN_MANIFEST_PATH, content: JSON.stringify({ name: manifestName }) }]),
      ...Object.entries(contents).map(([path, content]) => ({ path, content })),
    ],
    binaries: [],
  };
  const entry: MarketplaceEntry = {
    name,
    description: '',
    keywords: [],
    source: { kind: 'path', path: `plugins/${name}` },
    manifest: fields,
  };
  const found = readPlugin(files, entry);
  if (!found.ok) throw new Error('the plugin does not read');
  const about = { name, repository: MARKETPLACE, marketplaceRepository: MARKETPLACE };
  const read = { plugin: found.plugin, files, entry };
  const given = forRunOf({ ...about, ...read });
  return {
    plugin: {
      installId: `install-${name}`,
      ...about,
      forRunDigest: forRunDigest(given),
      carried: given.files.reduce((total, file) => total + file.content.length, 0),
    },
    read,
  };
}
