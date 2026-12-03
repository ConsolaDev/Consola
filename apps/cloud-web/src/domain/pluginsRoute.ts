import { sectionIdOfHash } from './sections';

/**
 * Where Customize's plugin pages are, as the address names them. Plugins is `#/plugins` and a
 * marketplace `#/plugins/marketplaces/<id>`. One plugin is a drawer over the page it was opened
 * from: an installed one is `#/plugins/<installId>` and an available one
 * `#/plugins/available/<marketplaceId>/<name>`, over Plugins, and any plugin of a marketplace is
 * `#/plugins/marketplaces/<id>/<name>`, over its marketplace. Skills is one page, the skills every
 * installed plugin brought. An id never changes once a link may hold it.
 */

export const PLUGINS_SECTION_ID = 'plugins';
export const SKILLS_SECTION_ID = 'skills';

/** Where the Plugins section is: its list or a marketplace, and the plugin open over it. */
export type PluginsRoute =
  | { kind: 'list' }
  | { kind: 'plugin'; installId: string }
  | { kind: 'available'; marketplaceId: string; name: string }
  | { kind: 'marketplace'; marketplaceId: string; name: string | null };

/** What the address names in an installed plugin's place, for the rest. */
const MARKETPLACES = 'marketplaces';
const AVAILABLE = 'available';

/** The longest id the address keeps; a longer one names nothing. */
const ID_MAX = 200;

const PLUGINS_HASH = /^#\/plugins(?:\/([^?]*))?(?:\?.*)?$/s;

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

/**
 * Where a hash puts the Plugins section: its list for one it cannot read, or null for a hash that
 * is not the section's (Settings, open over it), which leaves the section where it was.
 */
export function pluginsRouteOfHash(hash: string): PluginsRoute | null {
  const match = PLUGINS_HASH.exec(hash);
  if (match === null) return null;
  const steps = (match[1] ?? '').replace(/\/+$/, '').split('/');
  const [first, second, third] = steps;
  if (first === MARKETPLACES) {
    const marketplaceId = idOf(second);
    if (marketplaceId === null || steps.length > 3) return { kind: 'list' };
    const name = third === undefined ? null : idOf(third);
    return { kind: 'marketplace', marketplaceId, name };
  }
  if (first === AVAILABLE) {
    const marketplaceId = idOf(second);
    const name = idOf(third);
    return marketplaceId === null || name === null || steps.length > 3
      ? { kind: 'list' }
      : { kind: 'available', marketplaceId, name };
  }
  const installId = steps.length === 1 ? idOf(first) : null;
  return installId === null ? { kind: 'list' } : { kind: 'plugin', installId };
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

/** The hash of a marketplace's page. */
export function hashOfMarketplace(marketplaceId: string): string {
  return `${PLUGINS_HASH_LIST}/${MARKETPLACES}/${encodeURIComponent(marketplaceId)}`;
}

/** The hash of a plugin a marketplace lists, over the list of plugins. */
export function hashOfAvailable(marketplaceId: string, name: string): string {
  return `${PLUGINS_HASH_LIST}/${AVAILABLE}/${encodeURIComponent(marketplaceId)}/${encodeURIComponent(name)}`;
}

/** The hash of a plugin a marketplace lists, over the marketplace's page. */
export function hashOfListed(marketplaceId: string, name: string): string {
  return `${hashOfMarketplace(marketplaceId)}/${encodeURIComponent(name)}`;
}

/** The page under whatever is open over it, as one name: it does not change as a drawer opens. */
export function pluginsPageKey(route: PluginsRoute): string {
  return route.kind === 'marketplace' ? `marketplace:${route.marketplaceId}` : 'list';
}

/** One name for a place, the drawer open over it included. */
export function pluginsRouteKey(route: PluginsRoute): string {
  switch (route.kind) {
    case 'list':
      return 'list';
    case 'plugin':
      return `plugin:${route.installId}`;
    case 'available':
      return `available:${route.marketplaceId}:${route.name}`;
    case 'marketplace':
      return `marketplace:${route.marketplaceId}:${route.name ?? ''}`;
  }
}

/** Where a drawer closes to: the page it is over. */
export function hashUnder(route: PluginsRoute): string {
  return route.kind === 'marketplace' ? hashOfMarketplace(route.marketplaceId) : PLUGINS_HASH_LIST;
}
