/**
 * Where Customize's plugin pages are, as the address names them. Plugins is `#/plugins`; an
 * installed plugin is `#/plugins/<installId>`, and a marketplace `#/plugins/marketplaces/<id>`.
 * Skills, Subagents, Commands and Hooks are one page each, what every installed plugin brought. An
 * id never changes once a link may hold it.
 */

export const PLUGINS_SECTION_ID = 'plugins';
export const SKILLS_SECTION_ID = 'skills';
export const SUBAGENTS_SECTION_ID = 'subagents';
export const COMMANDS_SECTION_ID = 'commands';
export const HOOKS_SECTION_ID = 'hooks';

/** Where the Plugins section is: its list, an installed plugin, or a marketplace. */
export type PluginsRoute =
  | { kind: 'list' }
  | { kind: 'plugin'; installId: string }
  | { kind: 'marketplace'; marketplaceId: string };

/** What the address names in an installed plugin's place for a marketplace. */
const MARKETPLACES = 'marketplaces';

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
  const [first, second, ...more] = (match[1] ?? '').replace(/\/+$/, '').split('/');
  if (more.length > 0) return { kind: 'list' };
  if (first === MARKETPLACES) {
    const marketplaceId = idOf(second);
    return marketplaceId === null ? { kind: 'list' } : { kind: 'marketplace', marketplaceId };
  }
  const installId = second === undefined ? idOf(first) : null;
  return installId === null ? { kind: 'list' } : { kind: 'plugin', installId };
}

/** The hash of the Plugins list. */
export const PLUGINS_HASH_LIST = `#/${PLUGINS_SECTION_ID}`;

/** The hash of an installed plugin's page. */
export function hashOfPlugin(installId: string): string {
  return `${PLUGINS_HASH_LIST}/${encodeURIComponent(installId)}`;
}

/** The hash of a marketplace's page. */
export function hashOfMarketplace(marketplaceId: string): string {
  return `${PLUGINS_HASH_LIST}/${MARKETPLACES}/${encodeURIComponent(marketplaceId)}`;
}

/** One name for a place, to key its page by and to see that the place changed. */
export function pluginsRouteKey(route: PluginsRoute): string {
  switch (route.kind) {
    case 'list':
      return 'list';
    case 'plugin':
      return `plugin:${route.installId}`;
    case 'marketplace':
      return `marketplace:${route.marketplaceId}`;
  }
}
