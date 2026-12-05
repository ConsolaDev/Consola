import { OpenAPIHono } from '@hono/zod-openapi';
import { WORK_POLL_SECONDS, workQueryParams } from '@consola/runner-protocol';
import type { RunnerWork } from '@consola/runner-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PoolPorts, RunnerLeaseStore } from '../../application/ports.js';
import type { ClaimPorts } from '../../application/runnerClaims.js';
import { createPollWaits, registerRunnerRoutes } from './runner.js';
import type { PollWaits } from './runner.js';

// The long poll on its own, over a pool whose store is stood in for and the machine's timers
// faked: how long a poll is held, what wakes it, and what ends it. The routes' other answers are
// `runnerPoolApp.test.ts`'s, on the composed app.

const SECRET = 'sprocket-pool-runner-secret-0123456789abcdef';
const PATH = `/api/runner/work?${new URLSearchParams(
  workQueryParams({ runnerId: 'runner-a', slots: 1, harnesses: ['claude'], takeovers: false }),
).toString()}`;
const WORK: RunnerWork = { kind: 'start', sessionId: 's-1', lease: 0, takeover: false };

let app: OpenAPIHono;
let waits: PollWaits;
let lines: string[];
/** What the store's next look for work answers: work, nothing, or a failure. */
let next: RunnerWork | null | 'fails';
let looks: number;

beforeEach(() => {
  vi.useFakeTimers();
  lines = [];
  next = null;
  looks = 0;
  waits = createPollWaits();
  const leases = {
    noteRunner: async () => {},
    nextWork: async () => {
      looks += 1;
      if (next === 'fails') throw new Error('the database did not answer');
      return next;
    },
  } as unknown as RunnerLeaseStore;
  const pool = {
    leases,
    clock: { nowSeconds: () => Math.floor(Date.now() / 1000) },
    settings: { leaseSeconds: 90, maxSessionsPerWorkspace: 5, startWaitSeconds: 900, sweepFrom: 0 },
    report: (line: string) => lines.push(line),
    wake: () => waits.wake(),
  } as unknown as PoolPorts;
  app = new OpenAPIHono();
  registerRunnerRoutes(app, {
    secrets: [SECRET],
    pool: { ...(pool as ClaimPorts), waits },
  });
});

afterEach(() => {
  waits.closeAll();
  vi.useRealTimers();
});

const poll = async (signal?: AbortSignal): Promise<Response> =>
  app.request(PATH, { headers: { authorization: `Bearer ${SECRET}` }, signal });

/** Lets the poll's awaits run, the timers left where they are. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('the long poll', () => {
  it('answers work at once', async () => {
    next = WORK;
    const response = await poll();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(WORK);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it(`answers 204 once ${WORK_POLL_SECONDS} seconds passed with no work, looking at least every second`, async () => {
    let answered: Response | null = null;
    void poll().then((response) => {
      answered = response;
    });
    await vi.advanceTimersByTimeAsync((WORK_POLL_SECONDS - 1) * 1000);
    expect(answered).toBeNull();
    expect(looks).toBeGreaterThanOrEqual(WORK_POLL_SECONDS - 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(answered).not.toBeNull();
    expect((answered as Response | null)?.status).toBe(204);
    expect(await (answered as Response | null)?.text()).toBe('');
  });

  it('looks again at once when this copy wakes it', async () => {
    let answered: Response | null = null;
    void poll().then((response) => {
      answered = response;
    });
    await settle();
    expect(looks).toBe(1);
    next = WORK;
    waits.wake();
    await settle();
    expect(looks).toBe(2);
    expect((answered as Response | null)?.status).toBe(200);
  });

  it('stops looking once its client went away', async () => {
    const gone = new AbortController();
    let answered: Response | null = null;
    void poll(gone.signal).then((response) => {
      answered = response;
    });
    await settle();
    gone.abort();
    await settle();
    expect((answered as Response | null)?.status).toBe(204);
    const looked = looks;
    await vi.advanceTimersByTimeAsync(5000);
    expect(looks).toBe(looked);
  });

  it('answers every held poll 204 at once when the copy closes, and holds none after', async () => {
    const held: Array<Response | null> = [null, null];
    void poll().then((response) => {
      held[0] = response;
    });
    void poll().then((response) => {
      held[1] = response;
    });
    await settle();
    waits.closeAll();
    await settle();
    expect(held.map((response) => response?.status)).toEqual([204, 204]);
    const after = await poll();
    expect(after.status).toBe(204);
  });

  it('answers 503 when a look fails, and logs the runner and the route alone', async () => {
    next = 'fails';
    const response = await poll();
    expect([response.status, await response.json()]).toEqual([503, { error: 'unavailable' }]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('runner-a');
    expect(lines[0]).not.toContain('database');
  });
});
