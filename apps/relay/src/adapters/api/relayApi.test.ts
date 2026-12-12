import { createServer } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import type { CallReport } from '../../application/ports.js';
import { RELAY_SECRET, startFakeApi } from '../../testing/fakeApi.js';
import type { FakeReach } from '../../testing/fakeApi.js';
import { createRelayApi } from './relayApi.js';

/**
 * The relay's client of the API's relay routes, against a stand-in on loopback that holds a report
 * to the API's own reader.
 */

const TOKEN = 'c3Byb2NrZXQtcnVuLWNhdGFsb2ctcG9ydGFsLTEuLi4';
const REACH: FakeReach = {
  sessionId: 'session-1',
  workspaceId: 'workspace-sprocket',
  factoryId: 'factory-catalog-portal',
  connectionId: 'connection-linear',
  url: 'https://mcp.sprocket.example/mcp',
  headers: { authorization: 'Bearer sk-sprocket-0123456789' },
  tools: ['list_issues', 'get_issue'],
};

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function setUp(secret = RELAY_SECRET) {
  const fake = await startFakeApi();
  closers.push(() => fake.close());
  fake.runs.set(TOKEN, { servers: new Map([['linear', REACH]]), ended: false });
  const logged = memoryLog();
  const api = createRelayApi({ apiUrl: fake.apiUrl, secret, log: logged.log });
  return { fake, api, logged };
}

const call = (overrides: Partial<CallReport> = {}): CallReport => ({
  workspaceId: 'workspace-sprocket',
  sessionId: 'session-1',
  connectionId: 'connection-linear',
  server: 'linear',
  tool: 'list_issues',
  startedAtMs: Date.parse('2026-11-29T09:00:00.123Z'),
  durationMs: 42,
  outcome: 'ok',
  refusal: null,
  responseBytes: 128,
  liveHash: 'b'.repeat(64),
  ...overrides,
});

describe('the API’s relay routes', () => {
  it('resolve a run’s token with the relay’s secret, and read the answer', async () => {
    const { fake, api } = await setUp();
    const before = Date.now();
    const answer = await api.resolve(TOKEN, 'linear');
    if (answer.kind !== 'resolved') throw new Error(`expected resolved, got ${answer.kind}`);
    const { untilMs, ...rest } = answer.answer;
    expect(rest).toEqual(REACH);
    expect(untilMs).toBeGreaterThanOrEqual(before + 59_000);
    expect(fake.asked).toEqual([{ token: TOKEN, server: 'linear' }]);
  });

  it('answer unknown for a 404, ended for a 410, and unavailable for anything else', async () => {
    const { fake, api, logged } = await setUp();
    expect(await api.resolve(TOKEN, 'sentry')).toEqual({ kind: 'unknown' });
    fake.runs.set(TOKEN, { servers: new Map(), ended: true });
    expect(await api.resolve(TOKEN, 'linear')).toEqual({ kind: 'ended' });
    for (const status of [400, 401, 500, 503]) {
      fake.failWith = status;
      expect(await api.resolve(TOKEN, 'linear')).toEqual({ kind: 'unavailable' });
    }
    // Said when it changes, by status, never with the token or the credential.
    expect(logged.text()).not.toContain(TOKEN);
    expect(logged.lines()).toMatchObject([
      { level: 'warn', msg: 'the API answered a resolve 400' },
      {
        level: 'error',
        msg: 'the API answered a resolve 401: its RELAY_SECRET and the relay’s differ',
      },
      { level: 'warn', msg: 'the API answered a resolve 500' },
      { level: 'warn', msg: 'the API answered a resolve 503' },
    ]);
  });

  it('read a resolve strictly, so a wrong answer reaches nothing', async () => {
    const { fake, api } = await setUp();
    const until = new Date(Date.now() + 60_000).toISOString();
    for (const body of [
      'not json',
      JSON.stringify({ ...REACH }),
      JSON.stringify({ ...REACH, until, more: true }),
      JSON.stringify({ ...REACH, until: 'tomorrow' }),
      JSON.stringify({ ...REACH, until, tools: [] }),
      JSON.stringify({ ...REACH, until, tools: [7] }),
      JSON.stringify({ ...REACH, until, headers: { host: 'elsewhere.example' } }),
      JSON.stringify({ ...REACH, until, headers: { authorization: 'a\r\nb' } }),
      JSON.stringify({ ...REACH, until, url: 7 }),
      JSON.stringify({ ...REACH, until, sessionId: '' }),
    ]) {
      fake.resolveBody = body;
      expect([body.slice(0, 30), await api.resolve(TOKEN, 'linear')]).toEqual([
        body.slice(0, 30),
        { kind: 'unavailable' },
      ]);
    }
  });

  it('answer unavailable for an API it cannot reach, or one that redirects, sending the secret nowhere else', async () => {
    let elsewhere = 0;
    const redirecting = createServer((request, response) => {
      if (request.url?.startsWith('/elsewhere')) elsewhere += 1;
      response.writeHead(307, { location: '/elsewhere' }).end();
    });
    await new Promise<void>((done) => redirecting.listen(0, '127.0.0.1', done));
    closers.push(
      () =>
        new Promise((done) => {
          redirecting.closeAllConnections();
          redirecting.close(() => done());
        }),
    );
    const address = redirecting.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const api = createRelayApi({
      apiUrl: `http://127.0.0.1:${address.port}`,
      secret: RELAY_SECRET,
      log: memoryLog().log,
    });
    expect(await api.resolve(TOKEN, 'linear')).toEqual({ kind: 'unavailable' });
    expect(await api.report([call()])).toBe('unavailable');
    expect(elsewhere).toBe(0);
    const logged = memoryLog({ service: 'relay', secrets: () => [RELAY_SECRET, TOKEN] });
    const nowhere = createRelayApi({
      apiUrl: 'http://127.0.0.1:1',
      secret: RELAY_SECRET,
      log: logged.log,
    });
    expect(await nowhere.resolve(TOKEN, 'linear')).toEqual({ kind: 'unavailable' });
    // Said once, with the failure as its cause, and neither the secret nor the token.
    expect(logged.lines()).toMatchObject([
      { level: 'warn', msg: 'the API did not answer a resolve', err: { type: 'TypeError' } },
    ]);
    expect(logged.text()).not.toContain(RELAY_SECRET);
    expect(logged.text()).not.toContain(TOKEN);
  });

  it('report calls with their start in ISO 8601 UTC, and say what became of the report', async () => {
    const { fake, api } = await setUp();
    expect(
      await api.report([
        call(),
        call({ tool: null, liveHash: null, outcome: 'refused', refusal: 'not_granted' }),
      ]),
    ).toBe('recorded');
    expect(fake.calls).toEqual([
      {
        workspaceId: 'workspace-sprocket',
        sessionId: 'session-1',
        connectionId: 'connection-linear',
        server: 'linear',
        tool: 'list_issues',
        startedAt: '2026-11-29T09:00:00.123Z',
        durationMs: 42,
        outcome: 'ok',
        refusal: null,
        responseBytes: 128,
        liveHash: 'b'.repeat(64),
      },
      expect.objectContaining({ tool: null, outcome: 'refused', refusal: 'not_granted' }),
    ]);
    fake.failWith = 400;
    expect(await api.report([call()])).toBe('refused');
    fake.failWith = 503;
    expect(await api.report([call()])).toBe('unavailable');
  });

  it('send nothing to the API without its secret', async () => {
    const { fake, api } = await setUp('a-different-secret-0123456789abcdefghijkl');
    expect(await api.resolve(TOKEN, 'linear')).toEqual({ kind: 'unavailable' });
    expect(await api.report([call()])).toBe('unavailable');
    expect(fake.refusedSecrets).toBe(2);
    expect(fake.asked).toEqual([]);
  });

  it('resolve session model and git credentials strictly via POST /api/relay/session/resolve', async () => {
    const { fake, api, logged } = await setUp();
    fake.sessions.set(TOKEN, {
      sessionId: 'session-1',
      workspaceId: 'workspace-sprocket',
      ended: false,
      model: { harness: 'claude', apiKey: 'sk-ant-sprocket-secret-key' },
      git: { repository: 'sprocket/catalog-portal', token: 'ghs_sprocket_git_token_1234' },
    });

    const modelAnswer = await api.resolveSession(TOKEN, 'model');
    expect(modelAnswer).toEqual({
      kind: 'resolved',
      answer: {
        target: 'model',
        sessionId: 'session-1',
        workspaceId: 'workspace-sprocket',
        harness: 'claude',
        apiKey: 'sk-ant-sprocket-secret-key',
        untilMs: expect.any(Number),
      },
    });

    const gitAnswer = await api.resolveSession(TOKEN, 'git');
    expect(gitAnswer).toEqual({
      kind: 'resolved',
      answer: {
        target: 'git',
        sessionId: 'session-1',
        workspaceId: 'workspace-sprocket',
        repository: 'sprocket/catalog-portal',
        token: 'ghs_sprocket_git_token_1234',
        expiresAtMs: expect.any(Number),
        untilMs: expect.any(Number),
      },
    });
    expect(fake.sessionAsked).toEqual([
      { token: TOKEN, target: 'model' },
      { token: TOKEN, target: 'git' },
    ]);

    // Accepts GitHub ISO timestamps without fractional seconds too.
    const until = new Date(Date.now() + 60_000).toISOString();
    fake.sessionResolveBody = JSON.stringify({
      target: 'git',
      sessionId: 'session-1',
      workspaceId: 'workspace-sprocket',
      repository: 'sprocket/catalog-portal',
      token: 'ghs_sprocket_git_token_1234',
      expiresAt: '2027-01-01T00:00:00Z',
      until,
    });
    expect((await api.resolveSession(TOKEN, 'git')).kind).toBe('resolved');

    // Rejects malformed / wrong-target payloads strictly.
    for (const badBody of [
      'not json',
      JSON.stringify({
        target: 'git',
        sessionId: 'session-1',
        workspaceId: 'workspace-sprocket',
        repository: 'sprocket/catalog-portal',
        token: 'ghs_x',
        expiresAt: until,
        until,
      }),
      JSON.stringify({
        target: 'model',
        sessionId: 'session-1',
        workspaceId: 'workspace-sprocket',
        harness: 'other',
        apiKey: 'sk-1',
        until,
      }),
      JSON.stringify({
        target: 'model',
        sessionId: 'session-1',
        workspaceId: 'workspace-sprocket',
        harness: 'claude',
        apiKey: 'bad key with spaces',
        until,
      }),
      JSON.stringify({
        target: 'model',
        sessionId: 'session-1',
        workspaceId: 'workspace-sprocket',
        harness: 'claude',
        apiKey: 'sk-1',
        until,
        extra: true,
      }),
    ]) {
      fake.sessionResolveBody = badBody;
      expect(await api.resolveSession(TOKEN, 'model')).toEqual({ kind: 'unavailable' });
    }
    fake.sessionResolveBody = undefined;

    // 404 -> unknown, 410 -> ended, 503 -> unavailable
    expect(await api.resolveSession('unknown-token', 'model')).toEqual({ kind: 'unknown' });
    fake.sessions.set(TOKEN, {
      sessionId: 'session-1',
      workspaceId: 'workspace-sprocket',
      ended: true,
    });
    expect(await api.resolveSession(TOKEN, 'model')).toEqual({ kind: 'ended' });
    fake.failWith = 503;
    expect(await api.resolveSession(TOKEN, 'model')).toEqual({ kind: 'unavailable' });
    expect(logged.text()).not.toContain('sk-ant-sprocket-secret-key');
    expect(logged.text()).not.toContain('ghs_sprocket_git_token_1234');
    expect(logged.text()).not.toContain(TOKEN);
  });
});
