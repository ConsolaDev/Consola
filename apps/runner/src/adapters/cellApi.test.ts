// @effect-diagnostics nodeBuiltinImport:off - The test's cell listens on a port of this machine.
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  AGENT_RUN_FILES_MAX_BYTES,
  AGENT_RUN_PROMPT_MAX,
  GIT_TOKEN_MAX,
  SESSION_CLAIM_MAX_BYTES,
  workQueryParams,
} from '@consola/runner-protocol';
import type {
  BatchCall,
  LeaseCall,
  SealCall,
  UpdateCall,
  WorkQuery,
} from '@consola/runner-protocol';
import { memoryLog } from '@consola/logging/testing';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { effectLog } from '../core/log.ts';
import { SAFE_REASON_MAX } from '../core/runnerDecisions.ts';
import { CellUnreachable, CELL_CALL_TIMEOUT, makeCellApi, WORK_CALL_TIMEOUT } from './cellApi.ts';
import type { CellApi } from './cellApi.ts';
import { madeUpGitToken } from '../testing/gitTokens.ts';

/**
 * The runner's client of cloud-api's runner routes, against a stand-in cell on loopback: each
 * call's method, path, query, bearer and body, what each status means, and that a token is in no
 * line it logs.
 */

const TOKEN = 'pool-token-sprocket-0123456789abcdef';
const SESSION = 'session-1';
const LEASE: LeaseCall = { runnerId: 'runner-sprocket-1', lease: 3 };

type Seen = { method: string; url: string; authorization: string | undefined; body: string };
type Answer = {
  status: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string>;
  /** Never answers: the request stays open until the runner gives it up. */
  hold?: boolean;
};

type Cell = {
  readonly url: string;
  readonly seen: Seen[];
  answer: (request: Seen) => Answer;
  /** How many held requests the runner closed. */
  closed: number;
};

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((done) => {
          server.closeAllConnections();
          server.close(() => done());
        }),
    ),
  );
});

async function startCell(
  answer: (request: Seen) => Answer = () => ({ status: 204 }),
): Promise<Cell> {
  const cell: Cell = { url: '', seen: [], answer, closed: 0 };
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const seen: Seen = {
        method: request.method ?? '',
        url: request.url ?? '',
        authorization: request.headers.authorization,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      cell.seen.push(seen);
      const reply = cell.answer(seen);
      if (reply.hold === true) {
        response.on('close', () => {
          cell.closed += 1;
        });
        return;
      }
      const text = reply.text ?? (reply.json === undefined ? '' : JSON.stringify(reply.json));
      const headers = { ...reply.headers } satisfies Record<string, string | undefined>;
      if (reply.status !== 204 && text !== '') headers['content-type'] = 'application/json';
      response.writeHead(reply.status, headers);
      response.end(reply.status === 204 ? undefined : text);
    });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
  return Object.assign(cell, { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
}

/**
 * The client of `cell`, logging through the runner's real pipeline, scrubbed of the pool's token
 * as the runner's log is: `lines()` says what each line said, `logged` holds the lines whole.
 */
function setUp(cell: Cell) {
  const logged = memoryLog({ service: 'runner', secrets: () => [TOKEN] });
  const api = makeCellApi({ apiUrl: cell.url, token: TOKEN, log: effectLog(logged.log) });
  return { api, lines: () => logged.messages(), logged };
}

const run = <A>(effect: Effect.Effect<A, CellUnreachable>): Promise<A> => Effect.runPromise(effect);
const runExit = <A>(effect: Effect.Effect<A, CellUnreachable>) => Effect.runPromiseExit(effect);

/** What a call failed with, which must be a `CellUnreachable`. */
async function unreachable<A>(effect: Effect.Effect<A, CellUnreachable>): Promise<CellUnreachable> {
  const exit = await runExit(effect);
  if (!Exit.isFailure(exit)) throw new Error('expected the call to fail');
  const failure = exit.cause.reasons
    .map((reason) => (reason._tag === 'Fail' ? reason.error : undefined))
    .find((error) => error !== undefined);
  expect(failure).toBeInstanceOf(CellUnreachable);
  return failure as CellUnreachable;
}

const query: WorkQuery = {
  runnerId: 'runner-sprocket-1',
  slots: 2,
  harnesses: ['claude', 'codex'],
  takeovers: true,
};

const START = {
  type: 'session.start',
  sessionId: SESSION,
  workspaceId: 'workspace-sprocket',
  repository: 'sprocket/catalog-portal',
  harness: 'claude',
  passPublicKeyPem:
    '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAsprocket\n-----END PUBLIC KEY-----\n',
};
const CLAIM = {
  lease: 3,
  leaseExpiresAt: 1_800_000_090,
  start: START,
  modelKey: 'sk-ant-sprocket-model-key-0123456789',
  gitToken: { token: madeUpGitToken('claim'), expiresAt: 1_800_003_600 },
  takeover: null,
};
const RENEWAL = { leaseExpiresAt: 1_800_000_180, stop: false };
const ACK = { type: 'record.ack', sessionId: SESSION, sequence: 4 };

const update = {
  ...LEASE,
  sandboxId: 'sandbox-sprocket-1',
  update: { type: 'session.update', sessionId: SESSION, status: 'running' },
} as UpdateCall;
const batch = {
  ...LEASE,
  batch: {
    type: 'record.batch',
    sessionId: SESSION,
    sequence: 4,
    part: { events: [], appDocuments: [] },
  },
} as unknown as BatchCall;
const seal = {
  ...LEASE,
  seal: { type: 'record.seal', sessionId: SESSION, sequence: 5, end: { kind: 'completed' } },
} as unknown as SealCall;

describe('the timeouts', () => {
  it('the work poll outlasts the cell’s hold, and the other calls wait 30 s', () => {
    expect(Duration.toSeconds(WORK_CALL_TIMEOUT)).toBe(35);
    expect(Duration.toSeconds(CELL_CALL_TIMEOUT)).toBe(30);
  });
});

describe('the work poll', () => {
  it('asks with the runner’s query and the bearer, and reads a start', async () => {
    const work = { kind: 'start', sessionId: SESSION, lease: 3, takeover: false };
    const cell = await startCell(() => ({ status: 200, json: work }));
    const { api } = setUp(cell);
    expect(await run(api.work(query))).toEqual(work);
    const [seen] = cell.seen;
    expect(seen?.method).toBe('GET');
    const url = new URL(seen?.url ?? '', 'http://x');
    expect(url.pathname).toBe('/api/runner/work');
    expect(Object.fromEntries(url.searchParams)).toEqual(workQueryParams(query));
    expect(Object.fromEntries(url.searchParams)).toHaveProperty('takeovers', '1');
    expect(seen?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('leaves takeovers out when the runner takes none', async () => {
    const cell = await startCell(() => ({ status: 204 }));
    const { api } = setUp(cell);
    const without = { ...query, takeovers: false };
    await run(api.work(without));
    const url = new URL(cell.seen[0]?.url ?? '', 'http://x');
    expect(Object.fromEntries(url.searchParams)).toEqual(workQueryParams(without));
    expect(url.searchParams.has('takeovers')).toBe(false);
  });

  it('reads a stop', async () => {
    const work = { kind: 'stop', sessionId: SESSION, lease: 4 };
    const { api } = setUp(await startCell(() => ({ status: 200, json: work })));
    expect(await run(api.work(query))).toEqual(work);
  });

  it('is null work on 204', async () => {
    const { api } = setUp(await startCell(() => ({ status: 204 })));
    expect(await run(api.work(query))).toBeNull();
  });
});

describe('the calls about a session', () => {
  it('claim posts the lease call and reads the claim', async () => {
    const cell = await startCell(() => ({ status: 200, json: CLAIM }));
    const { api } = setUp(cell);
    const claim = await run(api.claim(SESSION, LEASE));
    expect(claim).toMatchObject({ lease: 3, modelKey: CLAIM.modelKey });
    const [seen] = cell.seen;
    expect(seen?.method).toBe('POST');
    expect(seen?.url).toBe(`/api/runner/sessions/${SESSION}/claim`);
    expect(seen?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(seen?.body ?? '')).toEqual(LEASE);
  });

  it('renew posts the lease call and reads the renewal', async () => {
    const cell = await startCell(() => ({ status: 200, json: RENEWAL }));
    const { api } = setUp(cell);
    expect(await run(api.renew(SESSION, LEASE))).toEqual(RENEWAL);
    expect(cell.seen[0]?.url).toBe(`/api/runner/sessions/${SESSION}/renew`);
    expect(JSON.parse(cell.seen[0]?.body ?? '')).toEqual(LEASE);
  });

  it('update posts its call and is applied on 204', async () => {
    const cell = await startCell(() => ({ status: 204 }));
    const { api } = setUp(cell);
    expect(await run(api.update(SESSION, update))).toBe('applied');
    expect(cell.seen[0]?.url).toBe(`/api/runner/sessions/${SESSION}/update`);
    expect(JSON.parse(cell.seen[0]?.body ?? '')).toEqual(update);
  });

  it('batch and seal post their calls and read the answer', async () => {
    const cell = await startCell(() => ({ status: 200, json: ACK }));
    const { api } = setUp(cell);
    expect(await run(api.batch(SESSION, batch))).toEqual(ACK);
    expect(await run(api.seal(SESSION, seal))).toEqual(ACK);
    expect(cell.seen.map((seen) => seen.url)).toEqual([
      `/api/runner/sessions/${SESSION}/record/batches`,
      `/api/runner/sessions/${SESSION}/record/seal`,
    ]);
    expect(JSON.parse(cell.seen[0]?.body ?? '')).toEqual(batch);
    expect(JSON.parse(cell.seen[1]?.body ?? '')).toEqual(seal);
  });

  it('batch reads a resend and a refusal as the answers they are', async () => {
    const answers = [
      { type: 'record.resend', sessionId: SESSION, sequence: 2 },
      { type: 'record.refused', sessionId: SESSION, sequence: 2, reason: 'the copy is sealed' },
    ];
    let at = 0;
    const { api } = setUp(await startCell(() => ({ status: 200, json: answers[at++] })));
    expect(await run(api.batch(SESSION, batch))).toEqual(answers[0]);
    expect(await run(api.batch(SESSION, batch))).toEqual(answers[1]);
  });

  it('release posts the lease call and is released on 204', async () => {
    const cell = await startCell(() => ({ status: 204 }));
    const { api } = setUp(cell);
    expect(await run(api.release(SESSION, LEASE))).toBe('released');
    expect(cell.seen[0]?.url).toBe(`/api/runner/sessions/${SESSION}/release`);
  });

  it('give-up posts its call and is given up on 204', async () => {
    const cell = await startCell(() => ({ status: 204 }));
    const { api } = setUp(cell);
    const call = { ...LEASE, reason: 'claim_unreadable', field: 'gitToken.token' } as const;
    expect(await run(api.giveUp(SESSION, call))).toBe('given-up');
    expect(cell.seen[0]?.url).toBe(`/api/runner/sessions/${SESSION}/give-up`);
    expect(JSON.parse(cell.seen[0]?.body ?? '')).toEqual(call);
  });

  it('puts a session id that holds / ? and # in one encoded path segment', async () => {
    const id = 'sprocket/a?b#c d%e';
    const cell = await startCell(() => ({ status: 204 }));
    const { api } = setUp(cell);
    await run(api.release(id, LEASE));
    const raw = cell.seen[0]?.url ?? '';
    expect(raw).toBe(`/api/runner/sessions/${encodeURIComponent(id)}/release`);
    const segments = raw.split('/');
    expect(segments).toHaveLength(6);
    expect(decodeURIComponent(segments[4] ?? '')).toBe(id);
  });
});

describe('what each status means', () => {
  const taken = { error: 'lease_taken' };
  const lostBody = { error: 'lease_lost' };

  it.each([
    ['claim, 409 lease_taken', 409, taken, 'taken'],
    ['claim, 410', 410, { error: 'session_ended' }, 'ended'],
  ])('%s', async (_name, status, json, expected) => {
    const { api } = setUp(await startCell(() => ({ status, json })));
    expect(await run(api.claim(SESSION, LEASE))).toBe(expected);
  });

  it('reads 409 lease_lost as lost on every call that holds a lease', async () => {
    const { api } = setUp(await startCell(() => ({ status: 409, json: lostBody })));
    expect(await run(api.renew(SESSION, LEASE))).toBe('lost');
    expect(await run(api.update(SESSION, update))).toBe('lost');
    expect(await run(api.batch(SESSION, batch))).toBe('lost');
    expect(await run(api.seal(SESSION, seal))).toBe('lost');
    expect(await run(api.release(SESSION, LEASE))).toBe('lost');
    expect(await run(api.giveUp(SESSION, { ...LEASE, reason: 'claim_unreadable' }))).toBe('lost');
  });

  it('is unreachable on 401, 400, 413, 503 and a status the route does not declare', async () => {
    for (const status of [400, 401, 413, 500, 503, 404, 418]) {
      const cell = await startCell(() => ({ status, json: { error: 'unavailable' } }));
      const { api, lines } = setUp(cell);
      await unreachable(api.work(query));
      await unreachable(api.claim(SESSION, LEASE));
      await unreachable(api.renew(SESSION, LEASE));
      await unreachable(api.update(SESSION, update));
      await unreachable(api.release(SESSION, LEASE));
      expect(lines().length).toBeGreaterThanOrEqual(5);
      for (const line of lines()) expect(line).toContain(String(status));
    }
  });

  it('is refused on 400 and 413 alone, on every call: sending it again is answered the same', async () => {
    for (const status of [400, 413, 401, 404, 418, 500, 503]) {
      const { api } = setUp(
        await startCell(() => ({ status, json: { error: 'invalid_request' } })),
      );
      const calls: Array<Effect.Effect<unknown, CellUnreachable>> = [
        api.work(query),
        api.claim(SESSION, LEASE),
        api.renew(SESSION, LEASE),
        api.update(SESSION, update),
        api.batch(SESSION, batch),
        api.seal(SESSION, seal),
        api.release(SESSION, LEASE),
      ];
      // A give-up answered 404 is a cell older than the call (below).
      if (status !== 404) calls.push(api.giveUp(SESSION, { ...LEASE, reason: 'claim_unreadable' }));
      for (const call of calls) {
        const failure = await unreachable(call);
        expect(failure.refused).toBe(status === 400 || status === 413);
        // Only a 2xx the reader refuses is unreadable.
        expect(failure.unreadable).toBeUndefined();
      }
    }
  });

  it('reads a give-up answered 404 or 405 as a cell that does not know the call, logging nothing', async () => {
    for (const status of [404, 405]) {
      const { api, lines } = setUp(
        await startCell(() => ({ status, json: { error: 'not_found' } })),
      );
      const call = { ...LEASE, reason: 'claim_unreadable', field: 'gitToken.token' } as const;
      expect(await run(api.giveUp(SESSION, call))).toBe('unknown');
      expect(lines()).toEqual([]);
      // Every other call keeps its rule: the cell is away.
      await unreachable(api.release(SESSION, LEASE));
    }
  });

  it('is unreachable on a 409 a route does not declare, 410 on update and a 204 on claim', async () => {
    const wrongCode = setUp(
      await startCell(() => ({ status: 409, json: { error: 'lease_lost' } })),
    );
    await unreachable(wrongCode.api.claim(SESSION, LEASE));
    const taken = setUp(await startCell(() => ({ status: 409, json: { error: 'lease_taken' } })));
    await unreachable(taken.api.renew(SESSION, LEASE));
    await unreachable(taken.api.release(SESSION, LEASE));
    const gone = setUp(await startCell(() => ({ status: 410, json: { error: 'session_ended' } })));
    await unreachable(gone.api.update(SESSION, update));
    const empty = setUp(await startCell(() => ({ status: 204 })));
    await unreachable(empty.api.claim(SESSION, LEASE));
    expect((await unreachable(empty.api.renew(SESSION, LEASE))).refused).toBe(false);
    expect((await unreachable(gone.api.update(SESSION, update))).refused).toBe(false);
  });

  it('is unreachable when the cell does not answer, or answers a redirect, logging what fetch threw as a warning', async () => {
    const closed = await startCell();
    const { api, lines, logged } = setUp(closed);
    for (const server of servers.splice(0)) {
      await new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      });
    }
    expect((await unreachable(api.work(query))).refused).toBe(false);
    expect(lines()).toEqual(['the cell did not answer work (no connection)']);
    expect(logged.lines()[0]).toMatchObject({
      level: 'warn',
      err: { type: 'TypeError', message: expect.any(String) },
    });

    const target = await startCell(() => ({ status: 200, json: RENEWAL }));
    const redirecting = await startCell(() => ({
      status: 307,
      headers: { location: `${target.url}/api/runner/sessions/${SESSION}/renew` },
    }));
    const second = setUp(redirecting);
    expect((await unreachable(second.api.renew(SESSION, LEASE))).refused).toBe(false);
    expect(second.lines()).toEqual(['the cell did not answer renew (refused a redirect)']);
    expect(target.seen).toEqual([]);
  });
});

describe('a call cut short', () => {
  it('aborts its request when its fiber is interrupted, as a held poll is at the runner’s stop', async () => {
    const cell = await startCell(() => ({ status: 200, hold: true }));
    const { api } = setUp(cell);
    /** Looks every 10 ms, for 10 s at most, until `check` holds. */
    const waitFor = (check: () => boolean) =>
      Effect.gen(function* () {
        for (let looks = 0; looks < 1000 && !check(); looks += 1) {
          yield* Effect.sleep(Duration.millis(10));
        }
      });
    await Effect.runPromise(
      Effect.gen(function* () {
        const poll = yield* Effect.forkChild(api.work(query));
        yield* waitFor(() => cell.seen.length === 1);
        expect(cell.seen).toHaveLength(1);
        yield* Fiber.interrupt(poll);
        yield* waitFor(() => cell.closed === 1);
      }),
    );
    // Without the interrupt's signal the request would stay open for the poll's 35 s.
    expect(cell.closed).toBe(1);
  }, 20_000);
});

describe('what the cell answers', () => {
  it('is unreachable on a body its reader refuses, logging the reader’s reason', async () => {
    const cases: Array<
      [string, unknown, (api: CellApi) => Effect.Effect<unknown, CellUnreachable>]
    > = [
      ['work', { kind: 'go', sessionId: SESSION, lease: 1 }, (api) => api.work(query)],
      ['claim', { ...CLAIM, lease: -1 }, (api) => api.claim(SESSION, LEASE)],
      ['renew', { leaseExpiresAt: 'soon', stop: false }, (api) => api.renew(SESSION, LEASE)],
      [
        'batch',
        { type: 'record.ack', sessionId: 'other', sequence: 1 },
        (api) => api.batch(SESSION, batch),
      ],
      ['seal', { type: 'nope' }, (api) => api.seal(SESSION, seal)],
    ];
    for (const [route, json, call] of cases) {
      const { api, lines, logged } = setUp(await startCell(() => ({ status: 200, json })));
      // The cell took the call; its answer is what the runner cannot read, and would not be.
      const failure = await unreachable(call(api));
      expect(failure.refused).toBe(false);
      expect(failure.unreadable).toBe(true);
      expect(lines()).toHaveLength(1);
      expect(lines()[0]).toContain(route);
      expect(logged.lines()[0]?.level).toBe('warn');
    }
  });

  it("names the field a claim's reader refused, and never its value", async () => {
    const token = `${CLAIM.gitToken.token}${'x'.repeat(GIT_TOKEN_MAX)}`;
    const json = { ...CLAIM, gitToken: { ...CLAIM.gitToken, token } };
    const { api, lines } = setUp(await startCell(() => ({ status: 200, json })));
    const failure = await unreachable(api.claim(SESSION, LEASE));
    expect(failure).toMatchObject({ unreadable: true, field: 'gitToken.token', refused: false });
    expect(lines().join('\n')).toContain('`gitToken.token`');
    expect(lines().join('\n')).not.toContain(CLAIM.gitToken.token.slice(0, 24));
    // A reason that names no field gives none.
    const bare = setUp(await startCell(() => ({ status: 200, json: [] })));
    expect(await unreachable(bare.api.claim(SESSION, LEASE))).toMatchObject({ unreadable: true });
    expect((await unreachable(bare.api.claim(SESSION, LEASE))).field).toBeUndefined();
  });

  it('is unreachable, never unreadable, on an empty 200: no answer of the cell’s, so tried again', async () => {
    const { api, lines } = setUp(await startCell(() => ({ status: 200, text: '' })));
    const calls: Array<[string, Effect.Effect<unknown, CellUnreachable>]> = [
      ['work', api.work(query)],
      ['claim', api.claim(SESSION, LEASE)],
      ['renew', api.renew(SESSION, LEASE)],
      ['batch', api.batch(SESSION, batch)],
      ['seal', api.seal(SESSION, seal)],
    ];
    for (const [route, call] of calls) {
      const failure = await unreachable(call);
      expect(failure).toMatchObject({ refused: false });
      // A claim's would otherwise be given up, and its session ended `claim_unreadable`.
      expect(failure.unreadable).toBeUndefined();
      expect(lines().at(-1)).toBe(`the cell did not answer ${route} (answer empty)`);
    }
    expect(lines()).toHaveLength(calls.length);
  });

  it('is unreachable on a body that is not JSON or is too large', async () => {
    const notJson = setUp(await startCell(() => ({ status: 200, text: '<html>' })));
    expect((await unreachable(notJson.api.renew(SESSION, LEASE))).refused).toBe(false);
    expect(notJson.lines()).toEqual(['the cell did not answer renew (answer not JSON)']);
    const huge = setUp(
      await startCell(() => ({
        status: 200,
        json: { ...RENEWAL, filler: 'x'.repeat(2 * 1024 * 1024) },
      })),
    );
    expect((await unreachable(huge.api.renew(SESSION, LEASE))).refused).toBe(false);
    expect(huge.lines()).toEqual(['the cell did not answer renew (answer too large)']);
  });

  it('reads a claim past 1 MiB whole: its start carries an agent run’s prompt and files', async () => {
    const agentRun = {
      agent: 'orchestrator',
      prompt: 'p'.repeat(AGENT_RUN_PROMPT_MAX),
      agents: [],
      files: [{ path: 'factory.yml', content: 'f'.repeat(AGENT_RUN_FILES_MAX_BYTES) }],
    };
    const json = { ...CLAIM, start: { ...START, agentRun } };
    expect(Buffer.byteLength(JSON.stringify(json))).toBeGreaterThan(1024 * 1024 + 256 * 1024);
    const { api, lines } = setUp(await startCell(() => ({ status: 200, json })));
    const claim = await run(api.claim(SESSION, LEASE));
    expect(claim).toEqual(json);
    expect(lines()).toEqual([]);
  });

  it('is unreachable on a claim past the protocol’s bound, as on any answer too large', async () => {
    const json = { ...CLAIM, filler: 'x'.repeat(SESSION_CLAIM_MAX_BYTES) };
    const { api, lines } = setUp(await startCell(() => ({ status: 200, json })));
    expect((await unreachable(api.claim(SESSION, LEASE))).refused).toBe(false);
    expect(lines()).toEqual(['the cell did not answer claim (answer too large)']);
  });

  it('logs a refusal reason on one line, within the cap', async () => {
    const key = `bad\nkey${'x'.repeat(500)}`;
    const cell = await startCell(() => ({ status: 200, json: { ...RENEWAL, [key]: 1 } }));
    const { api, lines } = setUp(cell);
    await unreachable(api.renew(SESSION, LEASE));
    expect(lines()).toHaveLength(1);
    const [line] = lines();
    expect(line).not.toMatch(/[\n\r]/);
    expect(line).toContain('renew');
    expect(line?.includes('…')).toBe(true);
    expect((line ?? '').length).toBeLessThan(SAFE_REASON_MAX + 200);
  });
});

describe('the token', () => {
  it('is in no logged line, whatever the answer', async () => {
    const answers: Answer[] = [
      { status: 200, json: CLAIM },
      { status: 200, json: { ...CLAIM, lease: -1 } },
      { status: 200, text: `${TOKEN} not json` },
      { status: 401, json: { error: 'runner_refused' } },
      { status: 409, json: { error: 'lease_lost' } },
      { status: 410, json: { error: 'session_ended' } },
      { status: 413, text: TOKEN },
      { status: 503, json: { error: 'unavailable' } },
      { status: 500, text: TOKEN },
      { status: 204 },
    ];
    for (const answer of answers) {
      const cell = await startCell(() => answer);
      const { api, logged } = setUp(cell);
      await Effect.runPromiseExit(api.work(query));
      await Effect.runPromiseExit(api.claim(SESSION, LEASE));
      await Effect.runPromiseExit(api.renew(SESSION, LEASE));
      await Effect.runPromiseExit(api.update(SESSION, update));
      await Effect.runPromiseExit(api.batch(SESSION, batch));
      await Effect.runPromiseExit(api.seal(SESSION, seal));
      await Effect.runPromiseExit(api.release(SESSION, LEASE));
      // The whole of every line, fields and all: neither the body's key and token, which the
      // client never logs, nor the pool's token, which the log also scrubs.
      expect(logged.text()).not.toContain(TOKEN);
      expect(logged.text()).not.toContain(CLAIM.modelKey);
      expect(logged.text()).not.toContain(CLAIM.gitToken.token);
    }
    const nobody = setUp({
      url: 'http://127.0.0.1:1',
      seen: [],
      answer: () => ({ status: 204 }),
      closed: 0,
    });
    await Effect.runPromiseExit(nobody.api.work(query));
    expect(nobody.logged.lines()).toHaveLength(1);
    expect(nobody.logged.text()).not.toContain(TOKEN);
  });
});
