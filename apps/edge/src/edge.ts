/**
 * The edge: every request to Consola Cloud comes here first. By its host it serves the web app's
 * page, or hands the request to one of the cloud's services on Cloud Run with a Google ID token
 * they take it on, or answers that nothing is here.
 *
 * Its I/O is handed in (`fetch`, the clock, the log, and the page's files as `ASSETS`), so the
 * tests drive every route with fakes; `index.ts` wires the Workers runtime's own.
 */
import { googleTokens, importSigningKey } from './googleToken.ts';
import type { GoogleTokens } from './googleToken.ts';
import { kindOf } from './log.ts';
import type { Log } from './log.ts';
import { readSettings } from './settings.ts';
import type { RawSettings, SettingProblem, Settings } from './settings.ts';

export type Fetch = (request: Request) => Promise<Response>;
/** The page's files: the `ASSETS` binding. */
export type Assets = { fetch(request: Request): Promise<Response> };
/** What of the Workers runtime's `ExecutionContext` the edge uses. */
export type Context = { waitUntil(promise: Promise<unknown>): void };
export type Deps = { fetch: Fetch; now: () => number; log: Log };
/** The Worker's environment: the page's files and the settings the deploy uploads. */
export type EdgeEnv = RawSettings & { readonly ASSETS?: Assets };

/** Where the session gateway reads the host a request was sent to. */
export const GATEWAY_HOST_HEADER = 'x-consola-host';

/**
 * The page's headers, as the web app's container sends them (`apps/cloud-web/Caddyfile`): its
 * refusal to be framed (cloud-web's `FRAME_REFUSAL_HEADERS`, which work only as headers), and no
 * guessing at a file's type.
 */
export const PAGE_HEADERS = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
} as const;

/** What Vite names by its content is kept for good, once it is there. */
export const KEPT_FOR_GOOD = 'public, max-age=31536000, immutable';
/**
 * Everything else, a missing asset's 404 included, is asked about again, so an asset a rolling
 * deploy has not served yet is not held as missing by a cache for a year.
 */
export const ASKED_AGAIN = 'no-cache';

/**
 * Headers no caller's value may travel on in: the ones the edge writes itself, the host the URL
 * names, and every other header that names an address. With them goes every header of
 * Cloudflare's (`cf-`): the gateway passes most headers on to a sandbox, whose pages are
 * untrusted code.
 */
const DROPPED = new Set([
  'host',
  'x-forwarded-for',
  'x-serverless-authorization',
  GATEWAY_HOST_HEADER,
  'forwarded',
  'x-real-ip',
  'true-client-ip',
]);
const isDropped = (name: string) => DROPPED.has(name) || name.startsWith('cf-');

/** The address Cloudflare saw the caller connect from (`CF-Connecting-IP`), as it writes one. */
const CLIENT_ADDRESS = /^[0-9a-f.:]{2,45}$/i;

/** A session's id or a sandbox link's label: the whole first label of the host. */
const GATEWAY_LABEL = /^[a-z0-9-]{1,63}$/;

export const WORDS = {
  misconfigured:
    "Consola Cloud isn't set up correctly at this address. The problem has been logged.",
  notHere: 'Nothing is served at this address.',
  noClient: "This request didn't come through Cloudflare, so it can't be passed on.",
  noToken: "Consola Cloud can't be reached right now. Try again in a moment.",
  noAnswer: "Consola Cloud didn't answer. Try again in a moment.",
  noPage: "The page couldn't be loaded. Try again in a moment.",
} as const;

type Route = 'api' | 'relay' | 'gateway';

const plain = (status: number, words: string) =>
  new Response(`${words}\n`, {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });

type Ready = { settings: Settings; assets: Assets; tokens: GoogleTokens };

/** Reads and checks the settings and the key, once: what is wrong goes to the log, by name. */
async function prepare(env: EdgeEnv, deps: Deps): Promise<Ready | null> {
  const read = readSettings(env);
  const problems: SettingProblem[] = read.ok ? [] : [...read.problems];
  const assets = env.ASSETS;
  if (typeof assets?.fetch !== 'function') {
    problems.push({ setting: 'ASSETS', problem: 'missing binding' });
  }
  let key: CryptoKey | null = null;
  if (read.ok) {
    try {
      key = await importSigningKey(read.settings.privateKeyPem);
    } catch {
      problems.push({ setting: 'EDGE_PRIVATE_KEY', problem: 'must be an EC P-256 private key' });
    }
  }
  if (!read.ok || key === null || assets === undefined || problems.length > 0) {
    for (const problem of problems) deps.log.error('edge setting refused', problem);
    return null;
  }
  const tokens = googleTokens({
    fetch: deps.fetch,
    now: deps.now,
    log: deps.log,
    key,
    google: read.settings.google,
  });
  return { settings: read.settings, assets, tokens };
}

/** Whether `host` is one label, then the sessions' or the sandbox links' host name. */
function isGatewayHost(host: string, settings: Settings): boolean {
  return [settings.sessionSuffix, settings.linkSuffix].some(
    (suffix) => host.endsWith(suffix) && GATEWAY_LABEL.test(host.slice(0, -suffix.length)),
  );
}

/** The page's files, with the page's headers and what a cache may keep of each. */
async function page(request: Request, url: URL, assets: Assets, log: Log): Promise<Response> {
  let served: Response;
  try {
    served = await assets.fetch(request);
  } catch (caught) {
    log.error('page not served', { error: kindOf(caught) });
    return plain(503, WORDS.noPage);
  }
  const headers = new Headers(served.headers);
  for (const [name, value] of Object.entries(PAGE_HEADERS)) headers.set(name, value);
  const isThere = served.ok || served.status === 304;
  headers.set(
    'cache-control',
    url.pathname.startsWith('/assets/') && isThere ? KEPT_FOR_GOOD : ASKED_AGAIN,
  );
  return new Response(served.body, {
    status: served.status,
    statusText: served.statusText,
    headers,
  });
}

/**
 * Hands `request` to a service on Cloud Run, its path and query whole, its body streamed both
 * ways, and its answer back as it came: a redirect, an event stream or a WebSocket's upgrade.
 */
async function forward(
  request: Request,
  url: URL,
  ctx: Context,
  ready: Ready,
  deps: Deps,
  route: Route,
  origin: string,
  forwardedHost?: string,
): Promise<Response> {
  const client = request.headers.get('cf-connecting-ip');
  if (client === null || !CLIENT_ADDRESS.test(client)) {
    deps.log.error('request without a client address', { route });
    return plain(400, WORDS.noClient);
  }
  let token: string;
  try {
    token = await ready.tokens.idToken((pending) => ctx.waitUntil(pending));
  } catch {
    // The mint logged why.
    return plain(503, WORDS.noToken);
  }
  // Set on the origin's URL, so a path that starts with `//` stays a path on the origin.
  const target = new URL(origin);
  target.pathname = url.pathname;
  target.search = url.search;
  // `CF-Connecting-IP` was read above; it goes with the rest of Cloudflare's. Names come
  // lowercase, and are read whole before any is deleted.
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) if (isDropped(name)) headers.delete(name);
  // The client's address alone: the API trusts Cloudflare's addresses to name the client, so a
  // caller's own X-Forwarded-For passed on would let it choose its address.
  headers.set('x-forwarded-for', client);
  headers.set('x-serverless-authorization', `Bearer ${token}`);
  if (forwardedHost !== undefined) headers.set(GATEWAY_HOST_HEADER, forwardedHost);
  // Its method and body from the caller's request, then the edge's headers. `no-store`: Cloudflare
  // keeps none of what the services answer, which is per person.
  const outgoing = new Request(new Request(target, request), {
    headers,
    redirect: 'manual',
    cache: 'no-store',
  });
  try {
    return await deps.fetch(outgoing);
  } catch (caught) {
    deps.log.error('origin not reached', { route, error: kindOf(caught) });
    return plain(502, WORDS.noAnswer);
  }
}

export type Edge = {
  fetch(request: Request, env: EdgeEnv, ctx: Context): Promise<Response>;
};

/** The edge, which reads its settings once, on its first request, and keeps them. */
export function createEdge(deps: Deps): Edge {
  let prepared: Promise<Ready | null> | undefined;
  return {
    async fetch(request, env, ctx) {
      prepared ??= prepare(env, deps).catch((caught: unknown) => {
        deps.log.error('edge settings not read', { error: kindOf(caught) });
        return null;
      });
      const ready = await prepared;
      if (ready === null) return plain(500, WORDS.misconfigured);
      const { settings } = ready;
      const url = new URL(request.url);
      if (url.host === settings.publicHost) {
        if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
          return forward(request, url, ctx, ready, deps, 'api', settings.apiOrigin);
        }
        return page(request, url, ready.assets, deps.log);
      }
      if (url.host === settings.relayHost) {
        return forward(request, url, ctx, ready, deps, 'relay', settings.relayOrigin);
      }
      if (isGatewayHost(url.host, settings)) {
        return forward(request, url, ctx, ready, deps, 'gateway', settings.gatewayOrigin, url.host);
      }
      return plain(404, WORDS.notHere);
    },
  };
}
