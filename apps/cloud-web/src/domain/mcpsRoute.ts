import { hashOfSection } from './sections';
import { MCPS_SECTION_ID } from './mcpConnections';

/**
 * Where Customize's MCPs page is, as the address names it: its list (`#/mcps`), or one MCP open
 * over it. A connection is `#/mcps/<connectionId>`, a server a plugin names
 * `#/mcps/plugins/<installId>/<name>`, and a well-known service `#/mcps/services/<id>`. The last two
 * lead to the connection once there is one. An address never changes once a link may hold it.
 */
export type McpsRoute =
  | { kind: 'list' }
  | { kind: 'connection'; connectionId: string }
  | { kind: 'plugin'; installId: string; server: string }
  | { kind: 'service'; serviceId: string };

const PLUGINS = 'plugins';
const SERVICES = 'services';

/** The longest piece the address keeps; a longer one names nothing. */
const PIECE_MAX = 300;

const MCPS_HASH = /^#\/mcps(?:\/([^?]*))?(?:\?.*)?$/s;

/** One piece of the address, read, or null for one that is blank, unlikely or badly escaped. */
function pieceOf(segment: string | undefined): string | null {
  if (segment === undefined) return null;
  try {
    const piece = decodeURIComponent(segment);
    return piece.trim() !== '' && piece.length <= PIECE_MAX ? piece : null;
  } catch {
    return null;
  }
}

/**
 * Where a hash puts the page: its list for one it cannot read, or null for a hash that is not the
 * page's (Settings, open over it), which leaves the page where it was.
 */
export function mcpsRouteOfHash(hash: string): McpsRoute | null {
  const match = MCPS_HASH.exec(hash);
  if (match === null) return null;
  const pieces = (match[1] ?? '')
    .replace(/\/+$/, '')
    .split('/')
    .map((segment) => pieceOf(segment));
  const [first, second, third] = pieces;
  if (first === PLUGINS && second && third && pieces.length === 3) {
    return { kind: 'plugin', installId: second, server: third };
  }
  if (first === SERVICES && second && pieces.length === 2) {
    return { kind: 'service', serviceId: second };
  }
  return first && pieces.length === 1 && first !== PLUGINS && first !== SERVICES
    ? { kind: 'connection', connectionId: first }
    : { kind: 'list' };
}

/** The hash of the MCPs page's list. */
export const MCPS_HASH_LIST = hashOfSection(MCPS_SECTION_ID);

/** The hash that opens one MCP, or the list. */
export function hashOfMcps(route: McpsRoute): string {
  const pieces =
    route.kind === 'connection'
      ? [route.connectionId]
      : route.kind === 'plugin'
        ? [PLUGINS, route.installId, route.server]
        : route.kind === 'service'
          ? [SERVICES, route.serviceId]
          : [];
  return [MCPS_HASH_LIST, ...pieces.map((piece) => encodeURIComponent(piece))].join('/');
}
