import type { OpenAPIHono } from '@hono/zod-openapi';
import {
  CONVERSATION_RECORD_BATCH_MAX_BYTES,
  readBatchCall,
  readGiveUpCall,
  readLeaseCall,
  readSealCall,
  readUpdateCall,
  readWorkQuery,
  SESSION_UPDATE_MAX_BYTES,
  WORK_POLL_SECONDS,
} from '@consola/runner-protocol';
import type { RecordAnswer, RunnerWork } from '@consola/runner-protocol';
import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { ClaimPorts } from '../../application/runnerClaims.js';
import { claimSession, renewSession } from '../../application/runnerClaims.js';
import {
  applyLeasedUpdate,
  giveUpClaim,
  lookForWork,
  receiveLeasedRecord,
  releaseLease,
} from '../../application/runnerPool.js';
import { oneLineOf } from '../../domain/oneLine.js';
import {
  getRunnerWork,
  postRunnerClaim,
  postRunnerGiveUp,
  postRunnerRecordBatch,
  postRunnerRecordSeal,
  postRunnerRelease,
  postRunnerRenew,
  postRunnerUpdate,
  RUNNER_PATH_PREFIX,
} from './runnerContract.js';
import { secretAdmission } from './secretAdmission.js';

/*
 * The shared pool's runner routes ("Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38): a runner's
 * long poll for work, and its calls about a session while it holds the session's lease. Each is
 * behind the pool's tokens, checked by the route's own middleware before anything else is read,
 * then held to a body limit, then read with the protocol's reader. Nothing here logs a token, a
 * body, a model key or a git token: a line says the route and the ids, and a reader's reason on
 * one line, cut.
 */

export { RUNNER_PATH_PREFIX };

/** Every route `registerRunnerRoutes` registers. */
export const RUNNER_ROUTES = [
  getRunnerWork,
  postRunnerClaim,
  postRunnerRenew,
  postRunnerUpdate,
  postRunnerRecordBatch,
  postRunnerRecordSeal,
  postRunnerRelease,
  postRunnerGiveUp,
];

/**
 * The most of a claim's, a renewal's, a seal's, a release's or a give-up's body the app reads, in
 * bytes.
 */
export const RUNNER_BODY_MAX_BYTES = 64 * 1024;

/**
 * The most of an update's body the app reads, in bytes: room for an agent run's report, which
 * alone can run past 80,000 characters.
 */
export const RUNNER_UPDATE_BODY_MAX_BYTES = SESSION_UPDATE_MAX_BYTES;

/** The most of a record's batch the app reads, in bytes: the largest batch, and its call around it. */
export const RUNNER_RECORD_BODY_MAX_BYTES = CONVERSATION_RECORD_BATCH_MAX_BYTES + 64 * 1024;

/** The longest a logged reason of a reader's runs: it quotes a field name the runner chose. */
const REASON_MAX = 200;

/** The longest a held poll waits before it looks again: other copies' changes reach it so. */
const LOOK_EVERY_MS = 1000;

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

/** A 204 once this copy shuts down (`PollWaits.closed`): the connection ends with it. */
const CLOSING = { ...NO_STORE, Connection: 'close' } as const;

/**
 * How this copy's held polls wait for a change: `wake` looks again at once, on every change this
 * copy makes (`PoolPorts.wake`); `waitForChange` resolves on the next wake, after `ms`, once
 * `signal` aborts, or once `closeAll` is called, whichever comes first; `closeAll` resolves every
 * wait and has every held poll, and every one after, answer 204 at once (the app is shutting
 * down), which `closed` says.
 */
export type PollWaits = {
  wake(): void;
  waitForChange(ms: number, signal: AbortSignal): Promise<void>;
  closeAll(): void;
  closed(): boolean;
};

/** This copy's `PollWaits`, in memory: another copy's changes reach its polls within a second. */
export function createPollWaits(): PollWaits {
  const waiting = new Set<() => void>();
  let closed = false;
  const wakeAll = () => {
    for (const resolve of [...waiting]) resolve();
  };
  return {
    wake: wakeAll,
    waitForChange(ms, signal) {
      if (closed || signal.aborted) return Promise.resolve();
      return new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', done);
          waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, ms);
        signal.addEventListener('abort', done, { once: true });
        waiting.add(done);
      });
    },
    closeAll() {
      closed = true;
      wakeAll();
    },
    closed: () => closed,
  };
}

/** What the runner's routes need. */
export type RunnerRouteDeps = {
  /** The pool's tokens, the current one first; null with no runner: nothing is admitted. */
  secrets: readonly string[] | null;
  /** The shared pool, with this copy's held polls; null with no runner configured. */
  pool: (ClaimPorts & { waits: PollWaits }) | null;
};

/**
 * The runner's routes, on `app`. With no pool (no runner configured) every call is 401, as with a
 * wrong token. They take no session and no `x-consola-workspace`: a runner is no person. A store
 * that fails is answered 503 `unavailable` and logged at `error` by the route and the ids, with
 * what it threw as `err`, which the logger scrubs of every secret the app holds.
 */
export function registerRunnerRoutes(app: OpenAPIHono, deps: RunnerRouteDeps): void {
  const { pool } = deps;
  const admits = secretAdmission(pool === null ? null : deps.secrets);
  const admitted: MiddlewareHandler = async (c, next) => {
    if (!admits(c.req.header('authorization'))) {
      return c.json({ error: 'runner_refused' } as const, 401, {
        ...NO_STORE,
        'WWW-Authenticate': 'Bearer',
      });
    }
    await next();
  };
  const limited = (maxSize: number) =>
    bodyLimit({
      maxSize,
      onError: (c) => c.json({ error: 'too_large' } as const, 413, NO_STORE),
    });
  const leaseCall = [admitted, limited(RUNNER_BODY_MAX_BYTES)];

  /** Says, on one line and cut, why a reader refused what `route` was sent. */
  const refusedBecause = (route: string, reason: string) =>
    pool?.log.warn(`The pool refused a runner's ${route}: ${oneLineOf(reason, REASON_MAX)}`);
  /** Says that a store failed `route`, for `about`, with what it threw as `err`. */
  const failedOn = (route: string, about: string, error: unknown) =>
    pool?.log.error(`The pool could not answer a runner's ${route} for ${about}: a store failed.`, {
      err: error,
    });
  /** A session's id from a path, as a log line may hold it. */
  const named = (sessionId: string) => `session ${oneLineOf(sessionId, REASON_MAX)}`;

  const invalid = (c: Context) => c.json({ error: 'invalid_request' } as const, 400, NO_STORE);
  const unavailable = (c: Context) => c.json({ error: 'unavailable' } as const, 503, NO_STORE);
  const lost = (c: Context) => c.json({ error: 'lease_lost' } as const, 409, NO_STORE);

  // Each handler below first answers 503 with no pool: never reached, since with no pool nothing
  // is admitted, but it holds the handler to a pool it has.

  app.openapi({ ...getRunnerWork, middleware: [admitted] }, async (c) => {
    if (pool === null) return unavailable(c);
    // The contract checks the shape; the protocol holds the query to exactly what it is.
    const query = readWorkQuery(c.req.query());
    if (!query.ok) {
      refusedBecause('look for work', query.reason);
      return invalid(c);
    }
    const signal = c.req.raw.signal;
    const until = Date.now() + WORK_POLL_SECONDS * 1000;
    for (;;) {
      if (signal.aborted || pool.waits.closed()) break;
      let work: RunnerWork | null;
      try {
        work = await lookForWork(pool, query.value);
      } catch (error) {
        failedOn('look for work', `runner ${query.value.runnerId}`, error);
        return unavailable(c);
      }
      if (work !== null) return c.json(work, 200, NO_STORE);
      const left = until - Date.now();
      if (left <= 0) break;
      await pool.waits.waitForChange(Math.min(LOOK_EVERY_MS, left), signal);
    }
    // A copy that shuts down ends the connection with its 204, or a runner that asks again at once
    // on a kept-alive connection would hold the server open for good.
    return c.body(null, 204, pool.waits.closed() ? CLOSING : NO_STORE);
  });

  app.openapi({ ...postRunnerClaim, middleware: leaseCall }, async (c) => {
    if (pool === null) return unavailable(c);
    const { sessionId } = c.req.valid('param');
    const call = readLeaseCall(c.req.valid('json'));
    if (!call.ok) {
      refusedBecause('claim', call.reason);
      return invalid(c);
    }
    try {
      const answer = await claimSession(pool, sessionId, call.value);
      switch (answer.kind) {
        case 'claimed':
          return c.json(answer.claim, 200, NO_STORE);
        case 'taken':
          return c.json({ error: 'lease_taken' } as const, 409, NO_STORE);
        case 'ended':
          return c.json({ error: 'session_ended' } as const, 410, NO_STORE);
        case 'unavailable':
          return unavailable(c);
      }
    } catch (error) {
      failedOn('claim', named(sessionId), error);
      return unavailable(c);
    }
  });

  app.openapi({ ...postRunnerRenew, middleware: leaseCall }, async (c) => {
    if (pool === null) return unavailable(c);
    const { sessionId } = c.req.valid('param');
    const call = readLeaseCall(c.req.valid('json'));
    if (!call.ok) {
      refusedBecause('renewal', call.reason);
      return invalid(c);
    }
    try {
      const answer = await renewSession(pool, sessionId, call.value);
      if (answer.kind === 'lost') return lost(c);
      return c.json(answer.renewal, 200, NO_STORE);
    } catch (error) {
      failedOn('renewal', named(sessionId), error);
      return unavailable(c);
    }
  });

  app.openapi(
    { ...postRunnerUpdate, middleware: [admitted, limited(RUNNER_UPDATE_BODY_MAX_BYTES)] },
    async (c) => {
      if (pool === null) return unavailable(c);
      const { sessionId } = c.req.valid('param');
      const call = readUpdateCall(c.req.valid('json'), sessionId);
      if (!call.ok) {
        refusedBecause('update', call.reason);
        return invalid(c);
      }
      try {
        if ((await applyLeasedUpdate(pool, sessionId, call.value)) === 'lost') return lost(c);
        return c.body(null, 204, NO_STORE);
      } catch (error) {
        failedOn('update', named(sessionId), error);
        return unavailable(c);
      }
    },
  );

  /** What a batch's or a seal's answer is: the cell's answer, lost, or nothing kept (send again). */
  const recordAnswered = (c: Context, answer: RecordAnswer | 'lost' | null) => {
    if (answer === 'lost') return lost(c);
    if (answer === null) return unavailable(c);
    return c.json(answer, 200, NO_STORE);
  };

  app.openapi(
    {
      ...postRunnerRecordBatch,
      middleware: [admitted, limited(RUNNER_RECORD_BODY_MAX_BYTES)],
    },
    async (c) => {
      if (pool === null) return unavailable(c);
      const { sessionId } = c.req.valid('param');
      const call = readBatchCall(c.req.valid('json'), sessionId);
      if (!call.ok) {
        refusedBecause('record batch', call.reason);
        return invalid(c);
      }
      try {
        return recordAnswered(c, await receiveLeasedRecord(pool, sessionId, call.value));
      } catch (error) {
        failedOn('record batch', named(sessionId), error);
        return unavailable(c);
      }
    },
  );

  app.openapi({ ...postRunnerRecordSeal, middleware: leaseCall }, async (c) => {
    if (pool === null) return unavailable(c);
    const { sessionId } = c.req.valid('param');
    const call = readSealCall(c.req.valid('json'), sessionId);
    if (!call.ok) {
      refusedBecause('record seal', call.reason);
      return invalid(c);
    }
    try {
      return recordAnswered(c, await receiveLeasedRecord(pool, sessionId, call.value));
    } catch (error) {
      failedOn('record seal', named(sessionId), error);
      return unavailable(c);
    }
  });

  app.openapi({ ...postRunnerRelease, middleware: leaseCall }, async (c) => {
    if (pool === null) return unavailable(c);
    const { sessionId } = c.req.valid('param');
    const call = readLeaseCall(c.req.valid('json'));
    if (!call.ok) {
      refusedBecause('release', call.reason);
      return invalid(c);
    }
    try {
      if ((await releaseLease(pool, sessionId, call.value)) === 'lost') return lost(c);
      return c.body(null, 204, NO_STORE);
    } catch (error) {
      failedOn('release', named(sessionId), error);
      return unavailable(c);
    }
  });

  app.openapi({ ...postRunnerGiveUp, middleware: leaseCall }, async (c) => {
    if (pool === null) return unavailable(c);
    const { sessionId } = c.req.valid('param');
    const call = readGiveUpCall(c.req.valid('json'));
    if (!call.ok) {
      refusedBecause('give-up', call.reason);
      return invalid(c);
    }
    try {
      const given = await giveUpClaim(pool, sessionId, call.value);
      if (given === 'lost') return lost(c);
      // A takeover's: refused, as a call the app reads and answers the same every time.
      if (given === 'refused') return invalid(c);
      return c.body(null, 204, NO_STORE);
    } catch (error) {
      failedOn('give-up', named(sessionId), error);
      return unavailable(c);
    }
  });
}
