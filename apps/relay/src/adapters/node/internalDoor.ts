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
 */

/** The most of a probe's body the door reads: an address and a few headers. */
export const BODY_MAX = 64 * 1024;
export const PROBE_PATH = '/internal/probe';

/** A request's route on the internal door, for its access line. */
export const internalRoute = (path: string): string =>
  path === PROBE_PATH ? PROBE_PATH : 'unknown';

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
  log: Log;
  /** How long a whole probe may take: `LIMITS.connectMs`, unless a test sets less. */
  deadlineMs?: number;
}): InternalDoor {
  const admitted = bearerCheck(options.secret);
  const deadlineMs = options.deadlineMs ?? LIMITS.connectMs;
  /** Each probe's credential, while it is answered. */
  const probing = new Set<readonly string[]>();
  const handle: Handler = async (request) => {
    if (new URL(request.url).pathname !== PROBE_PATH) {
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
