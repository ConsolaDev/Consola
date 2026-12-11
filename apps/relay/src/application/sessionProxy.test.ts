import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { connect } from 'node:net';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import { SWEEP_EVERY_MS, relaySecrets, startRelay, systemClock } from '../compose.js';
import type { RunningRelay } from '../compose.js';
import type { RelayConfig } from '../config.js';
import { LIMITS } from '../domain/limits.js';
import { encodeBase64Utf8, gitBasicAuthHeader } from '../domain/sessionProxy.js';
import { RELAY_SECRET, startFakeApi } from '../testing/fakeApi.js';
import type { FakeApi } from '../testing/fakeApi.js';
import { fakeClock } from '../testing/fakeClock.js';
import { forgedRunToken, mintRunToken } from '../testing/runTokens.js';
import type { Clock, SessionResolveAnswer, SessionResolvePort } from './ports.js';
import { createSessionResolveCache } from './sessionResolveCache.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

const CLAUDE_TOKEN = mintRunToken(RELAY_SECRET, 'sprocket-session-claude-1');
const CODEX_TOKEN = mintRunToken(RELAY_SECRET, 'sprocket-session-codex-2');
const ANTHROPIC_KEY = 'sk-ant-sprocket-secret-9988776655';
const OPENAI_KEY = 'sk-proj-sprocket-secret-1122334455';
const GIT_TOKEN = 'ghs_sprocket_installation_secret_abcdef';
const GIT_BASIC = gitBasicAuthHeader(GIT_TOKEN);
const GIT_BASIC_B64 = encodeBase64Utf8(`x-access-token:${GIT_TOKEN}`);

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

type RecordedRequest = {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
};

async function startStubUpstream(
  handle: (request: IncomingMessage, response: ServerResponse, body: string) => void,
): Promise<{ origin: string; requests: RecordedRequest[] }> {
  const requests: RecordedRequest[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({
        method: request.method ?? '',
        url: request.url ?? '',
        headers: { ...request.headers },
        body,
      });
      handle(request, response, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { origin: `http://127.0.0.1:${address.port}`, requests };
}

function rawExchange(
  port: number,
  head: string,
  body: string,
  waitMs = 500,
): Promise<{ answer: string; ended: boolean }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1');
    let answer = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (ended: boolean) => {
      if (timer !== undefined) clearTimeout(timer);
      socket.destroy();
      resolve({ answer, ended });
    };
    socket.on('error', reject);
    socket.on('data', (chunk) => {
      answer += chunk.toString('latin1');
      if (timer === undefined && answer.includes('\r\n\r\n')) {
        timer = setTimeout(() => settle(false), waitMs);
      }
    });
    socket.on('end', () => settle(true));
    socket.write(`${head}\r\n\r\n${body}`);
  });
}

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`gave up waiting for ${what}`);
    await new Promise((later) => setTimeout(later, 5));
  }
}

describe('createSessionResolveCache', () => {
  it('caches model and git independently, coalesces asks, drops all on 410 with epoch guard, and holds every secret form', async () => {
    const clock = fakeClock(1_700_000_000_000);
    const endedHashes: string[] = [];
    let pendingModelResolve: ((answer: SessionResolveAnswer) => void) | undefined;
    let calls = 0;

    const port: SessionResolvePort = {
      async resolveSession(_token, target): Promise<SessionResolveAnswer> {
        calls += 1;
        if (pendingModelResolve !== undefined && target === 'model') {
          return new Promise<SessionResolveAnswer>((resolve) => {
            const release = pendingModelResolve;
            pendingModelResolve = undefined;
            if (release !== undefined) {
              // Hook lets test trigger 410 before this resolves.
              const orig = release;
              pendingModelResolve = resolve;
              orig({ kind: 'unavailable' });
            }
          });
        }
        if (target === 'model') {
          return {
            kind: 'resolved',
            answer: {
              target: 'model',
              sessionId: 'session-1',
              workspaceId: 'workspace-sprocket',
              harness: 'claude',
              apiKey: ANTHROPIC_KEY,
              untilMs: clock.now() + 120_000,
            },
          };
        }
        return {
          kind: 'resolved',
          answer: {
            target: 'git',
            sessionId: 'session-1',
            workspaceId: 'workspace-sprocket',
            repository: 'sprocket/catalog-portal',
            token: GIT_TOKEN,
            expiresAtMs: clock.now() + 45_000,
            untilMs: clock.now() + 120_000,
          },
        };
      },
    };

    const cache = createSessionResolveCache(port, clock, sha256, {
      onTokenEnded: (tokenHash) => endedHashes.push(tokenHash),
    });

    // Coalescing concurrent resolves
    const [m1, m2] = await Promise.all([
      cache.resolveSession(CLAUDE_TOKEN, 'model'),
      cache.resolveSession(CLAUDE_TOKEN, 'model'),
    ]);
    expect(m1.kind).toBe('resolved');
    expect(m2.kind).toBe('resolved');
    expect(calls).toBe(1);

    // Git resolves independently and caps TTL by expiresAtMs (45s < 60s)
    const g1 = await cache.resolveSession(CLAUDE_TOKEN, 'git');
    expect(g1.kind).toBe('resolved');
    expect(calls).toBe(2);

    // Held secrets include relay token, raw API key, raw git token, AND Basic base64 forms
    const held = cache.held();
    expect(held).toEqual(
      expect.arrayContaining([CLAUDE_TOKEN, ANTHROPIC_KEY, GIT_TOKEN, GIT_BASIC, GIT_BASIC_B64]),
    );

    // After 45s, git entry expires while model entry stays fresh (up to 60s)
    await clock.advance(45_000);
    expect((await cache.resolveSession(CLAUDE_TOKEN, 'model')).kind).toBe('resolved');
    expect(calls).toBe(2);
    expect((await cache.resolveSession(CLAUDE_TOKEN, 'git')).kind).toBe('resolved');
    expect(calls).toBe(3);

    // Racing ask started BEFORE a 410 ended settles as ended and keeps nothing
    let finishSlowModel: (answer: SessionResolveAnswer) => void = () => {};
    let mode: 'slow-model' | 'end-git' = 'slow-model';
    const racingPort: SessionResolvePort = {
      resolveSession(_token, target) {
        if (target === 'model' && mode === 'slow-model') {
          return new Promise<SessionResolveAnswer>((resolve) => {
            finishSlowModel = resolve;
          });
        }
        return Promise.resolve({ kind: 'ended' });
      },
    };
    const racingCache = createSessionResolveCache(racingPort, clock, sha256, {
      onTokenEnded: (tokenHash) => endedHashes.push(tokenHash),
    });
    const slowModel = racingCache.resolveSession(CLAUDE_TOKEN, 'model');
    mode = 'end-git';
    expect(await racingCache.resolveSession(CLAUDE_TOKEN, 'git')).toEqual({ kind: 'ended' });
    expect(endedHashes).toEqual([sha256(CLAUDE_TOKEN)]);
    finishSlowModel({
      kind: 'resolved',
      answer: {
        target: 'model',
        sessionId: 'session-1',
        workspaceId: 'workspace-sprocket',
        harness: 'claude',
        apiKey: ANTHROPIC_KEY,
        untilMs: clock.now() + 60_000,
      },
    });
    expect(await slowModel).toEqual({ kind: 'ended' });
    expect(racingCache.size).toBe(0);

    // Sweep clears expired entries and ended tokens
    await clock.advance(LIMITS.resolveCacheMs + 1);
    racingCache.sweep();
    expect(racingCache.held()).toEqual([]);
  });
});

describe('session proxy end to end through startRelay', () => {
  async function setUp(
    options: {
      clock?: Clock;
      anthropic?: (req: IncomingMessage, res: ServerResponse, body: string) => void;
      openai?: (req: IncomingMessage, res: ServerResponse, body: string) => void;
      githubGit?: (req: IncomingMessage, res: ServerResponse, body: string) => void;
      githubApi?: (req: IncomingMessage, res: ServerResponse, body: string) => void;
    } = {},
  ) {
    const clock = options.clock ?? systemClock;
    const api: FakeApi = await startFakeApi({ now: () => clock.now() });
    closers.push(() => api.close());

    api.sessions.set(CLAUDE_TOKEN, {
      sessionId: 'session-claude-1',
      workspaceId: 'workspace-sprocket',
      ended: false,
      model: { harness: 'claude', apiKey: ANTHROPIC_KEY },
      git: { repository: 'sprocket/catalog-portal', token: GIT_TOKEN },
    });
    api.sessions.set(CODEX_TOKEN, {
      sessionId: 'session-codex-2',
      workspaceId: 'workspace-sprocket',
      ended: false,
      model: { harness: 'codex', apiKey: OPENAI_KEY },
      git: { repository: 'sprocket/catalog-portal', token: GIT_TOKEN },
    });

    const anthropic = await startStubUpstream(
      options.anthropic ??
        ((_req, res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write('event: content_block_delta\ndata: {"text":"hello"}\n\n');
          res.end('event: message_stop\ndata: {}\n\n');
        }),
    );
    const openai = await startStubUpstream(
      options.openai ??
        ((_req, res) => {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write('data: {"delta":"hi"}\n\n');
          res.end('data: [DONE]\n\n');
        }),
    );
    const githubGit = await startStubUpstream(
      options.githubGit ??
        ((req, res) => {
          res.writeHead(200, {
            'content-type': 'application/x-git-upload-pack-advertisement',
            'content-length': '25',
          });
          res.end(`refs-for:${req.url?.slice(0, 16) ?? ''}`);
        }),
    );
    const githubApi = await startStubUpstream(
      options.githubApi ??
        ((req, res) => {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, path: req.url }));
        }),
    );

    const config: RelayConfig = {
      secret: RELAY_SECRET,
      apiUrl: api.apiUrl,
      host: '127.0.0.1',
      runPort: 0,
      internalHost: '127.0.0.1',
      internalPort: 0,
      allowLoopback: true,
      upstreams: {
        anthropic: anthropic.origin,
        openai: openai.origin,
        githubGit: githubGit.origin,
        githubApi: githubApi.origin,
      },
    };
    const secrets = relaySecrets(config);
    const logged = memoryLog({ service: 'relay', secrets });
    const relay: RunningRelay = await startRelay(config, { log: logged.log, clock, secrets });
    closers.push(() => relay.close());

    return {
      api,
      relay,
      logged,
      secrets,
      anthropic,
      openai,
      githubGit,
      githubApi,
      base: `http://127.0.0.1:${relay.runPort}`,
    };
  }

  it('proxies Claude, Codex, Git Smart HTTP, GitHub REST and GraphQL with real upstream auth and strips client tokens', async () => {
    const env = await setUp();

    // 1. Claude via x-api-key AND Authorization: Bearer
    const claude1 = await fetch(`${env.base}/model/claude/v1/messages`, {
      method: 'POST',
      headers: {
        'x-api-key': CLAUDE_TOKEN,
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        'x-stainless-lang': 'ts',
        cookie: 'client=nope',
        'x-forwarded-for': '9.9.9.9',
        'x-request-id': 'sandbox-req-1',
      },
      body: JSON.stringify({ model: 'claude-sonnet-4-5', stream: true }),
    });
    expect(claude1.status).toBe(200);
    expect(claude1.headers.get('x-request-id')).toBe('sandbox-req-1');
    expect(await claude1.text()).toContain('content_block_delta');
    expect(env.anthropic.requests[0]).toMatchObject({
      method: 'POST',
      url: '/v1/messages',
    });
    expect(env.anthropic.requests[0]?.headers['x-api-key']).toBe(ANTHROPIC_KEY);
    expect(env.anthropic.requests[0]?.headers.authorization).toBeUndefined();
    expect(env.anthropic.requests[0]?.headers['anthropic-version']).toBe('2023-06-01');
    expect(env.anthropic.requests[0]?.headers['x-stainless-lang']).toBe('ts');
    expect(env.anthropic.requests[0]?.headers.cookie).toBeUndefined();
    expect(env.anthropic.requests[0]?.headers['x-forwarded-for']).toBeUndefined();
    expect(env.anthropic.requests[0]?.headers['x-request-id']).toBeUndefined();

    const claude2 = await fetch(`${env.base}/model/claude/v1/models`, {
      headers: { authorization: `Bearer ${CLAUDE_TOKEN}` },
    });
    expect(claude2.status).toBe(200);
    expect(env.anthropic.requests[1]?.headers['x-api-key']).toBe(ANTHROPIC_KEY);

    // 2. Codex via Authorization: Bearer
    const codex = await fetch(`${env.base}/model/codex/v1/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${CODEX_TOKEN}`,
        'content-type': 'application/json',
        'openai-beta': 'responses=v1',
        originator: 'codex_cli_rs',
        session_id: 'codex-s1',
      },
      body: JSON.stringify({ model: 'gpt-5' }),
    });
    expect(codex.status).toBe(200);
    expect(await codex.text()).toContain('[DONE]');
    expect(env.openai.requests[0]?.headers.authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(env.openai.requests[0]?.headers['openai-beta']).toBe('responses=v1');
    expect(env.openai.requests[0]?.headers.originator).toBe('codex_cli_rs');
    expect(env.openai.requests[0]?.headers.session_id).toBe('codex-s1');

    // 3. Git Smart HTTP via Basic auth (x-access-token:<relayToken>) and Bearer
    const gitBasicClient = `Basic ${encodeBase64Utf8(`x-access-token:${CLAUDE_TOKEN}`)}`;
    const gitRefs = await fetch(
      `${env.base}/git/Sprocket/Catalog-Portal.git/info/refs?service=git-upload-pack`,
      { headers: { authorization: gitBasicClient, 'git-protocol': 'version=2' } },
    );
    expect(gitRefs.status).toBe(200);
    // Response content-length is stripped on /git/* so Cloud Run streams chunked past 32 MiB.
    expect(gitRefs.headers.get('content-length')).toBeNull();
    expect(env.githubGit.requests[0]?.url).toBe(
      '/sprocket/catalog-portal.git/info/refs?service=git-upload-pack',
    );
    expect(env.githubGit.requests[0]?.headers.authorization).toBe(GIT_BASIC);
    expect(env.githubGit.requests[0]?.headers['git-protocol']).toBe('version=2');

    const gitPush = await fetch(`${env.base}/git/sprocket/catalog-portal/git-receive-pack`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${CLAUDE_TOKEN}`,
        'content-type': 'application/x-git-receive-pack-request',
      },
      body: '0000',
    });
    expect(gitPush.status).toBe(200);
    expect(env.githubGit.requests[1]?.url).toBe('/sprocket/catalog-portal.git/git-receive-pack');
    expect(env.githubGit.requests[1]?.headers.authorization).toBe(GIT_BASIC);

    // 4. GitHub REST (token auth) and GraphQL (Bearer auth)
    const ghRest = await fetch(
      `${env.base}/api/v3/repos/sprocket/catalog-portal/pulls?state=open`,
      {
        headers: {
          authorization: `token ${CLAUDE_TOKEN}`,
          'x-github-api-version': '2022-11-28',
        },
      },
    );
    expect(ghRest.status).toBe(200);
    expect(await ghRest.json()).toEqual({
      ok: true,
      path: '/repos/sprocket/catalog-portal/pulls?state=open',
    });
    expect(env.githubApi.requests[0]?.headers.authorization).toBe(`Bearer ${GIT_TOKEN}`);
    expect(env.githubApi.requests[0]?.headers['x-github-api-version']).toBe('2022-11-28');

    const ghGraphql = await fetch(`${env.base}/api/graphql`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${CLAUDE_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ query: '{ viewer { login } }' }),
    });
    expect(ghGraphql.status).toBe(200);
    expect(env.githubApi.requests[1]?.url).toBe('/graphql');
    expect(env.githubApi.requests[1]?.headers.authorization).toBe(`Bearer ${GIT_TOKEN}`);

    // Verify access logs use static templates and NEVER leak repo names or secrets.
    await until(
      () => env.logged.lines().filter((l) => l.msg === 'answered a request').length >= 7,
      'all 7 access lines',
    );
    const routes = env.logged
      .lines()
      .filter((l) => l.msg === 'answered a request')
      .map((l) => l.route);
    expect(routes).toEqual([
      '/model/claude/v1/*',
      '/model/claude/v1/*',
      '/model/codex/v1/*',
      '/git/{repo}',
      '/git/{repo}',
      '/api/v3/*',
      '/api/graphql',
    ]);
    const logText = env.logged.text();
    for (const secret of [
      RELAY_SECRET,
      CLAUDE_TOKEN,
      CODEX_TOKEN,
      ANTHROPIC_KEY,
      OPENAI_KEY,
      GIT_TOKEN,
      GIT_BASIC,
      GIT_BASIC_B64,
      'catalog-portal',
    ]) {
      expect(logText).not.toContain(secret);
    }
  });

  it('refuses missing, malformed, and forged tokens with 401 before reading body and never calls API', async () => {
    const env = await setUp();
    const forged = forgedRunToken('sprocket-forged');

    // Bare 401 on /model/* and /api/* (no WWW-Authenticate)
    for (const [path, headers] of [
      ['/model/claude/v1/messages', {}],
      ['/model/claude/v1/messages', { 'x-api-key': forged }],
      ['/model/codex/v1/responses', { authorization: `Bearer ${forged}` }],
      ['/api/v3/user', { authorization: `token ${forged}` }],
      ['/api/graphql', { authorization: 'Bearer bad' }],
    ] as const) {
      const answer = await fetch(`${env.base}${path}`, {
        method: path === '/api/v3/user' ? 'GET' : 'POST',
        headers,
        body: path === '/api/v3/user' ? undefined : '{}',
      });
      expect([path, answer.status]).toEqual([path, 401]);
      expect(answer.headers.get('www-authenticate')).toBeNull();
    }

    // 401 with WWW-Authenticate: Basic ONLY on /git/*
    const gitUnauth = await fetch(
      `${env.base}/git/sprocket/catalog-portal.git/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${forged}` } },
    );
    expect(gitUnauth.status).toBe(401);
    expect(gitUnauth.headers.get('www-authenticate')).toBe('Basic realm="consola-relay"');

    // Raw TCP exchange with unfinished chunked body: answered 401 + Connection: close immediately!
    const raw = await rawExchange(
      env.relay.runPort,
      `POST /model/claude/v1/messages HTTP/1.1\r\nHost: 127.0.0.1\r\nX-Api-Key: ${forged}\r\nTransfer-Encoding: chunked`,
      '5\r\nhello\r\n',
    );
    expect(raw.answer).toMatch(/^HTTP\/1\.1 401 /);
    expect(raw.answer.toLowerCase()).toContain('connection: close');
    expect(raw.ended).toBe(true);

    // Zero calls to cloud-api!
    expect(env.api.sessionAsked).toEqual([]);
  });

  it('enforces strict cross-harness and cross-repository isolation (403) and blocks raw path traversal (400)', async () => {
    const env = await setUp();

    // Cross-harness: Claude token -> Codex route, Codex token -> Claude route
    const claudeOnCodex = await fetch(`${env.base}/model/codex/v1/responses`, {
      method: 'POST',
      headers: { authorization: `Bearer ${CLAUDE_TOKEN}` },
      body: '{}',
    });
    expect(claudeOnCodex.status).toBe(403);

    const codexOnClaude = await fetch(`${env.base}/model/claude/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': CODEX_TOKEN },
      body: '{}',
    });
    expect(codexOnClaude.status).toBe(403);

    // Cross-repo: Git and GitHub REST targeting another repository
    const wrongGit = await fetch(
      `${env.base}/git/sprocket/other-repo.git/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${CLAUDE_TOKEN}` } },
    );
    expect(wrongGit.status).toBe(403);

    const wrongRest = await fetch(`${env.base}/api/v3/repos/sprocket/other-repo/pulls`, {
      headers: { authorization: `token ${CLAUDE_TOKEN}` },
    });
    expect(wrongRest.status).toBe(403);

    const wrongRestUpper = await fetch(`${env.base}/api/v3/REPOS/sprocket/other-repo/pulls`, {
      headers: { authorization: `token ${CLAUDE_TOKEN}` },
    });
    expect(wrongRestUpper.status).toBe(403);

    // Raw path traversal over raw TCP (before URL normalization can collapse `..` or `\`)
    for (const badPath of [
      '/model/claude/v1/../admin',
      '/api/v3/repos/sprocket/catalog-portal/../../other-repo/pulls',
      '/api/v3/%2e%2e/repos/sprocket/other-repo/pulls',
      String.raw`/git/sprocket/catalog-portal/..\other-repo/info/refs?service=git-upload-pack`,
    ]) {
      const raw = await rawExchange(
        env.relay.runPort,
        `GET ${badPath} HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${CLAUDE_TOKEN}`,
        '',
      );
      expect([badPath, raw.answer.split('\r\n')[0]]).toEqual([
        badPath,
        expect.stringMatching(/^HTTP\/1\.1 400 /),
      ]);
    }

    // No upstream ever received any forbidden or traversal request!
    expect(env.anthropic.requests).toEqual([]);
    expect(env.openai.requests).toEqual([]);
    expect(env.githubGit.requests).toEqual([]);
    expect(env.githubApi.requests).toEqual([]);
  });

  it('handles 304, GitHub REST redirect rewriting/allowlist, gzip pass-through, and refuses redirects on model/git', async () => {
    let ghOrigin = '';
    const env = await setUp({
      anthropic: (_req, res) => {
        res.writeHead(302, { location: 'https://evil.example/steal' }).end();
      },
      githubGit: (_req, res) => {
        res.writeHead(301, { location: 'https://evil.example/git' }).end();
      },
      githubApi: (req, res) => {
        if (req.url === '/not-modified') {
          res.writeHead(304, { etag: '"r1"' }).end();
          return;
        }
        if (req.url === '/gzipped') {
          const gz = gzipSync(Buffer.from('{"gzipped":true}', 'utf8'));
          res.writeHead(200, {
            'content-type': 'application/json',
            'content-encoding': 'gzip',
            'content-length': String(gz.byteLength),
          });
          res.end(gz);
          return;
        }
        if (req.url === '/redirect-same') {
          res.writeHead(301, { location: `${ghOrigin}/repositories/99?page=2` }).end();
          return;
        }
        if (req.url === '/redirect-download') {
          res
            .writeHead(302, {
              location: 'https://objects.githubusercontent.com/release-asset-1?sig=signed',
            })
            .end();
          return;
        }
        if (req.url === '/redirect-evil') {
          res.writeHead(302, { location: 'https://evil.example/phish' }).end();
          return;
        }
        res.writeHead(404).end();
      },
    });
    ghOrigin = env.githubApi.origin;

    // Model and Git refuse redirects with 502
    expect(
      (
        await fetch(`${env.base}/model/claude/v1/messages`, {
          method: 'POST',
          headers: { 'x-api-key': CLAUDE_TOKEN },
          body: '{}',
        })
      ).status,
    ).toBe(502);
    expect(
      (
        await fetch(
          `${env.base}/git/sprocket/catalog-portal.git/info/refs?service=git-upload-pack`,
          { headers: { authorization: `Bearer ${CLAUDE_TOKEN}` } },
        )
      ).status,
    ).toBe(502);

    // GitHub REST: 304 passes through cleanly
    const notMod = await fetch(`${env.base}/api/v3/not-modified`, {
      headers: { authorization: `Bearer ${CLAUDE_TOKEN}`, 'if-none-match': '"r1"' },
    });
    expect(notMod.status).toBe(304);
    expect(notMod.headers.get('etag')).toBe('"r1"');

    // GitHub REST: gzipped bytes pass through verbatim without header/body corruption
    const rawGz = await rawExchange(
      env.relay.runPort,
      `GET /api/v3/gzipped HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${CLAUDE_TOKEN}\r\nAccept-Encoding: gzip\r\nConnection: close`,
      '',
    );
    expect(rawGz.answer.toLowerCase()).toContain('content-encoding: gzip');
    const bodyStart = rawGz.answer.indexOf('\r\n\r\n') + 4;
    const rawBodyBytes = Buffer.from(rawGz.answer.slice(bodyStart), 'latin1');
    expect(gunzipSync(rawBodyBytes).toString('utf8')).toBe('{"gzipped":true}');

    // GitHub REST: same-origin redirect rewritten to /api/v3/...
    const sameRedir = await fetch(`${env.base}/api/v3/redirect-same`, {
      headers: { authorization: `Bearer ${CLAUDE_TOKEN}` },
      redirect: 'manual',
    });
    expect(sameRedir.status).toBe(301);
    expect(sameRedir.headers.get('location')).toBe('/api/v3/repositories/99?page=2');

    // GitHub REST: 302 signed download URL passed through
    const dlRedir = await fetch(`${env.base}/api/v3/redirect-download`, {
      headers: { authorization: `Bearer ${CLAUDE_TOKEN}` },
      redirect: 'manual',
    });
    expect(dlRedir.status).toBe(302);
    expect(dlRedir.headers.get('location')).toBe(
      'https://objects.githubusercontent.com/release-asset-1?sig=signed',
    );

    // GitHub REST: redirect to untrusted host refused with 502
    const evilRedir = await fetch(`${env.base}/api/v3/redirect-evil`, {
      headers: { authorization: `Bearer ${CLAUDE_TOKEN}` },
      redirect: 'manual',
    });
    expect(evilRedir.status).toBe(502);
  });

  it('drops cache on 410 ended and redacts echoed upstream secrets in errors and logs', async () => {
    const clock = fakeClock(Date.now());
    const env = await setUp({
      clock,
      anthropic: (_req, res) => {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { message: `Invalid key ${ANTHROPIC_KEY} for request` },
          }),
        );
      },
      githubGit: (_req, res) => {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(`upstream echoed ${GIT_BASIC} and ${GIT_TOKEN}`);
      },
    });

    // Upstream 401 JSON echoing Anthropic key -> redacted before reaching sandbox!
    const errModel = await fetch(`${env.base}/model/claude/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': CLAUDE_TOKEN, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(errModel.status).toBe(401);
    const modelErrText = await errModel.text();
    expect(modelErrText).not.toContain(ANTHROPIC_KEY);
    expect(modelErrText).toContain('[redacted]');

    // Upstream 500 text echoing Basic git header and raw git token -> redacted!
    const errGit = await fetch(
      `${env.base}/git/sprocket/catalog-portal.git/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${CLAUDE_TOKEN}` } },
    );
    expect(errGit.status).toBe(500);
    const gitErrText = await errGit.text();
    expect(gitErrText).not.toContain(GIT_TOKEN);
    expect(gitErrText).not.toContain(GIT_BASIC_B64);
    expect(gitErrText).toContain('[redacted]');

    // Both model and git are cached now; end the session and advance past cache TTL so git sees 410.
    const existing = env.api.sessions.get(CLAUDE_TOKEN);
    if (existing === undefined) throw new Error('missing session');
    existing.ended = true;
    await clock.advance(LIMITS.resolveCacheMs + 1);

    // Git triggers 410 -> drops BOTH git and model cache entries immediately.
    const endedGit = await fetch(
      `${env.base}/git/sprocket/catalog-portal.git/info/refs?service=git-upload-pack`,
      { headers: { authorization: `Bearer ${CLAUDE_TOKEN}` } },
    );
    expect(endedGit.status).toBe(401);

    const endedModel = await fetch(`${env.base}/model/claude/v1/messages`, {
      method: 'POST',
      headers: { 'x-api-key': CLAUDE_TOKEN },
      body: '{}',
    });
    expect(endedModel.status).toBe(401);

    // Trigger sweep to verify secrets are released after TTL.
    await clock.advance(LIMITS.resolveCacheMs + SWEEP_EVERY_MS);
    await until(() => env.secrets().length === 1, 'cached session secrets to be released');
    expect(env.secrets()).toEqual([RELAY_SECRET]);

    // Zero secret leakage anywhere in logs (even on errors).
    const logText = env.logged.text();
    for (const secret of [
      RELAY_SECRET,
      CLAUDE_TOKEN,
      ANTHROPIC_KEY,
      OPENAI_KEY,
      GIT_TOKEN,
      GIT_BASIC,
      GIT_BASIC_B64,
    ]) {
      expect(logText).not.toContain(secret);
    }
  });
});
