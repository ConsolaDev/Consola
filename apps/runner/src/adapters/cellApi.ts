import {
  fieldOfReason,
  readRecordAnswer,
  readRenewal,
  readRunnerWork,
  readSessionClaim,
  SESSION_CLAIM_MAX_BYTES,
  WORK_POLL_SECONDS,
} from '@consola/runner-protocol';
import type {
  BatchCall,
  GiveUpCall,
  LeaseCall,
  ReadResult,
  RecordAnswer,
  Renewal,
  RunnerWork,
  SealCall,
  SessionClaim,
  UpdateCall,
  WorkQuery,
} from '@consola/runner-protocol';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import createClient from 'openapi-fetch';
import type { Log } from '../core/log.ts';
import { safeReason } from '../core/runnerDecisions.ts';
import type { paths } from './api/apiContract.ts';

/**
 * The runner's client of the cell's runner routes (`apps/cloud-api`, "The runner's routes"),
 * through an `openapi-fetch` client typed by the contract (`api/apiContract.ts`, generated from
 * cloud-api's `openapi.json`), with the pool's token as bearer. "Cloud · Design: Shared runner
 * pools", https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38.
 *
 * - **Every answer is read again.** The types check nothing that arrives, so a 2xx body goes
 *   through the protocol's reader (`readRunnerWork`, `readSessionClaim`, `readRenewal`,
 *   `readRecordAnswer`), and what it refuses is `CellUnreachable` marked `unreadable`, with the
 *   field the reader named (`fieldOfReason`), logged as a warning with the reader's reason through
 *   `safeReason`. The cell would answer the same call the same, so a caller never makes it again
 *   as if the cell were away: a start's claim is given up (`giveUp`), and a renewal is logged
 *   (`work.ts`). A body that is none at all or no JSON (an empty 200 from a proxy, an HTML page)
 *   is no answer the cell gave: unreachable, never `unreadable`, and tried again.
 * - **A status is a decision, or the cell is unreachable.** 409 `lease_taken` (a claim) is
 *   `'taken'`, 410 `'ended'`, 409 `lease_lost` `'lost'`; 204 is no work, `'applied'`, `'released'`,
 *   `'given-up'`; and a give-up answered 404 or 405 is `'unknown'`, a cell older than the call,
 *   which has no route for it and would answer the same however often it was sent.
 *   Any other status (401, 400, 413, 503, one the route does not declare) and every network
 *   failure or timeout is `CellUnreachable`. It is `refused` for 400 and 413 alone (the cell read
 *   the call and refused it, so the same call is never sent again), and the caller tries any other
 *   again.
 * - **A body is read up to `ANSWER_MAX_BYTES`**, whatever its status, by the `fetch` the client
 *   is given; a claim's up to the protocol's `SESSION_CLAIM_MAX_BYTES`, since it carries its
 *   session's whole start. Past it the cell is unreachable. A redirect is never followed, so the
 *   token goes to the cell alone.
 * - **A session's id is one encoded path segment**, whatever it holds.
 * - **No line holds the token, a body or a session relay token**: it names a route and a status,
 *   or a reader's reason (which names a field, never its contents). A call that got no answer is
 *   logged with what `fetch` threw as `err`, scrubbed by the runner's log like every line.
 */

/** Why the cell could not be used for a call: no answer, one nothing can act on, or a refusal. */
export class CellUnreachable extends Schema.TaggedError<CellUnreachable>()('CellUnreachable', {
  problem: Schema.String,
  /**
   * The cell read the call and refused it (400, 413): the same call is answered the same, so it is
   * never sent again. False for every other failure (401, 503, a status the route does not
   * declare, the network, a timeout, an answer the protocol's reader refuses), which may pass.
   */
  refused: Schema.Boolean,
  /** What `fetch` threw, for a call that got no answer: logged as `err`. */
  cause: Schema.optional(Schema.Defect()),
  /**
   * The cell answered (a 2xx) and the protocol's reader refused the answer: it would refuse the
   * same answer every time, so the call is not made again as if the cell were away. Absent for
   * every other failure.
   */
  unreadable: Schema.optionalKey(Schema.Boolean),
  /**
   * With `unreadable`, the field the reader's reason named, as a field's path (`fieldOfReason`):
   * never what it held.
   */
  field: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    return this.problem;
  }
}

/** The cell holds a long poll for `WORK_POLL_SECONDS`: the runner waits a little longer. */
export const WORK_CALL_TIMEOUT = Duration.seconds(WORK_POLL_SECONDS + 10);
/** Every other call is short. */
export const CELL_CALL_TIMEOUT = Duration.seconds(30);

/**
 * The most of an answer read but a claim's: the work, a renewal and a record's answer are small.
 * A claim's is read up to `SESSION_CLAIM_MAX_BYTES`.
 */
const ANSWER_MAX_BYTES = 1024 * 1024;

export type CellApi = {
  /** The runner's long poll: its next work, or null when none came within the cell's hold. */
  work(query: WorkQuery): Effect.Effect<RunnerWork | null, CellUnreachable>;
  claim(
    sessionId: string,
    call: LeaseCall,
  ): Effect.Effect<SessionClaim | 'taken' | 'ended', CellUnreachable>;
  renew(sessionId: string, call: LeaseCall): Effect.Effect<Renewal | 'lost', CellUnreachable>;
  update(sessionId: string, call: UpdateCall): Effect.Effect<'applied' | 'lost', CellUnreachable>;
  batch(sessionId: string, call: BatchCall): Effect.Effect<RecordAnswer | 'lost', CellUnreachable>;
  seal(sessionId: string, call: SealCall): Effect.Effect<RecordAnswer | 'lost', CellUnreachable>;
  release(sessionId: string, call: LeaseCall): Effect.Effect<'released' | 'lost', CellUnreachable>;
  /**
   * Gives up a claim the runner could not read, saying why: the cell ends the session. `unknown`:
   * the cell has no such route (404, 405), being older than the call, so it was told nothing.
   */
  giveUp(
    sessionId: string,
    call: GiveUpCall,
  ): Effect.Effect<'given-up' | 'lost' | 'unknown', CellUnreachable>;
};

export type CellApiOptions = {
  /** The cell's origin: `https://…`, or `http://127.0.0.1:<port>` in a test. */
  readonly apiUrl: string;
  /** The pool's token. Never logged. */
  readonly token: string;
  /** The runner's log: every way a call fails is a warning. */
  readonly log: Log;
};

/** The route a line names, never a session. */
type Route = 'work' | 'claim' | 'renew' | 'update' | 'batch' | 'seal' | 'release' | 'give-up';

/** What came back: a status and the body's JSON, or `undefined` for none or one that is no JSON. */
type Answered = { readonly status: number; readonly body: unknown };

/** The long poll's query as the contract types it: `workQueryParams`, with its fields named. */
function wireQuery(query: WorkQuery): {
  runnerId: string;
  slots: string;
  harnesses: string;
  takeovers?: string;
} {
  const wire = {
    runnerId: query.runnerId,
    slots: String(query.slots),
    harnesses: query.harnesses.join(','),
  };
  return query.takeovers ? { ...wire, takeovers: '1' } : wire;
}

const isCellUnreachable = Schema.is(CellUnreachable);

/** The fixed words for why a call failed, from the error `fetch` or the client threw. */
function causeOf(error: unknown): string {
  if (isCellUnreachable(error)) return error.problem;
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timed out';
    if (error instanceof SyntaxError) return 'answer not JSON';
    const inner = error.cause;
    if (inner instanceof Error && /redirect/i.test(inner.message)) return 'refused a redirect';
  }
  return 'no connection';
}

/** What a stream reader hands back: the end, or a chunk. */
type Chunk = { done: true; value?: undefined } | { done: false; value: Uint8Array };

function isChunk(value: unknown): value is Chunk {
  if (typeof value !== 'object' || value === null || !('done' in value)) return false;
  return value.done === true || ('value' in value && value.value instanceof Uint8Array);
}

/** `fetch`, with the body read up to `maxBytes` and handed back whole. */
const cappedFetch =
  (maxBytes: number) =>
  async (request: Request): Promise<Response> => {
    // @effect-diagnostics-next-line globalFetch:off - `openapi-fetch` takes a `fetch`; this one caps the body
    const response = await fetch(request);
    if (response.body === null || response.status === 204) {
      return new Response(null, { status: response.status, headers: response.headers });
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next: unknown = await reader.read();
      if (!isChunk(next)) {
        throw new CellUnreachable({ problem: 'answer unreadable', refused: false });
      }
      if (next.done) break;
      const value = next.value;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new CellUnreachable({ problem: 'answer too large', refused: false });
      }
      chunks.push(value);
    }
    return new Response(Buffer.concat(chunks), {
      status: response.status,
      headers: response.headers,
    });
  };

export function makeCellApi(options: CellApiOptions): CellApi {
  const client = createClient<paths>({
    baseUrl: options.apiUrl,
    fetch: cappedFetch(ANSWER_MAX_BYTES),
    redirect: 'error',
    headers: { authorization: `Bearer ${options.token}`, accept: 'application/json' },
  });

  /** Sends one call, answers its status and JSON, or says why the cell is unreachable. */
  const send = (
    route: Route,
    timeout: Duration.Duration,
    make: (signal: AbortSignal) => Promise<{ response: Response; data?: unknown; error?: unknown }>,
  ): Effect.Effect<Answered, CellUnreachable> =>
    Effect.tryPromise({
      // Aborted past its timeout, or once the fiber that made it is interrupted (a poll cut short
      // by the runner's stop, a renewal whose lease was lost), so no request outlives its caller.
      try: async (interrupted): Promise<Answered> => {
        const { response, data, error } = await make(
          AbortSignal.any([interrupted, AbortSignal.timeout(Duration.toMillis(timeout))]),
        );
        return { status: response.status, body: response.ok ? data : error };
      },
      catch: (error) =>
        new CellUnreachable({
          problem: `the cell did not answer ${route} (${causeOf(error)})`,
          refused: false,
          cause: error,
        }),
    }).pipe(
      Effect.tapError((unreachable) =>
        options.log.warn(unreachable.problem, { err: unreachable.cause }),
      ),
    );

  const unreachable = (problem: string, refused = false): Effect.Effect<never, CellUnreachable> =>
    options.log
      .warn(problem)
      .pipe(Effect.andThen(Effect.fail(new CellUnreachable({ problem, refused }))));

  /** 400 and 413 are the runner's own call refused; any other status may pass. */
  const unexpected = (route: Route, status: number) =>
    unreachable(`the cell answered ${route} ${status}`, status === 400 || status === 413);

  /**
   * A 2xx body read again with the protocol's reader (`read`), or the cell unreachable with its
   * reason, marked `unreadable` with the field the reason names. A body that is none at all (an
   * empty 200, from a proxy that cut it, say) is no answer of the cell's: unreachable, and tried
   * again, as a body that is no JSON is.
   */
  const reading = <T>(
    route: Route,
    body: unknown,
    readBody: (body: unknown) => ReadResult<T>,
  ): Effect.Effect<T, CellUnreachable> => {
    if (body === undefined) return unreachable(`the cell did not answer ${route} (answer empty)`);
    const read = readBody(body);
    if (read.ok) return Effect.succeed(read.value);
    const problem = `the cell's answer to ${route} is unreadable (${safeReason(read.reason)})`;
    const field = fieldOfReason(read.reason);
    const failure =
      field === undefined
        ? new CellUnreachable({ problem, refused: false, unreadable: true })
        : new CellUnreachable({ problem, refused: false, unreadable: true, field });
    return options.log.warn(problem).pipe(Effect.andThen(Effect.fail(failure)));
  };

  const errorCode = (body: unknown): string | undefined =>
    typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
      ? body.error
      : undefined;

  const bearer = { redirect: 'error' as const };
  const pathOf = (sessionId: string) => ({ path: { sessionId } });

  return {
    work: Effect.fn('work')(function* (query: WorkQuery) {
      const answered = yield* send('work', WORK_CALL_TIMEOUT, (signal) =>
        client.GET('/api/runner/work', {
          params: { query: wireQuery(query) },
          signal,
          ...bearer,
        }),
      );
      if (answered.status === 204) return null;
      if (answered.status !== 200) return yield* unexpected('work', answered.status);
      return yield* reading('work', answered.body, readRunnerWork);
    }),

    claim: Effect.fn('claim')(function* (sessionId: string, call: LeaseCall) {
      const answered = yield* send('claim', CELL_CALL_TIMEOUT, (signal) =>
        client.POST('/api/runner/sessions/{sessionId}/claim', {
          params: pathOf(sessionId),
          body: call,
          signal,
          // A claim carries its session's whole start: an agent run's prompt and files among it.
          fetch: cappedFetch(SESSION_CLAIM_MAX_BYTES),
          ...bearer,
        }),
      );
      if (answered.status === 200) {
        return yield* reading('claim', answered.body, (body) => readSessionClaim(body, sessionId));
      }
      if (answered.status === 409 && errorCode(answered.body) === 'lease_taken') return 'taken';
      if (answered.status === 410) return 'ended';
      return yield* unexpected('claim', answered.status);
    }),

    renew: Effect.fn('renew')(function* (sessionId: string, call: LeaseCall) {
      const answered = yield* send('renew', CELL_CALL_TIMEOUT, (signal) =>
        client.POST('/api/runner/sessions/{sessionId}/renew', {
          params: pathOf(sessionId),
          body: call,
          signal,
          ...bearer,
        }),
      );
      if (answered.status === 200) return yield* reading('renew', answered.body, readRenewal);
      if (answered.status === 409 && errorCode(answered.body) === 'lease_lost') return 'lost';
      return yield* unexpected('renew', answered.status);
    }),

    update: Effect.fn('update')(function* (sessionId: string, call: UpdateCall) {
      const answered = yield* send('update', CELL_CALL_TIMEOUT, (signal) =>
        client.POST('/api/runner/sessions/{sessionId}/update', {
          params: pathOf(sessionId),
          body: call,
          signal,
          ...bearer,
        }),
      );
      if (answered.status === 204) return 'applied';
      if (answered.status === 409 && errorCode(answered.body) === 'lease_lost') return 'lost';
      return yield* unexpected('update', answered.status);
    }),

    batch: Effect.fn('batch')(function* (sessionId: string, call: BatchCall) {
      const answered = yield* send('batch', CELL_CALL_TIMEOUT, (signal) =>
        client.POST('/api/runner/sessions/{sessionId}/record/batches', {
          params: pathOf(sessionId),
          body: call,
          signal,
          ...bearer,
        }),
      );
      if (answered.status === 200) {
        return yield* reading('batch', answered.body, (body) => readRecordAnswer(body, sessionId));
      }
      if (answered.status === 409 && errorCode(answered.body) === 'lease_lost') return 'lost';
      return yield* unexpected('batch', answered.status);
    }),

    seal: Effect.fn('seal')(function* (sessionId: string, call: SealCall) {
      const answered = yield* send('seal', CELL_CALL_TIMEOUT, (signal) =>
        client.POST('/api/runner/sessions/{sessionId}/record/seal', {
          params: pathOf(sessionId),
          body: call,
          signal,
          ...bearer,
        }),
      );
      if (answered.status === 200) {
        return yield* reading('seal', answered.body, (body) => readRecordAnswer(body, sessionId));
      }
      if (answered.status === 409 && errorCode(answered.body) === 'lease_lost') return 'lost';
      return yield* unexpected('seal', answered.status);
    }),

    release: Effect.fn('release')(function* (sessionId: string, call: LeaseCall) {
      const answered = yield* send('release', CELL_CALL_TIMEOUT, (signal) =>
        client.POST('/api/runner/sessions/{sessionId}/release', {
          params: pathOf(sessionId),
          body: call,
          signal,
          ...bearer,
        }),
      );
      if (answered.status === 204) return 'released';
      if (answered.status === 409 && errorCode(answered.body) === 'lease_lost') return 'lost';
      return yield* unexpected('release', answered.status);
    }),

    giveUp: Effect.fn('giveUp')(function* (sessionId: string, call: GiveUpCall) {
      const answered = yield* send('give-up', CELL_CALL_TIMEOUT, (signal) =>
        client.POST('/api/runner/sessions/{sessionId}/give-up', {
          params: pathOf(sessionId),
          body: call,
          signal,
          ...bearer,
        }),
      );
      if (answered.status === 204) return 'given-up';
      if (answered.status === 409 && errorCode(answered.body) === 'lease_lost') return 'lost';
      // A cell deployed before the call has no route for it: told again, it answers the same.
      if (answered.status === 404 || answered.status === 405) return 'unknown';
      return yield* unexpected('give-up', answered.status);
    }),
  };
}
