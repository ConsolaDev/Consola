// Where a script on this machine reaches the API, from the settings the API listens by (API_HOST
// and PORT, `src/config.ts`). Pure, so tools/cloud-api-scripts.test.mjs can check it.

/**
 * The API's origin: `http://127.0.0.1:3100` with neither set. A host that means every address is
 * reached on loopback, and an IPv6 one goes in brackets, its zone's `%` escaped.
 */
export function apiOrigin(env) {
  const host = env.API_HOST?.trim() || '127.0.0.1';
  const port = env.PORT || '3100';
  if (host === '0.0.0.0') return `http://127.0.0.1:${port}`;
  if (host === '::') return `http://[::1]:${port}`;
  return `http://${host.includes(':') ? `[${host.replaceAll('%', '%25')}]` : host}:${port}`;
}
