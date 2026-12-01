import { connectionPageOfReturn } from '../domain/connectionsCatalogue';
import type { ConnectionPageId } from '../domain/connectionsCatalogue';

/*
 * Connections' places in the address bar (CON-266). A service's page is the hash
 * `#/settings/connections/<service>`, which the page reads like any other through `address.ts`.
 * What a Connect sent the page back with sits in the query before the hash, read and cleared by
 * the service's own page as it mounts (`takeGitHubReturn`, `takeSlackResult`).
 */

/**
 * The service page a Connect that came back belongs on, read without clearing anything: the API
 * sends people back to the overview with `?github=` (and `&choice=`) or `?slack=`, and the
 * overview passes them on to that page, which takes the result itself.
 */
export function connectionPageReturnedTo(): ConnectionPageId | null {
  const { searchParams } = new URL(window.location.href);
  return connectionPageOfReturn({
    github: searchParams.get('github'),
    choice: searchParams.get('choice'),
    slack: searchParams.get('slack'),
  });
}
