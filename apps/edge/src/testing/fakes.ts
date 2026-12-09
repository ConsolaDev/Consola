/**
 * The tests' stand-ins for everything the edge reaches: Google's two token services, the Cloud
 * Run services, the page's files, the log and the request's context. Nothing here touches the
 * network.
 */
import { IAM_URL, STS_URL } from '../googleToken.ts';
import type { Log, LogFields } from '../log.ts';
import type { SettingName } from '../settings.ts';

export const PUBLIC_HOST = 'app.consola.dev';
export const RELAY_HOST = 'relay.consola.dev';
export const API_ORIGIN = 'https://consola-api-abc123-ew.a.run.app';
export const RELAY_ORIGIN = 'https://consola-relay-abc123-ew.a.run.app';
export const GATEWAY_ORIGIN = 'https://consola-gateway-abc123-ew.a.run.app';
export const SERVICE_ACCOUNT = 'consola-edge@consola-production.iam.gserviceaccount.com';
export const PROVIDER =
  'iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/cloudflare/providers/edge';
export const CLIENT_IP = '203.0.113.7';

export type KeyPair = { pem: string; publicJwk: JsonWebKey };

const pemOf = (der: ArrayBuffer) => {
  let binary = '';
  for (const byte of new Uint8Array(der)) binary += String.fromCharCode(byte);
  const lines = btoa(binary).match(/.{1,64}/g) ?? [];
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`;
};

/** A fresh P-256 key, as the deploy hands the edge its own: a PKCS#8 PEM. */
export async function makeKeyPair(namedCurve = 'P-256'): Promise<KeyPair> {
  // The Workers runtime's types answer a union for each call: a key or a pair, bytes or a JWK.
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve }, true, [
    'sign',
    'verify',
  ]);
  if (!('privateKey' in pair)) throw new Error('makeKeyPair: no key pair was made');
  const der = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  if (!(der instanceof ArrayBuffer) || publicJwk instanceof ArrayBuffer) {
    throw new Error('makeKeyPair: the key was not exported as asked');
  }
  return { pem: pemOf(der), publicJwk };
}

/** Every setting, as production names them, with `pem` as the key. */
export function settingsOf(pem: string): Record<SettingName, string> {
  return {
    PUBLIC_URL: `https://${PUBLIC_HOST}`,
    RELAY_URL: `https://${RELAY_HOST}`,
    SESSION_GATEWAY_URL: 'https://{session}.consola.dev',
    SANDBOX_LINKS_URL: 'https://{link}.onconsola.dev',
    API_ORIGIN,
    RELAY_ORIGIN,
    GATEWAY_ORIGIN,
    EDGE_ISSUER: 'https://edge.consola.dev',
    EDGE_SUBJECT: 'consola-edge-worker',
    EDGE_KEY_ID: 'edge-1',
    EDGE_JWT_AUDIENCE: `https://${PROVIDER}`,
    EDGE_STS_AUDIENCE: `//${PROVIDER}`,
    EDGE_SERVICE_ACCOUNT: SERVICE_ACCOUNT,
    EDGE_ID_TOKEN_AUDIENCE: 'consola-edge.consola-production',
    EDGE_PRIVATE_KEY: pem,
  };
}

const base64url = (text: string) =>
  btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

/** An ID token as Google shapes one: its payload readable, its signature nothing to check here. */
export const idTokenExpiringAt = (expMs: number, serial: number) =>
  `${base64url('{"alg":"RS256","typ":"JWT"}')}.${base64url(
    JSON.stringify({ aud: 'consola-edge.consola-production', exp: Math.floor(expMs / 1000) }),
  )}.signature-${serial}`;

/** A clock the test moves. */
export function clock(startMs = Date.UTC(2026, 11, 9, 12, 0, 0)) {
  let now = startMs;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

type Handler = (request: Request) => Response | Promise<Response>;

/**
 * Google's security token service and IAM's credentials service. Each ID token is good for an
 * hour from the clock's time, unless `lifetimeMs` says otherwise.
 */
export function fakeGoogle(now: () => number) {
  const stsCalls: Request[] = [];
  const iamCalls: Request[] = [];
  const state = {
    sts: undefined as Handler | undefined,
    iam: undefined as Handler | undefined,
    lifetimeMs: 60 * 60 * 1000,
    minted: 0,
  };
  const answer = async (request: Request): Promise<Response> => {
    if (request.url === STS_URL) {
      stsCalls.push(request.clone());
      if (state.sts) return state.sts(request);
      return Response.json({ access_token: 'ya29.ACCESS-TOKEN', token_type: 'Bearer' });
    }
    if (request.url.startsWith(IAM_URL)) {
      iamCalls.push(request.clone());
      if (state.iam) return state.iam(request);
      state.minted += 1;
      return Response.json({ token: idTokenExpiringAt(now() + state.lifetimeMs, state.minted) });
    }
    throw new Error(`fakeGoogle: no answer for ${request.url}`);
  };
  return { answer, stsCalls, iamCalls, state };
}

/** The Cloud Run services: each request they get, and what they answer (200 by default). */
export function fakeOrigins() {
  const received: Request[] = [];
  const state = { answer: undefined as Handler | undefined };
  const answer: Handler = async (request) => {
    received.push(request);
    if (state.answer) return state.answer(request);
    return new Response('from the origin', { status: 200 });
  };
  return { answer, received, state };
}

/** A fetch that sends Google's addresses to `google` and every other to `origins`. */
export function worldFetch(google: Handler, origins: Handler) {
  return async (request: Request): Promise<Response> =>
    request.url === STS_URL || request.url.startsWith(IAM_URL) ? google(request) : origins(request);
}

/** The page's files, as Workers' static assets answer for them. */
export function fakeAssets(files: Record<string, string>) {
  const requests: Request[] = [];
  return {
    requests,
    async fetch(request: Request): Promise<Response> {
      requests.push(request);
      const path = new URL(request.url).pathname;
      const file = files[path === '/' ? '/index.html' : path];
      if (file === undefined) return new Response(null, { status: 404 });
      if (request.headers.get('if-none-match') === `"${path}"`) {
        return new Response(null, { status: 304, headers: { etag: `"${path}"` } });
      }
      return new Response(file, {
        headers: {
          'content-type': path.endsWith('.js') ? 'text/javascript' : 'text/html',
          'cache-control': 'public, max-age=0, must-revalidate',
          etag: `"${path}"`,
        },
      });
    },
  };
}

/** A log that keeps its lines, as JSON, to read back. */
export function memoryLog(): Log & { lines: string[] } {
  const lines: string[] = [];
  const write =
    (level: string) =>
    (message: string, fields: LogFields = {}) => {
      lines.push(JSON.stringify({ ...fields, level, message }));
    };
  return { lines, info: write('info'), error: write('error') };
}

/** The request's context, keeping what it is asked to wait for. */
export function fakeContext() {
  const waited: Array<Promise<unknown>> = [];
  return {
    waited,
    waitUntil(promise: Promise<unknown>) {
      waited.push(promise);
    },
  };
}

/** A request as Cloudflare hands it to the Worker: with the caller's address beside it. */
export function incoming(url: string, init: RequestInit = {}, clientIp: string | null = CLIENT_IP) {
  const request = new Request(url, init);
  if (clientIp !== null) request.headers.set('cf-connecting-ip', clientIp);
  return request;
}
