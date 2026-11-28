import { hostSuffixOf, SESSION_PLACEHOLDER } from './domain/sessionHost.js';

/**
 * The gateway's configuration, from the environment. It is a pure parser: it reads no file and
 * touches nothing, and no problem it names quotes the secret.
 */
export type GatewayConfig = {
  /** `GATEWAY_SECRET`: what the gateway presents to the API's gateway routes. Never logged. */
  secret: string;
  /** `API_URL`: the API's origin, `http://127.0.0.1:3100` in development. */
  apiUrl: string;
  /**
   * `SESSION_GATEWAY_URL`, the same template the API names sessions' addresses with, and the host
   * name every one ends with, read from it (`.sessions.localhost`).
   */
  addressTemplate: string;
  hostSuffix: string;
  /** `PASS_PUBLIC_KEY`: the public half of the API's pass key, a JSON Web Key on one line. */
  passPublicKey: Record<string, unknown>;
  /** `PORT` (3200 when unset) and `HOST` (`127.0.0.1` when unset): where the gateway listens. */
  port: number;
  host: string;
};

/** Where the API's `SESSION_GATEWAY_URL` expects the gateway in development. */
export const DEFAULT_PORT = 3200;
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

/** The JSON object `value` holds, or null. Never `JSON.parse`'s own words, which quote it. */
function jsonObjectOf(value: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** The configuration, or a `ConfigError` naming every problem at once. */
export function loadConfig(env: Record<string, string | undefined>): GatewayConfig {
  const problems: string[] = [];
  const value = (name: string) => env[name]?.trim() ?? '';

  const secret = env.GATEWAY_SECRET ?? '';
  if (secret === '') {
    problems.push('GATEWAY_SECRET: is required (the same value as the API’s GATEWAY_SECRET)');
  } else if (secret.length < MIN_SECRET_LENGTH || !HEADER_SAFE.test(secret)) {
    problems.push(
      'GATEWAY_SECRET: must be at least 32 printable characters with no spaces (openssl rand -base64 32 makes one)',
    );
  }

  const apiUrl = originOf(value('API_URL'));
  if (apiUrl === null) {
    problems.push(
      'API_URL: must be the API’s address, an http or https origin such as http://127.0.0.1:3100',
    );
  }

  const template = value('SESSION_GATEWAY_URL').replace(/\/$/, '');
  const hostSuffix = hostSuffixOf(template);
  if (hostSuffix === null) {
    problems.push(
      `SESSION_GATEWAY_URL: must be the API’s SESSION_GATEWAY_URL, an http or https origin whose host starts with ${SESSION_PLACEHOLDER}., such as http://${SESSION_PLACEHOLDER}.sessions.localhost:3200`,
    );
  }

  const passPublicKey = jsonObjectOf(value('PASS_PUBLIC_KEY'));
  if (
    passPublicKey === null ||
    passPublicKey.kty !== 'OKP' ||
    passPublicKey.crv !== 'Ed25519' ||
    typeof passPublicKey.x !== 'string' ||
    'd' in passPublicKey
  ) {
    problems.push(
      'PASS_PUBLIC_KEY: must be the public half of the API’s PASS_PRIVATE_KEY, a JSON Web Key on one line with no "d" (`pnpm --filter @consola/session-gateway pass-key:public` prints it from apps/cloud-api/.env)',
    );
  }

  const portText = value('PORT');
  const port = portText === '' ? DEFAULT_PORT : Number(portText);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    problems.push('PORT: must be a whole number from 0 to 65535');
  }
  const host = value('HOST') || DEFAULT_HOST;

  if (problems.length > 0) throw new ConfigError(problems);
  return {
    secret,
    apiUrl: apiUrl as string,
    addressTemplate: template,
    hostSuffix: hostSuffix as string,
    passPublicKey: passPublicKey as Record<string, unknown>,
    port,
    host,
  };
}
