/*
 * A plugin's folder as it was read: its files by path, each once. Internal.
 */
import { FRONTMATTER_TOTAL_MAX, PATHS_MAX, PLUGIN_BYTES_MAX, PLUGIN_FILES_MAX } from './limits';
import { readMarkdown } from './markdown';
import type { Markdown, YamlBudget } from './markdown';
import { byText, insidePath, isListedPath, isUnder, OUTSIDE } from './paths';
import { foldPath } from '../skills';
import { quoted } from './text';
import type { Problems } from './text';
import type { PluginFiles } from './types';

export type Folder = {
  /** Every file's path, sorted. */
  paths: readonly string[];
  has(path: string): boolean;
  /** A file's text, or undefined when it is not text or not there. */
  text(path: string): string | undefined;
  /** How much frontmatter of this plugin's may still be read as YAML. */
  budget: YamlBudget;
  /** A Markdown file, read once however many components name it; undefined as `text` is. */
  markdown(path: string): Markdown | undefined;
  /** The files of a folder inside it, at any depth, sorted. `` is the whole plugin. */
  under(folder: string): string[];
  /** The paths a component key names, each a path inside the plugin; what is not one is a problem. */
  componentPaths(key: string, value: unknown, path: string, problems: Problems): string[];
  /** The one file a component key's value names, or undefined with a problem. */
  componentFile(key: string, value: unknown, path: string, problems: Problems): string | undefined;
};

/** Why a plugin's folder is too large to read, or undefined. */
export function tooLarge(files: PluginFiles): string | undefined {
  const count = files.texts.length + files.binaries.length;
  if (count > PLUGIN_FILES_MAX) {
    return `The plugin holds ${count} files; Consola takes at most ${PLUGIN_FILES_MAX}.`;
  }
  const encoder = new TextEncoder();
  let bytes = 0;
  for (const { content } of files.texts) {
    // A text has at least as many bytes as characters, so one past the cap is never encoded.
    bytes += content.length > PLUGIN_BYTES_MAX ? content.length : encoder.encode(content).length;
    if (bytes > PLUGIN_BYTES_MAX) break;
  }
  return bytes > PLUGIN_BYTES_MAX
    ? `The plugin's files weigh more than the ${PLUGIN_BYTES_MAX / 1024 / 1024} MB Consola takes.`
    : undefined;
}

/**
 * The files whose paths are whole, each named once where case and accents are ignored (the disk a
 * plugin is installed on may ignore them): a second spelling is left out, with a problem.
 */
export function folderOfFiles(files: PluginFiles, problems: Problems): Folder {
  const listed: Array<{ path: string; content?: string }> = [
    ...files.texts,
    ...files.binaries.map((path) => ({ path })),
  ].sort((a, b) => byText(a.path, b.path));

  const kept = new Map<string, string | undefined>();
  const folded = new Map<string, string>();
  for (const { path, content } of listed) {
    if (!isListedPath(path)) {
      problems.add('', `${quoted(path)} is not a path inside the plugin, so it was left out.`);
      continue;
    }
    const key = foldPath(path);
    const earlier = folded.get(key);
    if (earlier !== undefined) {
      problems.add(
        path,
        earlier === path
          ? 'It is there twice; the first is read.'
          : `It is ${quoted(earlier)} where case or accents are ignored, so it was left out.`,
      );
      continue;
    }
    folded.set(key, path);
    kept.set(path, content);
  }
  for (const [key, path] of folded) {
    const parts = key.split('/');
    for (let length = 1; length < parts.length; length++) {
      const file = folded.get(parts.slice(0, length).join('/'));
      if (file === undefined) continue;
      problems.add(
        path,
        `${quoted(file)} is a file where this needs a folder, so it was left out.`,
      );
      kept.delete(path);
      break;
    }
  }

  const budget: YamlBudget = { left: FRONTMATTER_TOTAL_MAX };
  const read = new Map<string, Markdown>();
  const markdown = (path: string) => {
    const text = kept.get(path);
    if (text === undefined) return undefined;
    const file = read.get(path) ?? readMarkdown(text, budget);
    read.set(path, file);
    return file;
  };

  const paths = [...kept.keys()];
  const under = (folder: string) => paths.filter((path) => isUnder(path, folder));

  const one = (key: string, value: unknown, path: string, problems: Problems) => {
    if (typeof value !== 'string') {
      problems.add(path, `\`${key}\` holds something that is not a path.`);
      return undefined;
    }
    const inside = insidePath(value.replace(/^\$\{CLAUDE_PLUGIN_ROOT\}(?=\/|$)/, '.'));
    if (inside === undefined) {
      problems.add(path, `\`${key}\` names ${quoted(value)}, which ${OUTSIDE}.`);
      return undefined;
    }
    if (inside !== '' && !kept.has(inside) && under(inside).length === 0) {
      problems.add(path, `\`${key}\` names ${quoted(value)}, which the plugin does not hold.`);
      return undefined;
    }
    return inside;
  };

  return {
    paths,
    budget,
    has: (path) => kept.has(path),
    text: (path) => kept.get(path),
    markdown,
    under,
    componentPaths(key, value, path, problems) {
      if (value === undefined || value === null) return [];
      const items: unknown[] = [...new Set<unknown>(Array.isArray(value) ? value : [value])];
      if (items.length > PATHS_MAX) {
        problems.add(path, `\`${key}\` names more than the ${PATHS_MAX} paths Consola reads.`);
      }
      const found = items.slice(0, PATHS_MAX).map((item) => one(key, item, path, problems));
      return [...new Set(found.filter((item) => item !== undefined))];
    },
    componentFile(key, value, path, problems) {
      const inside = one(key, value, path, problems);
      if (inside === undefined || kept.has(inside)) return inside;
      problems.add(path, `\`${key}\` names ${quoted(value)}, which is a folder, not a file.`);
      return undefined;
    },
  };
}
