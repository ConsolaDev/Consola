import {
  APP_DOCUMENT_GRANT_TYPE,
  appDocumentGrantClaims,
  PASS_AUDIENCE,
  PASS_TYPE,
} from '@consola/runner-protocol';
import { describe, expect, it } from 'vitest';
import { documentRefused, healthy, passRefused, preflight } from './answers.js';
import { judgeGrant, readGrant } from './appDocuments.js';
import { towardBrowser, towardHost } from './headers.js';
import { bearerOf, judgePass, readPass } from './pass.js';
import { isHealthProbe, kindOf } from './requests.js';
import { hostSuffixOf, sessionOfHost } from './sessionHost.js';

const SESSION = '0b6d2c1e-9d7a-4c55-8f3e-2a1b0c9d8e7f';

/** What the edge (Cloudflare) and Cloud Run add to a request, with what a proxy says of the client. */
const EDGE_ADDED = {
  'cf-connecting-ip': '203.0.113.7',
  'cf-ipcountry': 'SE',
  'cf-ray': '8f1c2d3e4f5a6b7c-ARN',
  'cf-visitor': '{"scheme":"https"}',
  'cdn-loop': 'cloudflare; loops=1',
  'x-serverless-authorization': 'Bearer eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJlZGdlIn0',
  'x-cloud-trace-context': '105445aa7843bc8bf206b12000100000/1;o=1',
  forwarded: 'for=203.0.113.7;proto=https',
  'x-forwarded-for': '203.0.113.7',
  'x-forwarded-proto': 'https',
  'x-real-ip': '203.0.113.7',
};

describe('a session’s address', () => {
  it.each([
    ['http://{session}.sessions.localhost:3200', '.sessions.localhost'],
    ['https://{session}.sessions.sprocket.test', '.sessions.sprocket.test'],
  ])('ends with the suffix of %s', (template, suffix) => {
    expect(hostSuffixOf(template)).toBe(suffix);
  });

  it.each([
    'https://sessions.sprocket.test',
    'https://{session}.{session}.sprocket.test',
    'https://s.{session}.sprocket.test',
    'https://{session}',
    'https://{session}.sessions.sprocket.test/chat',
    'https://{session}.Sessions.sprocket.test',
    'wss://{session}.sessions.sprocket.test',
  ])('is no template in %s', (template) => {
    expect(hostSuffixOf(template)).toBeNull();
  });

  it('names its session and its tag by its first label alone', () => {
    const tag = '0123456789abcdef0123';
    expect(sessionOfHost(`${SESSION}-${tag}.sessions.localhost`, '.sessions.localhost')).toEqual({
      sessionId: SESSION,
      tag,
    });
    for (const hostname of [
      'sessions.localhost',
      '.sessions.localhost',
      `${SESSION}.sessions.localhost`,
      `${SESSION}-${tag.slice(1)}.sessions.localhost`,
      `${SESSION}-${tag.toUpperCase()}.sessions.localhost`,
      `a.${SESSION}-${tag}.sessions.localhost`,
      `${SESSION}-${tag}.sessions.localhost.evil.test`,
      `-x-${tag}.sessions.localhost`,
      `${'a'.repeat(43)}-${tag}.sessions.localhost`,
      'sprocket.test',
    ]) {
      expect([hostname, sessionOfHost(hostname, '.sessions.localhost')]).toEqual([hostname, null]);
    }
  });
});

describe('a request’s kind', () => {
  it('needs a pass but for the descriptor, and a preflight is the gateway’s', () => {
    expect(kindOf('OPTIONS', '/anything')).toBe('preflight');
    expect(kindOf('GET', '/.well-known/consola/environment')).toBe('descriptor');
    expect(kindOf('POST', '/.well-known/consola/environment')).toBe('with-pass');
    expect(kindOf('POST', '/api/auth/websocket-ticket/rpc')).toBe('with-pass');
    expect(kindOf('GET', '/ws')).toBe('with-pass');
    expect(kindOf('GET', '/mcp')).toBe('with-pass');
    expect(kindOf('GET', '/healthz')).toBe('with-pass');
  });

  it('answers GET /healthz only on hosts outside every configured gateway suffix', async () => {
    const suffixes = ['.sessions.localhost', '.apps.localhost', '.links.localhost'];
    for (const host of [
      '10.0.1.5',
      '127.0.0.1',
      'localhost',
      '[::1]',
      'session-gateway.default.svc.cluster.local',
      'not-sessions.localhost',
    ]) {
      expect([host, isHealthProbe('GET', '/healthz', host, suffixes)]).toEqual([host, true]);
    }
    for (const host of [
      `${SESSION}-0123456789abcdef0123.sessions.localhost`,
      'bad.sessions.localhost',
      'BAD.SESSIONS.LOCALHOST',
      'bad.sessions.localhost.',
      'sessions.localhost',
      `${SESSION}-0123456789abcdef0123.apps.localhost`,
      'bad.apps.localhost',
      'apps.localhost',
      `${SESSION}-5173.links.localhost`,
      'bad.links.localhost',
      'links.localhost',
      '',
    ]) {
      expect([host, isHealthProbe('GET', '/healthz', host, suffixes)]).toEqual([host, false]);
    }
    for (const method of ['POST', 'HEAD', 'PUT', 'OPTIONS']) {
      expect([method, isHealthProbe(method, '/healthz', '127.0.0.1', suffixes)]).toEqual([
        method,
        false,
      ]);
    }
    for (const path of ['/', '/health', '/healthz/', '/healthz/extra']) {
      expect([path, isHealthProbe('GET', path, '127.0.0.1', suffixes)]).toEqual([path, false]);
    }

    const answer = healthy();
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-type')).toBe('application/json');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(answer.headers.get('access-control-allow-origin')).toBeNull();
    expect(await answer.json()).toEqual({ ok: true });
  });
});

describe('a pass', () => {
  const claims = {
    aud: PASS_AUDIENCE,
    sub: 'person-1',
    ws: 'acme',
    sid: SESSION,
    iat: 1000,
    exp: 1300,
  } as const;

  it('is read only with its typ and the protocol’s claims', () => {
    expect(readPass(PASS_TYPE, claims)).toEqual(claims);
    expect(readPass('JWT', claims)).toBeNull();
    expect(readPass(PASS_TYPE, { ...claims, aud: 'consola-cell' })).toBeNull();
    expect(readPass(PASS_TYPE, { ...claims, exp: 1000 + 301 })).toBeNull();
    expect(readPass(PASS_TYPE, { ...claims, email: 'dana@sprocket.test' })).toBeNull();
  });

  it('is judged as the host judges it: the session, then the time, with skew for iat only', () => {
    expect(judgePass(claims, SESSION, 1100)).toEqual({ ok: true });
    expect(judgePass(claims, 'another', 1100)).toEqual({ ok: false, reason: 'wrong-session' });
    expect(judgePass(claims, SESSION, 1300)).toEqual({ ok: false, reason: 'expired' });
    expect(judgePass(claims, SESSION, 939)).toEqual({ ok: false, reason: 'not-yet-valid' });
    expect(judgePass(claims, SESSION, 940)).toEqual({ ok: true });
  });

  it('is read from a bearer header alone', () => {
    expect(bearerOf('Bearer abc.def.ghi')).toBe('abc.def.ghi');
    expect(bearerOf('bearer   abc ')).toBe('abc');
    expect(bearerOf('Basic abc')).toBe('');
    expect(bearerOf(null)).toBe('');
  });

  it('refused reads as t3’s refusal of a credential, never which check failed', async () => {
    expect(await passRefused('missing').json()).toMatchObject({ reason: 'missing_credential' });
    for (const reason of ['invalid', 'wrong-session', 'expired', 'revoked'] as const) {
      const answer = passRefused(reason);
      expect(answer.status).toBe(401);
      expect(await answer.json()).toEqual({
        _tag: 'EnvironmentAuthInvalidError',
        code: 'auth_invalid',
        reason: 'invalid_credential',
        traceId: 'untraced',
      });
    }
    expect(preflight().headers.get('access-control-allow-headers')).toContain('authorization');
  });
});

describe('headers', () => {
  it('toward the host: the browser’s own, then the sandbox’s, never a hop’s, a cookie or a proxy’s', () => {
    const incoming = new Headers({
      authorization: 'Bearer pass',
      'content-type': 'application/json',
      connection: 'keep-alive, x-hop',
      'x-hop': 'only here',
      'keep-alive': 'timeout=5',
      host: 'gateway.sprocket.test',
      cookie: 'consola=1',
      'x-forwarded-for': '203.0.113.7',
      forwarded: 'for=203.0.113.7',
      'accept-encoding': 'gzip',
      'content-length': '12',
    });
    const out = towardHost(incoming, { 'e2b-traffic-access-token': 'token' });
    expect(Object.fromEntries(out)).toEqual({
      authorization: 'Bearer pass',
      'content-type': 'application/json',
      'e2b-traffic-access-token': 'token',
      'accept-encoding': 'identity',
    });
  });

  it('toward the host: nothing the edge or Cloud Run added, nor what a proxy says of the client', () => {
    const incoming = new Headers({ authorization: 'Bearer pass', ...EDGE_ADDED });
    expect(Object.fromEntries(towardHost(incoming, {}))).toEqual({
      authorization: 'Bearer pass',
      'accept-encoding': 'identity',
    });
  });

  it('toward the browser: never a hop’s, a cookie, or what names the machine in front', () => {
    const answer = new Headers({
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
      'transfer-encoding': 'chunked',
      'content-length': '10',
      'content-encoding': 'gzip',
      'set-cookie': 'sandbox=1',
      server: 'envd',
      via: '1.1 edge',
      'alt-svc': 'h3=":443"',
      'x-e2b-sandbox': 'sbx-1',
      'e2b-trace': 'x',
    });
    expect(Object.fromEntries(towardBrowser(answer))).toEqual({
      'content-type': 'application/json',
      'access-control-allow-origin': '*',
    });
  });
});

describe("an app document's grant", () => {
  const claims = appDocumentGrantClaims({
    personId: 'person-1',
    sessionId: SESSION,
    attachmentId: 'a-1',
    issuedAt: 1000,
    lifetimeSeconds: 60,
  });
  const document = { sessionId: SESSION, attachmentId: 'a-1' };

  it('is read only under its own type, and never from a pass', () => {
    expect(readGrant(APP_DOCUMENT_GRANT_TYPE, claims)).toEqual(claims);
    expect(readGrant(PASS_TYPE, claims)).toBeNull();
    expect(readGrant(APP_DOCUMENT_GRANT_TYPE, { ...claims, aud: PASS_AUDIENCE })).toBeNull();
  });

  it('is judged for the address and path it came to, then the time, as a pass is', () => {
    expect(judgeGrant(claims, document, 1000)).toEqual({ ok: true });
    expect(judgeGrant(claims, { ...document, sessionId: 'other' }, 1000)).toEqual({
      ok: false,
      reason: 'wrong-session',
    });
    expect(judgeGrant(claims, { ...document, attachmentId: 'a-2' }, 1000)).toEqual({
      ok: false,
      reason: 'wrong-document',
    });
    expect(judgeGrant(claims, document, 1060)).toEqual({ ok: false, reason: 'expired' });
    expect(judgeGrant(claims, document, 1000 - 60)).toEqual({ ok: true });
    expect(judgeGrant(claims, document, 1000 - 61)).toEqual({ ok: false, reason: 'not-yet-valid' });
  });

  it('is refused in plain text no page of another origin reads, and no cache keeps', async () => {
    const answer = documentRefused();
    expect(answer.status).toBe(401);
    expect(answer.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(answer.headers.get('access-control-allow-origin')).toBeNull();
    expect(await answer.text()).not.toContain('<');
  });
});
