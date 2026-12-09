import type { Clock } from '../../application/ports.js';
import { boundedText } from './relayProbe.js';
import type { IdTokens } from './relayProbe.js';

/** Where a Google Cloud instance asks for its service account's ID tokens. */
export const METADATA_SERVER = 'http://metadata.google.internal';

/** The metadata server's identity path, for the instance's own service account. */
export const IDENTITY_PATH = '/computeMetadata/v1/instance/service-accounts/default/identity';

/** How long before its `exp` a token is asked for again, in seconds. */
export const REFRESH_BEFORE_EXPIRY_SECONDS = 5 * 60;

/** How long the metadata server has to answer, in milliseconds: it is on the instance's network. */
const METADATA_TIMEOUT_MS = 5000;

/** The most of the metadata server's answer read: an ID token is about a kilobyte. */
const TOKEN_MAX_BYTES = 16 * 1024;

/** A JWT as a header carries it: three base64url parts. */
const JWT = /^[A-Za-z0-9_-]+\.([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+$/;

/**
 * The `exp` of a JWT, in seconds since the epoch, read from its payload with no check of its
 * signature (Cloud Run checks that), or null when `token` is no JWT or names no `exp`.
 */
export function expiryOf(token: string): number | null {
  const payload = JWT.exec(token)?.[1];
  if (payload === undefined) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof claims !== 'object' || claims === null) return null;
    const { exp } = claims as { exp?: unknown };
    return typeof exp === 'number' && Number.isFinite(exp) ? exp : null;
  } catch {
    return null;
  }
}

type Answer = Awaited<ReturnType<IdTokens['idToken']>>;

/**
 * The API's Google ID tokens for `audience` (the relay's internal door's origin, its run.app URL,
 * which Cloud Run takes as an audience by default), from the instance's metadata server:
 * `GET <metadataServer>/computeMetadata/v1/instance/service-accounts/default/identity?audience=…&format=full`
 * with `Metadata-Flavor: Google`. A token is kept until `REFRESH_BEFORE_EXPIRY_SECONDS` before its
 * `exp`, read from its payload, and callers who ask while one is being fetched share that fetch.
 * A fetch that fails, and a token that cannot be read or has expired, is an answer of why, in
 * words that quote no token or header; nothing is kept, and the next call asks again.
 * `heldTokens` is the token kept, for the logger to scrub. `metadataServer` is Google's unless a
 * test stands in for it.
 */
export function createGoogleIdTokens(options: {
  audience: string;
  clock: Clock;
  metadataServer?: string;
  timeoutMs?: number;
}): IdTokens & { heldTokens(): string[] } {
  const endpoint = new URL(IDENTITY_PATH, options.metadataServer ?? METADATA_SERVER);
  endpoint.searchParams.set('audience', options.audience);
  endpoint.searchParams.set('format', 'full');
  const timeoutMs = options.timeoutMs ?? METADATA_TIMEOUT_MS;
  let held: { token: string; refreshAt: number } | null = null;
  let fetching: Promise<Answer> | null = null;

  async function fetchToken(): Promise<Answer> {
    let response: Response;
    try {
      response = await fetch(endpoint, {
        headers: { 'metadata-flavor': 'Google' },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      return {
        ok: false,
        why: 'the metadata server could not be reached in time: RELAY_INTERNAL_ID_TOKEN=google works only on Google Cloud',
        err: error,
      };
    }
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, why: `the metadata server answered ${response.status}` };
    }
    const token = (await boundedText(response, TOKEN_MAX_BYTES))?.trim() ?? null;
    if (token === null) {
      return { ok: false, why: 'the metadata server answered more than a token, or broke off' };
    }
    const exp = expiryOf(token);
    if (exp === null) return { ok: false, why: 'the metadata server answered what is no ID token' };
    if (exp <= options.clock.nowSeconds()) {
      return { ok: false, why: 'the metadata server answered a token that has expired' };
    }
    held = { token, refreshAt: exp - REFRESH_BEFORE_EXPIRY_SECONDS };
    return { ok: true, token };
  }

  return {
    idToken() {
      if (held !== null && options.clock.nowSeconds() < held.refreshAt) {
        return Promise.resolve({ ok: true, token: held.token });
      }
      fetching ??= fetchToken().finally(() => {
        fetching = null;
      });
      return fetching;
    },
    heldTokens: () => (held === null ? [] : [held.token]),
  };
}
