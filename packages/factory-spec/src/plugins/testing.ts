/* What the plugin reader's tests share: a fictional plugin of the org `sprocket`. */
import { PLUGIN_MANIFEST_PATH } from './limits';
import { readPlugin } from './plugin';
import type { MarketplaceEntry, Plugin, PluginFiles, PluginProblem } from './types';

/** A plugin's files, by path; `null` is one that is not text. */
export function filesOf(contents: Readonly<Record<string, string | null>>): PluginFiles {
  const texts: Array<{ path: string; content: string }> = [];
  const binaries: string[] = [];
  for (const [path, content] of Object.entries(contents)) {
    if (content === null) binaries.push(path);
    else texts.push({ path, content });
  }
  return { texts, binaries };
}

/** The plugin `review-kit` of these files, with these fields in its manifest. */
export const reviewKit = (
  contents: Readonly<Record<string, string | null>> = {},
  manifest: object = {},
): PluginFiles =>
  filesOf({
    [PLUGIN_MANIFEST_PATH]: JSON.stringify({ name: 'review-kit', ...manifest }),
    ...contents,
  });

export const entryOf = (fields: Partial<MarketplaceEntry> = {}): MarketplaceEntry => ({
  name: 'review-kit',
  description: '',
  keywords: [],
  source: { kind: 'path', path: 'plugins/review-kit' },
  manifest: {},
  ...fields,
});

export function pluginOf(files: PluginFiles, entry?: MarketplaceEntry): Plugin {
  const read = readPlugin(files, entry);
  if (!read.ok) throw new Error(`The plugin was refused: ${JSON.stringify(read.problems)}`);
  return read.plugin;
}

export const problemsOf = (files: PluginFiles, entry?: MarketplaceEntry): PluginProblem[] => {
  const read = readPlugin(files, entry);
  return read.ok ? read.plugin.problems : read.problems;
};
