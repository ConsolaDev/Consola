/*
 * What a manifest and a marketplace's entry both say about a plugin. Internal.
 */
import { isSecretAddress } from './credentials';
import { DEPENDENCIES_MAX, KEYWORDS_MAX, NAME_CHARS_MAX } from './limits';
import { isRecord, lineOf, nameOf, own, quoted } from './text';
import type { JsonRecord, Problems } from './text';
import type { PluginDependency } from './types';

/** `author: { name }`, or `"Name <mail>"`: only the name is kept. */
export function authorOf(value: unknown): string | undefined {
  const name = isRecord(value) ? own(value, 'name') : value;
  if (typeof name !== 'string') return undefined;
  return lineOf(name.split('<')[0].split('(')[0], NAME_CHARS_MAX);
}

/** A web address a person can open, or undefined: http or https, with no credential in it. */
export function webAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 500) return undefined;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    const isClean = url.username === '' && url.password === '' && !isSecretAddress(url.href);
    return isClean ? url.href : undefined;
  } catch {
    return undefined;
  }
}

export function homepageOf(record: JsonRecord, at: (message: string) => void): string | undefined {
  const written = own(record, 'homepage');
  if (written === undefined || written === null || written === '') return undefined;
  const address = webAddress(written);
  if (address === undefined) at('`homepage` is not a web address (`https://…`).');
  return address;
}

/** Every keyword and tag, each once whatever its case. */
export function keywordsOf(...lists: unknown[]): string[] {
  const keywords: string[] = [];
  const seen = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list.slice(0, KEYWORDS_MAX)) {
      const keyword = typeof item === 'string' ? lineOf(item, NAME_CHARS_MAX) : undefined;
      if (keyword === undefined || seen.has(keyword.toLowerCase())) continue;
      seen.add(keyword.toLowerCase());
      keywords.push(keyword);
      if (keywords.length === KEYWORDS_MAX) return keywords;
    }
  }
  return keywords;
}

function dependencyOf(item: unknown): PluginDependency | undefined {
  const [written, where, ...more]: unknown[] =
    typeof item === 'string'
      ? item.split('@', 3)
      : isRecord(item)
        ? [own(item, 'name'), own(item, 'marketplace')]
        : [undefined, undefined];
  const name = nameOf(written);
  if (name === undefined || more.length > 0) return undefined;
  if (where === undefined || where === null) return { name };
  const marketplace = nameOf(where);
  return marketplace === undefined ? undefined : { name, marketplace };
}

/** The plugins it needs, each once. One that names no plugin is a problem. */
export function dependenciesOf(
  value: unknown,
  path: string,
  problems: Problems,
): PluginDependency[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    problems.add(path, '`dependencies` is not a list of plugins.');
    return [];
  }
  const dependencies: PluginDependency[] = [];
  const seen = new Set<string>();
  const items: unknown[] = value;
  if (items.length > DEPENDENCIES_MAX) {
    problems.add(path, `\`dependencies\` holds more than the ${DEPENDENCIES_MAX} Consola reads.`);
  }
  for (const item of items.slice(0, DEPENDENCIES_MAX)) {
    const dependency = dependencyOf(item);
    if (dependency === undefined) {
      const written: unknown = isRecord(item) ? own(item, 'name') : item;
      problems.add(path, `\`dependencies\` holds ${quoted(written)}, which names no plugin.`);
      continue;
    }
    const key = `${dependency.name}@${dependency.marketplace ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dependencies.push(dependency);
  }
  return dependencies;
}
