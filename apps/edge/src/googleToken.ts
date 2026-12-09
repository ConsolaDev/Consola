/**
 * The Google ID token the edge presents to Cloud Run (`X-Serverless-Authorization`), minted with
 * no Google key: the edge signs a short JWT with its own key, Google's security token service
 * trades it for an access token through workload identity federation, and that access token asks
 * IAM for an ID token of the edge's service account.
 */
import type { Log } from './log.ts';
import type { Settings } from './settings.ts';

export const STS_URL = 'https://sts.googleapis.com/v1/token';
export const IAM_URL = 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/';

/** How long the JWT the edge signs is good for: Google needs it only for the exchange. */
const JWT_LIFETIME_SECONDS = 300;
/** A token is minted again this long before it expires, so none is sent about to expire. */
export const REFRESH_BEFORE_EXPIRY_MS = 5 * 60 * 1000;
/** The longest each call to Google may take, so a mint other requests wait on always settles. */
const CALL_TIMEOUT_MS = 10_000;

type Fetch = (request: Request) => Promise<Response>;

/** Why a token could not be had, in a word the log may hold: the step that failed. */
export class TokenError extends Error {
  readonly step: 'sign' | 'sts' | 'iam' | 'token';
  readonly status: number | undefined;
  constructor(step: TokenError['step'], status?: number) {
    super(`The Google ID token could not be minted (${step})`);
    this.name = 'TokenError';
    this.step = step;
    this.status = status;
  }
}

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}

function fromBase64url(text: string): Uint8Array {
  const base64 = text.replaceAll('-', '+').replaceAll('_', '/');
  return fromBase64(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '='));
}

const jsonPart = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)));

/** The edge's key, from its PKCS#8 PEM. It refuses any key that is not EC P-256. */
export async function importSigningKey(pem: string): Promise<CryptoKey> {
  const body = pem
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replaceAll(/\s/g, '');
  return crypto.subtle.importKey(
    'pkcs8',
    fromBase64(body),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
}

/** The JWT Google's security token service takes: ES256, by the edge's key, for five minutes. */
export async function signJwt(
  key: CryptoKey,
  google: Settings['google'],
  nowMs: number,
): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  const input = `${jsonPart({ alg: 'ES256', typ: 'JWT', kid: google.keyId })}.${jsonPart({
    iss: google.issuer,
    sub: google.subject,
    aud: google.jwtAudience,
    iat,
    exp: iat + JWT_LIFETIME_SECONDS,
  })}`;
  // WebCrypto's ECDSA signature is r and s side by side, as JWS writes ES256's.
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    encoder.encode(input),
  );
  return `${input}.${base64url(new Uint8Array(signature))}`;
}

/** A small JSON answer as an object, or null when it is not one. */
async function objectOf(response: Response): Promise<object | null> {
  try {
    const body: unknown = await response.json();
    return typeof body === 'object' && body !== null ? body : null;
  } catch {
    return null;
  }
}

const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;

/** When an ID token expires, read from its payload (it is Google's, and is not verified here). */
export function expiryOf(idToken: string): number | null {
  const payload = idToken.split('.')[1];
  if (payload === undefined) return null;
  try {
    const claims: unknown = JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
    if (typeof claims !== 'object' || claims === null || !('exp' in claims)) return null;
    const { exp } = claims;
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : null;
  } catch {
    return null;
  }
}

async function call(send: Fetch, request: Request, step: 'sts' | 'iam'): Promise<Response> {
  try {
    return await send(request);
  } catch {
    throw new TokenError(step);
  }
}

/** One mint, start to end: the JWT, the access token, then the ID token and when it expires. */
async function mint(
  send: Fetch,
  key: CryptoKey,
  google: Settings['google'],
  nowMs: number,
): Promise<{ token: string; expiresAt: number }> {
  let jwt: string;
  try {
    jwt = await signJwt(key, google, nowMs);
  } catch {
    throw new TokenError('sign');
  }
  const exchanged = await call(
    send,
    new Request(STS_URL, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        audience: google.stsAudience,
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        subject_token: jwt,
        subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    }),
    'sts',
  );
  if (!exchanged.ok) throw new TokenError('sts', exchanged.status);
  const exchangedBody = await objectOf(exchanged);
  const accessToken =
    exchangedBody !== null && 'access_token' in exchangedBody
      ? text(exchangedBody.access_token)
      : null;
  if (accessToken === null) throw new TokenError('sts', exchanged.status);

  const issued = await call(
    send,
    new Request(`${IAM_URL}${google.serviceAccount}:generateIdToken`, {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ audience: google.idTokenAudience, includeEmail: true }),
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    }),
    'iam',
  );
  if (!issued.ok) throw new TokenError('iam', issued.status);
  const issuedBody = await objectOf(issued);
  const token = issuedBody !== null && 'token' in issuedBody ? text(issuedBody.token) : null;
  const expiresAt = token === null ? null : expiryOf(token);
  if (token === null || expiresAt === null) throw new TokenError('token', issued.status);
  return { token, expiresAt };
}

export type GoogleTokens = {
  /**
   * The ID token to present now. `keepAlive` holds a mint this call starts to the request that
   * started it (`ctx.waitUntil`), so a client that leaves never cancels a mint others wait on.
   */
  idToken(keepAlive: (pending: Promise<unknown>) => void): Promise<string>;
};

/**
 * The isolate's one ID token, kept until five minutes before it expires. Requests that need one
 * while it is being minted share that mint, and a mint that failed is not kept: the next request
 * tries again.
 */
export function googleTokens(options: {
  fetch: Fetch;
  now: () => number;
  key: CryptoKey;
  google: Settings['google'];
  log: Log;
}): GoogleTokens {
  let kept: { token: string; refreshAt: number } | undefined;
  let minting: Promise<string> | undefined;
  return {
    idToken(keepAlive) {
      if (kept !== undefined && options.now() < kept.refreshAt) return Promise.resolve(kept.token);
      if (minting === undefined) {
        const started = mint(options.fetch, options.key, options.google, options.now()).then(
          ({ token, expiresAt }) => {
            kept = { token, refreshAt: expiresAt - REFRESH_BEFORE_EXPIRY_MS };
            options.log.info('google id token minted', {
              validForSeconds: Math.max(0, Math.round((expiresAt - options.now()) / 1000)),
            });
            return token;
          },
          (caught: unknown) => {
            const failure = caught instanceof TokenError ? caught : new TokenError('token');
            const { step, status } = failure;
            options.log.error(
              'google id token not minted',
              status === undefined ? { step } : { step, status },
            );
            throw failure;
          },
        );
        minting = started;
        const settle = () => {
          if (minting === started) minting = undefined;
        };
        started.then(settle, settle);
        keepAlive(started.catch(() => undefined));
      }
      return minting;
    },
  };
}
