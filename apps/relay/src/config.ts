import { DEFAULT_SESSION_UPSTREAMS } from './domain/sessionProxy.js';
import type { SessionUpstreams } from './domain/sessionProxy.js';

export type { SessionUpstreams };
export { DEFAULT_SESSION_UPSTREAMS };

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
  /** `HOST` (`127.0.0.1` when unset): where the run door listens. */
  host: string;
  /** `RUN_PORT` (3300 when unset): the run door, for sandboxes. */
  runPort: number;
  /**
   * `INTERNAL_HOST` (`127.0.0.1` when unset, even when `HOST` is set): where the internal door
   * listens, for the API alone.
   */
  internalHost: string;
  /** `INTERNAL_PORT` (3301 when unset): the internal door, for the API alone, never exposed. */
  internalPort: number;
  /**
   * `RELAY_ALLOW_LOOPBACK` (`true` or `false`, as the API's; false when unset): whether a
   * connection out may go to this machine's loopback, for development and tests against a stub
   * server. Nothing else private is ever allowed.
   */
  allowLoopback: boolean;
  /**
   * Pinned upstream origins for the session proxy: defaults to production Anthropic/OpenAI/GitHub
   * origins, overridable only to clean loopback origins when `RELAY_ALLOW_LOOPBACK=true`.
   */
  upstreams: SessionUpstreams;
};

/** Where the API's `RELAY_INTERNAL_URL` and the tunnel expect the relay in development. */
export const DEFAULT_RUN_PORT = 3300;
export const DEFAULT_INTERNAL_PORT = 3301;
export const DEFAULT_HOST = '127.0.0.1';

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
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** An http(s) origin with no path, query, hash or credentials beyond a single `/`, returned without it. */
function originOf(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (
    url.pathname !== '/' ||
    url.search !== '' ||
    url.hash !== '' ||
    url.username !== '' ||
    url.password !== ''
  ) {
    return null;
  }
  return url.origin;
}

/** A clean http(s) loopback origin (`127.0.0.1`, `[::1]`, or `localhost`), or null. */
function loopbackOriginOf(value: string): string | null {
  const origin = originOf(value);
  if (origin === null) return null;
  return LOOPBACK_HOSTS.has(new URL(origin).hostname) ? origin : null;
}

/** A port from its text, its default when unset, or null when it is not one. */
function portOf(text: string, fallback: number): number | null {
  const port = text === '' ? fallback : Number(text);
  return Number.isInteger(port) && port >= 0 && port <= 65_535 ? port : null;
}

const UPSTREAM_ENV = [
  ['anthropic', 'RELAY_ANTHROPIC_URL', DEFAULT_SESSION_UPSTREAMS.anthropic],
  ['openai', 'RELAY_OPENAI_URL', DEFAULT_SESSION_UPSTREAMS.openai],
  ['githubGit', 'RELAY_GITHUB_GIT_URL', DEFAULT_SESSION_UPSTREAMS.githubGit],
  ['githubApi', 'RELAY_GITHUB_API_URL', DEFAULT_SESSION_UPSTREAMS.githubApi],
] as const;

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
  const allowLoopback = loopback === 'true';

  const upstreams: SessionUpstreams = { ...DEFAULT_SESSION_UPSTREAMS };
  for (const [key, envName, fallback] of UPSTREAM_ENV) {
    const raw = value(envName);
    if (raw === '') {
      upstreams[key] = fallback;
      continue;
    }
    if (!allowLoopback) {
      problems.push(
        `${envName}: may be set only when RELAY_ALLOW_LOOPBACK=true, to a loopback origin`,
      );
      continue;
    }
    const parsed = loopbackOriginOf(raw);
    if (parsed === null) {
      problems.push(
        `${envName}: must be a clean http or https loopback origin (127.0.0.1, [::1] or localhost) with no path, query, hash or credentials`,
      );
      continue;
    }
    upstreams[key] = parsed;
  }

  const host = value('HOST') || DEFAULT_HOST;
  const internalHost = value('INTERNAL_HOST') || DEFAULT_HOST;

  if (problems.length > 0 || apiUrl === null || runPort === null || internalPort === null) {
    throw new ConfigError(problems);
  }
  return {
    secret,
    apiUrl,
    host,
    runPort,
    internalHost,
    internalPort,
    allowLoopback,
    upstreams,
  };
}
