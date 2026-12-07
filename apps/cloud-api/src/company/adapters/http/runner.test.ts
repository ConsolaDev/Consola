import { once } from 'node:events';
import { Agent, request } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { OpenAPIHono } from '@hono/zod-openapi';
import { WORK_POLL_SECONDS, workQueryParams } from '@consola/runner-protocol';
import type { RunnerWork } from '@consola/runner-protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { MemoryLog } from '@consola/logging/testing';
import type { PoolPorts, RunnerLeaseStore } from '../../application/ports.js';
import type { ClaimPorts } from '../../application/runnerClaims.js';
import { createPollWaits, registerRunnerRoutes } from './runner.js';
import type { PollWaits } from './runner.js';

// The long poll on its own, over a pool whose store is stood in for and the machine's timers
// faked: how long a poll is held, what wakes it, and what ends it (a copy that shuts down on a
// port, with the machine's timers). The routes' other answers are `runnerPoolApp.test.ts`'s, on
// the composed app.

const SECRET = 'sprocket-pool-runner-secret-0123456789abcdef';
const PATH = `/api/runner/work?${new URLSearchParams(
  workQueryParams({ runnerId: 'runner-a', slots: 1, harnesses: ['claude'], takeovers: false }),
).toString()}`;
const WORK: RunnerWork = { kind: 'start', sessionId: 's-1', lease: 0, takeover: false };
/** What a failing store throws: a database's error can quote what it was writing, a secret too. */
/** As Drizzle words a failed query: its parameters, a token among them, after its first line. */
const LEAKY = 'Failed query: update "runner_lease"\nparams: ghs_sprocketMadeUpToken0123456789';

let app: OpenAPIHono;
let waits: PollWaits;
let lines: MemoryLog;
/** What the store's next look for work answers: work, nothing, or a failure. */
let next: RunnerWork | null | 'fails';
let looks: number;

beforeEach(() => {
  vi.useFakeTimers();
  lines = memoryLog();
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
    // A session's routes meet a store that fails.
    claim: async () => {
      throw new Error(LEAKY);
    },
    heldBy: async () => {
      throw new Error(LEAKY);
    },
  } as unknown as RunnerLeaseStore;
  const sessions = {
    find: async (id: string) => ({ id, workspaceId: 'sprocket', status: 'starting' }),
  };
  const pool = {
    leases,
    sessions,
    clock: { nowSeconds: () => Math.floor(Date.now() / 1000) },
    settings: { leaseSeconds: 90, maxSessionsPerWorkspace: 5, startWaitSeconds: 900, sweepFrom: 0 },
    log: lines.log,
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

  it('answers 503 when a look fails, and logs the runner, the route and the cause', async () => {
    next = 'fails';
    const response = await poll();
    expect([response.status, await response.json()]).toEqual([503, { error: 'unavailable' }]);
    expect(lines.lines()).toEqual([
      expect.objectContaining({
        level: 'error',
        msg: expect.stringContaining('runner-a'),
        err: expect.objectContaining({ message: 'the database did not answer' }),
      }),
    ]);
  });

  it('ends a kept-alive connection with every 204 once the copy closes, so its server can close', async () => {
    // On a port, with the machine's own timers: a runner that asks again at once after every 204,
    // on one kept-alive connection, as `main.ts`'s `stop()` meets it.
    vi.useRealTimers();
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 }) as Server;
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    const closings: Array<string | undefined> = [];
    const pollOnce = () =>
      new Promise<void>((resolve, reject) => {
        const asked = request(
          {
            host: '127.0.0.1',
            port,
            path: PATH,
            agent,
            headers: { authorization: `Bearer ${SECRET}` },
          },
          (response) => {
            closings.push(response.headers.connection);
            response.resume();
            response.on('end', () => resolve());
          },
        );
        asked.on('error', reject);
        asked.end();
      });
    let polling = true;
    /** How the runner's asking ended: refused once nothing listens, or stopped by the test. */
    const runner = (async () => {
      while (polling) {
        try {
          await pollOnce();
        } catch {
          return 'refused';
        }
      }
      return 'stopped';
    })();
    let closed = false;
    try {
      await vi.waitFor(() => expect(looks).toBeGreaterThan(0), { timeout: 5000, interval: 10 });
      // As `stop()` does it: the held polls are answered, then the server stops listening.
      waits.closeAll();
      closed = await Promise.race([
        new Promise<boolean>((resolve) => server.close(() => resolve(true))),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3000)),
      ]);
    } finally {
      // A server that did not close is made to, so the test ends; one that did is left as it is.
      if (!closed) {
        polling = false;
        agent.destroy();
        server.closeAllConnections();
      }
    }
    expect(closed).toBe(true);
    // Its next ask found nothing listening; every answer it had ended its connection.
    expect(await runner).toBe('refused');
    agent.destroy();
    expect(closings.length).toBeGreaterThan(0);
    expect(closings.every((connection) => connection === 'close')).toBe(true);
  });
});

describe("a session's routes", () => {
  it('answer 503 unavailable when the store fails, and log the route, the session and the cause, never its parameters', async () => {
    const printed: string[] = [];
    for (const level of ['error', 'warn', 'log', 'info', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        printed.push(args.map(String).join(' '));
      });
    }
    try {
      for (const [call, body] of [
        ['claim', { runnerId: 'runner-a', lease: 0 }],
        [
          'update',
          {
            runnerId: 'runner-a',
            lease: 1,
            update: { type: 'session.update', sessionId: 's-1', status: 'running' },
          },
        ],
      ] as const) {
        const response = await app.request(`/api/runner/sessions/s-1/${call}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        expect([call, response.status, await response.json()]).toEqual([
          call,
          503,
          { error: 'unavailable' },
        ]);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
    } finally {
      vi.restoreAllMocks();
    }
    const said = lines.messages();
    expect(said).toHaveLength(2);
    expect(said[0]).toContain('claim');
    expect(said[1]).toContain('update');
    for (const line of said) expect(line).toContain('session s-1');
    expect(lines.text()).toContain('Failed query: update');
    for (const text of [lines.text(), ...printed]) expect(text).not.toContain('ghs_sprocket');
  });
});
