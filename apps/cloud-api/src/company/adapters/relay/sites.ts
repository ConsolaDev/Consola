import { getDomain } from 'tldts';
import type { SameSite } from '../../application/connectionPorts.js';

/** A host's registrable domain (`notion.com` for `mcp.notion.com`), or null when it has none. */
const registrableDomain = (host: string): string | null =>
  // The private part of the list too: `a.github.io` and `b.github.io` are two owners' sites.
  getDomain(host, { allowPrivateDomains: true });

/** Whether two hosts are one site, by the Public Suffix List as `tldts` ships it. */
export const sameSite: SameSite = (a, b) => {
  if (a.toLowerCase() === b.toLowerCase()) return true;
  const domain = registrableDomain(a);
  return domain !== null && domain === registrableDomain(b);
};
