import {
  readClientCredentialsInput,
  readDiscoverInput,
  readExchangeInput,
  readRefreshInput,
  readRegisterInput,
  readRevokeInput,
} from '../../application/oauth.js';
import type {
  ClientCredentialsInput,
  DiscoverAnswer,
  ExchangeInput,
  OptionsAnswer,
  RefreshInput,
  RegisterAnswer,
  RegisterInput,
  RevokeAnswer,
  RevokeInput,
  TokensAnswer,
} from '../../application/oauth.js';
import type { Holder, Log, UpstreamTarget } from '../../application/ports.js';
import type { ProbeAnswer } from '../../application/probe.js';
import { isCredentialHeaders } from '../../domain/calls.js';
import { LIMITS } from '../../domain/limits.js';
import { secretsIn } from '../../domain/words.js';
import { bearerCheck } from './hasher.js';
import { readCapped } from './server.js';
import type { Handler } from './server.js';

/**
 * The internal door, for the API alone (`AGENTS.md`, "Two doors"): `POST /internal/probe` with
 * `Authorization: Bearer <RELAY_SECRET>` and exactly `{ url, headers }`, the server's address and
 * the headers that carry its credential, answered 200 with the probe's answer as JSON, which the
 * API's `readProbeAnswer` reads strictly. So the API itself never connects to a customer's
 * address.
 *
 * - **The secret first**, compared as two SHA-256 digests in constant time (`bearerCheck`), before
 *   anything of the body is read; a wrong one is a 401.
 * - **Only `{ url, headers }`**: an address of at most 2048 characters (the API's own limit) and
 *   a credential's headers (`isCredentialHeaders`), nothing more, read up to `BODY_MAX` bytes.
 * - **A whole probe takes at most `deadlineMs`** (`LIMITS.connectMs`), whatever the server does,
 *   so its answer, a timeout's included, arrives while the API still waits (15 s).
 * - **Never cached** (`Cache-Control: no-store`): a request carries a credential.
 *
 * Nothing here logs the address, the headers or the answer. A probe's credential is `held` from
 * the moment its body is read until it is answered, a failure's line included, so the logger
 * scrubs it from a failure's cause.
 *
 * Beside the probe, the requests of a sign-in (`AGENTS.md`, "Signing in"), each a `POST` under
 * `/internal/oauth/`, behind the same secret, with a body read as strictly
 * (`application/oauth.ts`'s readers) and answered 200 with the use case's small answer, within
 * `LIMITS.oauthMs`: `discover`, `options`, `register`, `exchange`, `refresh`, `client-credentials`
 * and `revoke`. Their answers carry a client's secret and tokens back to the API, and nothing here
 * logs them either: a sign-in's request that throws is logged by its route and the error's kind
 * alone, since its cause could quote what it was sent.
 */

/** The most of a probe's body the door reads: an address and a few headers. */
export const BODY_MAX = 64 * 1024;
export const PROBE_PATH = '/internal/probe';
/** Where the sign-in routes are, each a `POST` with its own body. */
export const OAUTH_PATHS = {
  discover: '/internal/oauth/discover',
  options: '/internal/oauth/options',
  register: '/internal/oauth/register',
  exchange: '/internal/oauth/exchange',
  refresh: '/internal/oauth/refresh',
  clientCredentials: '/internal/oauth/client-credentials',
  revoke: '/internal/oauth/revoke',
} as const;

/** A sign-in's use cases (`application/oauth.ts`), bound to their ports. */
export type OAuthCases = {
  discover(input: { url: string }, signal: AbortSignal): Promise<DiscoverAnswer>;
  options(input: { url: string }, signal: AbortSignal): Promise<OptionsAnswer>;
  register(input: RegisterInput, signal: AbortSignal): Promise<RegisterAnswer>;
  exchange(input: ExchangeInput, signal: AbortSignal): Promise<TokensAnswer>;
  refresh(input: RefreshInput, signal: AbortSignal): Promise<TokensAnswer>;
  clientCredentials(input: ClientCredentialsInput, signal: AbortSignal): Promise<TokensAnswer>;
  revoke(input: RevokeInput, signal: AbortSignal): Promise<RevokeAnswer>;
};

/** A sign-in route: its body read strictly, as the ask to run, or null for a body that is none. */
type OAuthRoute = (value: unknown) => ((signal: AbortSignal) => Promise<unknown>) | null;

const routeOf =
  <T>(
    read: (value: unknown) => T | null,
    run: (input: T, signal: AbortSignal) => Promise<unknown>,
  ): OAuthRoute =>
  (value) => {
    const input = read(value);
    return input === null ? null : (signal) => run(input, signal);
  };

const KNOWN_PATHS: ReadonlySet<string> = new Set([PROBE_PATH, ...Object.values(OAUTH_PATHS)]);

/** A request's route on the internal door, for its access line: its path when it is a route's. */
export const internalRoute = (path: string): string => (KNOWN_PATHS.has(path) ? path : 'unknown');

/** The longest address the API keeps for a connection. */
const URL_MAX = 2048;

const answered = (status: number, value: unknown): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The probe's target, when `value` is exactly `{ url, headers }` as the API sends it. */
function targetOf(value: unknown): UpstreamTarget | null {
  if (!isObject(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== 'headers' || keys[1] !== 'url') return null;
  if (!('url' in value) || !('headers' in value)) return null;
  const { url, headers } = value;
  if (typeof url !== 'string' || url === '' || url.length > URL_MAX) return null;
  if (!isCredentialHeaders(headers)) return null;
  return { url, headers: { ...headers } };
}

/** The internal door's handler, and the credentials of the probes it is answering. */
export type InternalDoor = Holder & { handle: Handler };

export function createInternalDoor(options: {
  secret: string;
  probe: (target: UpstreamTarget, signal: AbortSignal) => Promise<ProbeAnswer>;
  /** The sign-in's use cases, bound to their ports; null leaves its routes out (404). */
  oauth?: OAuthCases | null;
  log: Log;
  /** How long a whole probe may take: `LIMITS.connectMs`, unless a test sets less. */
  deadlineMs?: number;
  /** How long a whole ask of a sign-in route may take: `LIMITS.oauthMs`, unless a test sets less. */
  oauthDeadlineMs?: number;
}): InternalDoor {
  const admitted = bearerCheck(options.secret);
  const deadlineMs = options.deadlineMs ?? LIMITS.connectMs;
  const oauthDeadlineMs = options.oauthDeadlineMs ?? LIMITS.oauthMs;
  const { oauth } = options;
  const oauthRoutes = new Map<string, OAuthRoute>(
    oauth
      ? [
          [OAUTH_PATHS.discover, routeOf(readDiscoverInput, oauth.discover)],
          [OAUTH_PATHS.options, routeOf(readDiscoverInput, oauth.options)],
          [OAUTH_PATHS.register, routeOf(readRegisterInput, oauth.register)],
          [OAUTH_PATHS.exchange, routeOf(readExchangeInput, oauth.exchange)],
          [OAUTH_PATHS.refresh, routeOf(readRefreshInput, oauth.refresh)],
          [
            OAUTH_PATHS.clientCredentials,
            routeOf(readClientCredentialsInput, oauth.clientCredentials),
          ],
          [OAUTH_PATHS.revoke, routeOf(readRevokeInput, oauth.revoke)],
        ]
      : [],
  );
  /** Each probe's credential, while it is answered. */
  const probing = new Set<readonly string[]>();
  const handle: Handler = async (request) => {
    const path = new URL(request.url).pathname;
    const route = oauthRoutes.get(path);
    if (path !== PROBE_PATH && route === undefined) {
      return answered(404, { error: 'not_found' });
    }
    if (request.method !== 'POST') return answered(405, { error: 'method_not_allowed' });
    if (!admitted(request.headers.get('authorization'))) {
      return answered(401, { error: 'unauthorized' });
    }
    const type = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (type !== 'application/json') return answered(415, { error: 'unsupported_media_type' });
    const body = await readCapped(request, BODY_MAX);
    if (body.kind === 'too_large') return answered(413, { error: 'too_large' });
    let value: unknown;
    try {
      value = body.kind === 'text' ? JSON.parse(body.text) : undefined;
    } catch {
      value = undefined;
    }
    if (route !== undefined) {
      const ask = route(value);
      if (ask === null) return answered(400, { error: 'invalid_request' });
      const signal = AbortSignal.any([AbortSignal.timeout(oauthDeadlineMs), request.signal]);
      try {
        return answered(200, await ask(signal));
      } catch (error) {
        options.log.error(
          `the internal door’s ${path.slice(path.lastIndexOf('/') + 1)} failed in the relay`,
          { kind: error instanceof Error ? error.name : 'unknown' },
        );
        return answered(500, { error: 'oauth_failed' });
      }
    }
    const target = targetOf(value);
    if (target === null) return answered(400, { error: 'invalid_request' });
    const signal = AbortSignal.any([AbortSignal.timeout(deadlineMs), request.signal]);
    const held = secretsIn(Object.values(target.headers));
    probing.add(held);
    try {
      return answered(200, await options.probe(target, signal));
    } catch (error) {
      options.log.error('the internal door’s probe failed in the relay', { err: error });
      return answered(500, { error: 'probe_failed' });
    } finally {
      probing.delete(held);
    }
  };
  return { handle, held: () => [...probing].flat() };
}
