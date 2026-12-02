import { promises as dns } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { LIMITS } from '../../domain/limits.js';
import { Refused } from '../../domain/refused.js';
import type { RefusalReason } from '../../domain/refused.js';

/**
 * The guard on every connection the relay makes (`AGENTS.md`, "The guard"): a `fetch` that goes
 * only over https to the public internet, follows no redirect, and stops an answer past its size
 * or its time. The MCP SDK's client is handed it, so the SDK never connects by itself.
 */

/** Every address a name resolves to, in the order to try them. */
export type Lookup = (host: string) => Promise<Array<{ address: string; family: 4 | 6 }>>;

export type GuardOptions = {
  /**
   * Resolves names: the system's resolver when left out. Only a test gives one, and whatever it
   * answers is held to the same rules as the system's answers, so it can point a name at a stub
   * on loopback only where `allowLoopback` would let the relay go there anyway.
   */
  lookup?: Lookup;
  /**
   * `RELAY_ALLOW_LOOPBACK`: lets a connection go to this machine's loopback, over `http` to
   * `127.0.0.1`, `::1` or `localhost`, or over https to a name that resolves there. Nothing else
   * private is ever allowed.
   */
  allowLoopback: boolean;
  /** The most an answer's body may hold, as it is read (after any decompression). */
  maxBytes: number;
  /** How long a request may take, from its start to the last byte of its answer. */
  timeoutMs: number;
};

/**
 * Addresses the relay never connects to: this machine, the local network, and the ranges that
 * never route. The desktop's `workItemAssets.ts` list (copied: no app imports another), and four
 * IPv6 ranges that carry an IPv4 address or lead nowhere public: 6to4 and Teredo (RFC 7526,
 * deprecated: a relay of theirs reaches whatever IPv4 address the address carries), site-local
 * (deprecated) and the discard prefix.
 */
const NON_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
  ['2002::', 16],
  ['2001::', 32],
  ['fec0::', 10],
  ['100::', 64],
] as const) {
  NON_PUBLIC.addSubnet(network, prefix, 'ipv6');
}

const LOOPBACK_V4 = new BlockList();
LOOPBACK_V4.addSubnet('127.0.0.0', 8, 'ipv4');

/** The names `http` may go to, with `allowLoopback`, as a URL's `hostname` spells them. */
const LOOPBACK_NAMES = new Set(['127.0.0.1', '[::1]', 'localhost']);

export type Place = 'public' | 'loopback' | 'private';

/** The eight 16-bit groups of an IPv6 address (its zone left out), or null. */
function groupsOf(address: string): number[] | null {
  let host: string;
  try {
    // The URL parser writes an IPv6 address one way: compressed, in hex, with no dotted IPv4.
    host = new URL(`http://[${address.split('%')[0]}]/`).hostname.slice(1, -1);
  } catch {
    return null;
  }
  const part = (text: string): number[] =>
    text === '' ? [] : text.split(':').map((group) => Number.parseInt(group, 16));
  const [head = '', tail] = host.split('::');
  const front = part(head);
  const back = tail === undefined ? [] : part(tail);
  const groups =
    tail === undefined
      ? front
      : [...front, ...new Array<number>(8 - front.length - back.length).fill(0), ...back];
  return groups.length === 8 && groups.every((group) => group >= 0 && group <= 0xff_ff)
    ? groups
    : null;
}

const ipv4Of = (high: number, low: number): string =>
  `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;

const zeros = (groups: number[], count: number): boolean =>
  groups.slice(0, count).every((group) => group === 0);

/** Where an address leads. Anything that cannot be read as the family it claims is private. */
export function placeOf(address: string, family: 4 | 6): Place {
  if (isIP(address) !== family) return 'private';
  if (family === 4) {
    if (LOOPBACK_V4.check(address, 'ipv4')) return 'loopback';
    return NON_PUBLIC.check(address, 'ipv4') ? 'private' : 'public';
  }
  const groups = groupsOf(address);
  if (groups === null) return 'private';
  const [first, second, , , fifth = 0, sixth = 0, seventh = 0, eighth = 0] = groups;
  const carried = ipv4Of(seventh, eighth);
  const publicOnly = (): Place => (placeOf(carried, 4) === 'public' ? 'public' : 'private');
  // ::ffff:0:0/96, an IPv4 address written as IPv6: it leads where that IPv4 address does.
  if (zeros(groups, 5) && sixth === 0xff_ff) return placeOf(carried, 4);
  // ::ffff:0:0:0/96, SIIT's IPv4-translated addresses: a translator's, so never this machine.
  if (zeros(groups, 4) && fifth === 0xff_ff && sixth === 0) return publicOnly();
  // 64:ff9b::/32, NAT64's: its well-known /96 is public only when the IPv4 address it carries is.
  // The rest is local-use (64:ff9b:1::/48, RFC 8215), whose prefix length, so where it carries
  // an IPv4 address, only its network knows, or not assigned: neither is public.
  if (first === 0x64 && second === 0xff_9b) {
    return zeros(groups.slice(2), 4) ? publicOnly() : 'private';
  }
  if (zeros(groups, 7) && eighth === 1) return 'loopback';
  // ::/96: `::`, and the IPv4-compatible addresses IPv6 gave up on.
  if (zeros(groups, 6)) return 'private';
  return NON_PUBLIC.check(address.split('%')[0] ?? address, 'ipv6') ? 'private' : 'public';
}

type Rule = { allows: (place: Place) => boolean; refusal: RefusalReason };

/** The answers for a name, every one of which must keep the rule, or none is used. */
function check(answers: Awaited<ReturnType<Lookup>>, rule: Rule): void {
  if (answers.length === 0) throw codeError('ENOTFOUND');
  for (const { address, family } of answers) {
    if (!rule.allows(placeOf(address, family))) throw new Refused(rule.refusal);
  }
}

const systemLookup: Lookup = async (host) =>
  (await dns.lookup(host, { all: true, verbatim: true })).map(({ address, family }) => ({
    address,
    family: family === 6 ? 6 : 4,
  }));

/**
 * The lookup a socket connects by: `lookup`'s answers, checked. So the address checked is the
 * address connected, for every new connection, and a name that resolves elsewhere between two
 * requests is checked again.
 */
function connectLookup(lookup: Lookup, rule: Rule): LookupFunction {
  return (hostname, options, callback) => {
    lookup(hostname).then(
      (answers) => {
        try {
          check(answers, rule);
        } catch (error) {
          callback(error instanceof Error ? error : codeError('ENOTFOUND'), '');
          return;
        }
        const family =
          options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : options.family;
        const wanted =
          family === 4 || family === 6
            ? answers.filter((answer) => answer.family === family)
            : answers;
        const [first] = wanted;
        if (first === undefined) {
          callback(codeError('ENOTFOUND'), '');
        } else if (options.all) {
          callback(
            null,
            wanted.map(({ address, family }) => ({ address, family })),
          );
        } else {
          callback(null, first.address, first.family);
        }
      },
      (error: unknown) => callback(codeError(codeIn(error) ?? 'ENOTFOUND'), ''),
    );
  };
}

/** An error that says only its code, such as `ECONNREFUSED`. */
function codeError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

const CODE = /^[A-Z][A-Z0-9_]{1,63}$/;

/** The errors an error holds: its cause, and an aggregate's errors. */
function inner(error: unknown): unknown[] {
  if (typeof error !== 'object' || error === null) return [];
  const held: unknown[] = [];
  if ('cause' in error) held.push(error.cause);
  if (error instanceof AggregateError) held.push(...(error.errors as unknown[]));
  return held;
}

/** The first error, outside in, that `pick` finds something in. */
function search<T>(error: unknown, pick: (error: unknown) => T | undefined): T | undefined {
  let level: unknown[] = [error];
  for (let depth = 0; depth < 8 && level.length > 0; depth += 1) {
    for (const each of level) {
      const found = pick(each);
      if (found !== undefined) return found;
    }
    level = level.flatMap(inner);
  }
  return undefined;
}

const refusedIn = (error: unknown): Refused | undefined =>
  search(error, (each) => (each instanceof Refused ? each : undefined));

const codeIn = (error: unknown): string | undefined =>
  search(error, (each) => {
    const code = typeof each === 'object' && each !== null && 'code' in each ? each.code : null;
    return typeof code === 'string' && CODE.test(code) ? code : undefined;
  });

/**
 * What a failed request is to its caller: the guard's refusal, the caller's own abort, or a
 * `TypeError` as `fetch`'s own, holding only the failure's code. Never the error undici made: a
 * parser's error holds the bytes the server sent, and a socket's its addresses.
 */
function failureOf(error: unknown, signal: AbortSignal, timeout: AbortSignal): Error {
  const refused = refusedIn(error);
  if (refused !== undefined) return refused;
  if (signal.aborted) {
    const reason: unknown = signal.reason;
    if (reason === timeout.reason) return new Refused('timeout');
    return reason instanceof Error
      ? reason
      : new DOMException('The request was aborted.', 'AbortError');
  }
  const code = codeIn(error);
  return new TypeError('fetch failed', code === undefined ? undefined : { cause: codeError(code) });
}

/** A stream of bytes as `capped` reads it: undici's, whose types are Node's, not the DOM's. */
type ByteSource = {
  getReader(): {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    cancel(reason?: unknown): Promise<void>;
  };
};

/** `body`, read on demand, failing with `too_large` once it passes `maxBytes`. */
function capped(
  body: ByteSource,
  maxBytes: number,
  failure: (error: unknown) => Error,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let read = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        let step: { done: boolean; value?: Uint8Array };
        try {
          step = await reader.read();
        } catch (error) {
          controller.error(failure(error));
          return;
        }
        if (step.done || step.value === undefined) {
          controller.close();
          return;
        }
        read += step.value.byteLength;
        if (read > maxBytes) {
          controller.error(new Refused('too_large'));
          await reader.cancel().catch(() => undefined);
          return;
        }
        controller.enqueue(step.value);
      },
      async cancel(reason) {
        await reader.cancel(reason).catch(() => undefined);
      },
    },
    { highWaterMark: 0 },
  );
}

/**
 * Whether every address a URL's host resolves to is public, by the guard's own rules
 * (`placeOf`): loopback too with `allowLoopback`, nothing else private ever. For the sign-in page
 * of a server (`application/oauth.ts`), which a person's browser opens and the relay never
 * connects to: so the API never sends a person to an address on a private network. A name that
 * does not resolve in time, or at all, is not public.
 */
export function publicHost(options: {
  lookup?: Lookup;
  allowLoopback: boolean;
}): (url: URL, signal: AbortSignal) => Promise<boolean> {
  const lookup = options.lookup ?? systemLookup;
  const allows = (place: Place): boolean =>
    place === 'public' || (options.allowLoopback && place === 'loopback');
  return async (url, signal) => {
    const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
    const family = isIP(host);
    if (family === 4 || family === 6) return allows(placeOf(host, family));
    let answers: Awaited<ReturnType<Lookup>>;
    try {
      answers = await new Promise<Awaited<ReturnType<Lookup>>>((resolve, reject) => {
        if (signal.aborted) {
          reject(new Error('aborted'));
          return;
        }
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        lookup(host).then(resolve, reject);
      });
    } catch {
      return false;
    }
    return (
      answers.length > 0 &&
      answers.every(({ address, family: each }) => allows(placeOf(address, each)))
    );
  };
}

/** Statuses whose answer has no body. */
const NO_BODY = new Set([204, 205, 304]);

/**
 * The `fetch` every connection out of the relay goes through. Its two agents are never closed:
 * a process makes one guard and hands it to everything that connects.
 */
export function guardedFetch(options: GuardOptions): typeof fetch {
  const lookup = options.lookup ?? systemLookup;
  const overHttps: Rule = {
    allows: (place) => place === 'public' || (options.allowLoopback && place === 'loopback'),
    refusal: 'private_address',
  };
  const overHttp: Rule = { allows: (place) => place === 'loopback', refusal: 'not_https' };
  // A connection not made within undici's connect timeout (10 s) is a failure to reach the server.
  // HTTP/1.1 alone (undici offers HTTP/2 unless told not to), so no HTTP/2 frame parser faces a
  // server that may be hostile. At most `LIMITS.connectionsPerOrigin` connections to one origin:
  // past them a request waits for one, within its own time.
  const https = new Agent({
    allowH2: false,
    connections: LIMITS.connectionsPerOrigin,
    connect: { lookup: connectLookup(lookup, overHttps) },
  });
  const http = new Agent({
    allowH2: false,
    connections: LIMITS.connectionsPerOrigin,
    connect: { lookup: connectLookup(lookup, overHttp) },
  });

  /** The agent a URL goes through, or the refusal. A socket to an address skips the lookup. */
  const agentFor = (url: URL): Agent => {
    if (url.protocol === 'https:') {
      const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
      const family = isIP(host);
      if (family === 4 || family === 6) check([{ address: host, family }], overHttps);
      return https;
    }
    if (url.protocol === 'http:' && options.allowLoopback && LOOPBACK_NAMES.has(url.hostname)) {
      return http;
    }
    throw new Refused('not_https');
  };

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // The platform's Request reads the arguments as `fetch` would (method, headers, body). Its
    // own errors quote the address, which can hold a key, so none is passed on.
    let request: Request;
    try {
      request = new Request(input, init);
    } catch {
      throw new TypeError('fetch failed: the request is not one fetch takes');
    }
    const url = new URL(request.url);
    const dispatcher = agentFor(url);
    const body = request.body === null ? undefined : new Uint8Array(await request.arrayBuffer());
    const timeout = AbortSignal.timeout(options.timeoutMs);
    const signal = AbortSignal.any([request.signal, timeout]);
    const fail = (error: unknown) => failureOf(error, signal, timeout);

    let answer: Awaited<ReturnType<typeof undiciFetch>>;
    try {
      answer = await undiciFetch(url, {
        method: request.method,
        headers: [...request.headers],
        body,
        signal,
        redirect: 'manual',
        dispatcher,
      });
    } catch (error) {
      throw fail(error);
    }
    const declared = Number(answer.headers.get('content-length') ?? 0);
    const refusal: RefusalReason | null =
      answer.status >= 300 && answer.status < 400
        ? 'redirect'
        : declared > options.maxBytes
          ? 'too_large'
          : null;
    if (refusal !== null || answer.body === null || NO_BODY.has(answer.status)) {
      await answer.body?.cancel().catch(() => undefined);
      if (refusal !== null) throw new Refused(refusal);
    }
    const kept =
      answer.body === null || NO_BODY.has(answer.status)
        ? null
        : capped(answer.body, options.maxBytes, fail);
    // The platform's Response takes less than a server may send (a status past 599, a reason
    // phrase that is no ByteString, which is left out): what it refuses could not be reached.
    try {
      return new Response(kept, { status: answer.status, headers: [...answer.headers] });
    } catch {
      await kept?.cancel().catch(() => undefined);
      throw new TypeError('fetch failed');
    }
  };
}
