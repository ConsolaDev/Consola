import { sectionIdOfHash } from './sections';

/**
 * Where Customize's plugin pages are, as the address names them. Plugins is `#/plugins`, and
 * `#/plugins/sources/<id>` is Plugins with that source's plugins chosen. What a GitHub link leads
 * to is `#/plugins/from/<sourceId>`. One plugin is a drawer over the page it was opened from: an
 * installed one is `#/plugins/<installId>` and a listed one `#/plugins/available/<sourceId>/<name>`,
 * over Plugins, and a link's is `#/plugins/from/<sourceId>/<name>`, over what the link leads to.
 * Skills is one page, the skills every installed plugin brought. An id never changes once a link
 * may hold it, and an address that was once a page leads to where its plugins are now.
 */

export const PLUGINS_SECTION_ID = 'plugins';
export const SKILLS_SECTION_ID = 'skills';

/** Where the Plugins section is: its list or what a link leads to, and the plugin open over it. */
export type PluginsRoute =
  /** `sourceId`: the source whose plugins to show, or null for where the person left it. */
  | { kind: 'list'; sourceId: string | null }
  | { kind: 'plugin'; installId: string }
  | { kind: 'available'; sourceId: string; name: string }
  | { kind: 'from'; sourceId: string; name: string | null };

/** What the address names in an installed plugin's place, for the rest. */
const AVAILABLE = 'available';
const FROM = 'from';
const SOURCES = 'sources';
/** What a source's page was, whose plugins are in the list now. */
const OLD_SOURCES = 'marketplaces';

/** The longest id the address keeps; a longer one names nothing. */
const ID_MAX = 200;

const PLUGINS_HASH = /^#\/plugins(?:\/([^?]*))?(?:\?.*)?$/s;

const THE_LIST: PluginsRoute = { kind: 'list', sourceId: null };

/** One segment of the address, read, or null for one that is blank, unlikely or badly escaped. */
function idOf(segment: string | undefined): string | null {
  if (segment === undefined) return null;
  try {
    const id = decodeURIComponent(segment).trim();
    return id !== '' && id.length <= ID_MAX && !/\p{Cc}/u.test(id) ? id : null;
  } catch {
    return null;
  }
}

/** Where `<word>/<sourceId>/<name>` leads, for each word that stands in an install's place. */
const PLACES = new Map<string, (sourceId: string, name: string | null) => PluginsRoute>([
  [
    AVAILABLE,
    (sourceId, name) => (name === null ? THE_LIST : { kind: 'available', sourceId, name }),
  ],
  [FROM, (sourceId, name) => ({ kind: 'from', sourceId, name })],
  [SOURCES, (sourceId, name) => (name === null ? { kind: 'list', sourceId } : THE_LIST)],
  [
    OLD_SOURCES,
    (sourceId, name) =>
      name === null ? { kind: 'list', sourceId } : { kind: 'available', sourceId, name },
  ],
]);

/**
 * Where a hash puts the Plugins section: its list for one it cannot read, or null for a hash that
 * is not the section's (Settings, open over it), which leaves the section where it was.
 */
export function pluginsRouteOfHash(hash: string): PluginsRoute | null {
  const match = PLUGINS_HASH.exec(hash);
  if (match === null) return null;
  const steps = (match[1] ?? '').replace(/\/+$/, '').split('/');
  const [first = '', second, third] = steps;
  const place = PLACES.get(first);
  if (place !== undefined) {
    const sourceId = idOf(second);
    return sourceId === null || steps.length > 3 ? THE_LIST : place(sourceId, idOf(third));
  }
  const installId = steps.length === 1 ? idOf(first) : null;
  return installId === null ? THE_LIST : { kind: 'plugin', installId };
}

/** The hash of the Plugins list. */
export const PLUGINS_HASH_LIST = `#/${PLUGINS_SECTION_ID}`;

/** The sections Customize once had for parts of plugins agents never get. */
const OLD_PART_SECTIONS: ReadonlySet<string | null> = new Set(['subagents', 'commands', 'hooks']);

/** Where an address of one of those sections leads now, or null for any other: the Plugins list. */
export function pluginsHashOfOldPart(hash: string): string | null {
  return OLD_PART_SECTIONS.has(sectionIdOfHash(hash)) ? PLUGINS_HASH_LIST : null;
}

/** The hash of an installed plugin, over the list. */
export function hashOfPlugin(installId: string): string {
  return `${PLUGINS_HASH_LIST}/${encodeURIComponent(installId)}`;
}

/** The hash of the list with a source's plugins chosen. */
export function hashOfSource(sourceId: string): string {
  return `${PLUGINS_HASH_LIST}/${SOURCES}/${encodeURIComponent(sourceId)}`;
}

/** The hash of a plugin a source lists, over the list of plugins. */
export function hashOfAvailable(sourceId: string, name: string): string {
  return `${PLUGINS_HASH_LIST}/${AVAILABLE}/${encodeURIComponent(sourceId)}/${encodeURIComponent(name)}`;
}

/** The hash of what a link leads to, or of one plugin of it, over that. */
export function hashOfLinked(sourceId: string, name: string | null = null): string {
  const page = `${PLUGINS_HASH_LIST}/${FROM}/${encodeURIComponent(sourceId)}`;
  return name === null ? page : `${page}/${encodeURIComponent(name)}`;
}

/** The page under whatever is open over it, as one name: it does not change as a drawer opens. */
export function pluginsPageKey(route: PluginsRoute): string {
  return route.kind === 'from' ? `from:${route.sourceId}` : 'list';
}

/** One name for a place, the drawer open over it included. */
export function pluginsRouteKey(route: PluginsRoute): string {
  switch (route.kind) {
    case 'list':
      return route.sourceId === null ? 'list' : `list:${route.sourceId}`;
    case 'plugin':
      return `plugin:${route.installId}`;
    case 'available':
      return `available:${route.sourceId}:${route.name}`;
    case 'from':
      return `from:${route.sourceId}:${route.name ?? ''}`;
  }
}

/** Where a drawer closes to: the page it is over. */
export function hashUnder(route: PluginsRoute): string {
  return route.kind === 'from' ? hashOfLinked(route.sourceId) : PLUGINS_HASH_LIST;
}
