/**
 * The relay's configuration, from the environment. It is a pure parser: it reads no file and
 * touches nothing, and no problem it names quotes the secret.
 */
export type RelayConfig = {
  /**
   * `RELAY_SECRET`: what the relay presents to the API's relay routes, and what the API presents
   * to the relay's internal door. Never logged.
   */
  secret: string;
  /** `API_URL`: the API's origin, `http://127.0.0.1:3100` in development. */
  apiUrl: string;
  /** `HOST` (`127.0.0.1` when unset): where the run door listens, for sandboxes. */
  host: string;
  /**
   * `INTERNAL_HOST` (`127.0.0.1` when unset, whatever `HOST` says): where the internal door
   * listens, for the API alone. Loopback keeps it off every network but this machine's, so a
   * deployment that opens the run door to sandboxes never opens it too; one whose API runs on
   * another machine names the address the API reaches, which a firewall keeps from the internet.
   */
  internalHost: string;
  /** `RUN_PORT` (3300 when unset): the run door, for sandboxes. */
  runPort: number;
  /** `INTERNAL_PORT` (3301 when unset): the internal door, for the API alone, never exposed. */
  internalPort: number;
  /**
   * `RELAY_ALLOW_LOOPBACK` (`true` or `false`, as the API's; false when unset): whether a
   * connection out may go to this machine's loopback, for development and tests against a stub
   * server. Nothing else private is ever allowed.
   */
  allowLoopback: boolean;
};

/** Where the API's `RELAY_INTERNAL_URL` and the tunnel expect the relay in development. */
export const DEFAULT_RUN_PORT = 3300;
export const DEFAULT_INTERNAL_PORT = 3301;
/** Each door's host when unset: loopback. */
export const DEFAULT_HOST = '127.0.0.1';

const HOST_RULE =
  'must be an address or a name to listen on, such as 127.0.0.1, ::1 or 0.0.0.0, with no scheme, port or path';

export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(`The configuration is not valid:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

/** What a header carries: printable ASCII and no space, since `Bearer <secret>` splits on one. */
const HEADER_SAFE = /^[\x21-\x7e]+$/;
const MIN_SECRET_LENGTH = 32;

/** An http(s) origin with no path, query or hash beyond a single `/`, returned without it. */
function originOf(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '') {
    return null;
  }
  return url.origin;
}

/**
 * A name, or an IPv4 address: labels of letters, digits and dashes (never first or last), joined
 * by single dots.
 */
const HOST_NAME =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;
/** An IPv6 address, with no brackets: hex digits, dots and two colons at least (`::`, `::1`). */
const IPV6_ADDRESS = /^[0-9A-Fa-f.]*:[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*$/;

/**
 * A host to listen on from its text (`fallback` when unset), or null when it is no address or
 * name: a scheme, a port, a path or a space is a mistake that would otherwise surface only as the
 * relay fails to listen. Whether the machine has that address is the listener's to find.
 */
function hostOf(text: string, fallback: string): string | null {
  if (text === '') return fallback;
  return HOST_NAME.test(text) || IPV6_ADDRESS.test(text) ? text : null;
}

/** A port from its text, its default when unset, or null when it is not one. */
function portOf(text: string, fallback: number): number | null {
  const port = text === '' ? fallback : Number(text);
  return Number.isInteger(port) && port >= 0 && port <= 65_535 ? port : null;
}

/** The configuration, or a `ConfigError` naming every problem at once. */
export function loadConfig(env: Record<string, string | undefined>): RelayConfig {
  const problems: string[] = [];
  const value = (name: string) => env[name]?.trim() ?? '';

  const secret = env.RELAY_SECRET ?? '';
  if (secret === '') {
    problems.push('RELAY_SECRET: is required (the same value as the API’s RELAY_SECRET)');
  } else if (secret.length < MIN_SECRET_LENGTH || !HEADER_SAFE.test(secret)) {
    problems.push(
      'RELAY_SECRET: must be at least 32 printable characters with no spaces (openssl rand -base64 32 makes one)',
    );
  }

  const apiUrl = originOf(value('API_URL'));
  if (apiUrl === null) {
    problems.push(
      'API_URL: must be the API’s address, an http or https origin such as http://127.0.0.1:3100',
    );
  }

  const host = hostOf(value('HOST'), DEFAULT_HOST);
  if (host === null) problems.push(`HOST: ${HOST_RULE}`);
  // Never `HOST` when unset: the internal door stays on loopback unless named apart.
  const internalHost = hostOf(value('INTERNAL_HOST'), DEFAULT_HOST);
  if (internalHost === null) problems.push(`INTERNAL_HOST: ${HOST_RULE}`);

  const runPort = portOf(value('RUN_PORT'), DEFAULT_RUN_PORT);
  if (runPort === null) problems.push('RUN_PORT: must be a whole number from 0 to 65535');
  const internalPort = portOf(value('INTERNAL_PORT'), DEFAULT_INTERNAL_PORT);
  if (internalPort === null) {
    problems.push('INTERNAL_PORT: must be a whole number from 0 to 65535');
  } else if (internalPort !== 0 && internalPort === runPort) {
    problems.push(
      'INTERNAL_PORT: must differ from RUN_PORT, so a firewall can keep the internal door closed',
    );
  }

  const loopback = value('RELAY_ALLOW_LOOPBACK');
  if (loopback !== '' && loopback !== 'true' && loopback !== 'false') {
    problems.push(
      'RELAY_ALLOW_LOOPBACK: must be true or false (true lets a connection out go to this machine, for development)',
    );
  }

  if (
    problems.length > 0 ||
    apiUrl === null ||
    host === null ||
    internalHost === null ||
    runPort === null ||
    internalPort === null
  ) {
    throw new ConfigError(problems);
  }
  return {
    secret,
    apiUrl,
    host,
    internalHost,
    runPort,
    internalPort,
    allowLoopback: loopback === 'true',
  };
}
