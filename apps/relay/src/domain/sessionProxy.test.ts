import { describe, expect, it } from 'vitest';
import { LIMITS } from './limits.js';
import {
  decodeBase64Utf8,
  encodeBase64Utf8,
  extractSessionToken,
  gitBasicAuthHeader,
  hasUnsafeRawPath,
  parseSessionProxyRoute,
  rewriteGitHubRedirectLocation,
  runDoorMaxBytes,
  runDoorRoute,
  sanitizeRequestHeaders,
  sanitizeResponseHeaders,
} from './sessionProxy.js';

describe('hasUnsafeRawPath', () => {
  it.each([
    'relative/path',
    '',
    '//evil.example/v1/messages',
    '/model/claude//v1/messages',
    '/api/v3//repos/sprocket/other',
    '/model/claude/v1/..',
    '/model/claude/v1/../admin',
    '/model/claude/v1/./messages',
    '/model/claude/v1/.',
    String.raw`/model/claude/v1/foo\bar`,
    '/model/claude/v1/%2e%2e/admin',
    '/model/claude/v1/%2E/messages',
    '/model/claude/v1/foo%2fbar',
    '/model/claude/v1/foo%2Fbar',
    '/model/claude/v1/foo%5cbar',
    '/model/claude/v1/foo%5Cbar',
    '/model/claude/v1/foo%00bar',
    '/model/claude/v1/foo\x00bar',
    '/model/claude/v1/foo\nbar',
    '/model/claude/v1/foo\rbar',
    '/model/claude/v1/foo\x1fbar',
    '/model/claude/v1/foo\x7fbar',
  ])('rejects unsafe raw path %j', (rawPath) => {
    expect(hasUnsafeRawPath(rawPath)).toBe(true);
  });

  it.each([
    '/',
    '/mcp/linear',
    '/model/claude/v1/messages',
    '/model/codex/v1/responses',
    '/git/sprocket/catalog-portal.git/info/refs',
    '/git/sprocket/catalog.portal.git/git-upload-pack',
    '/api/v3',
    '/api/v3/repos/sprocket/catalog-portal/contents/.github/workflows/ci.yml',
    '/api/v3/repos/sprocket/catalog-portal/contents/file%20name.txt',
    '/api/graphql',
  ])('accepts safe raw path %j', (rawPath) => {
    expect(hasUnsafeRawPath(rawPath)).toBe(false);
  });
});

describe('parseSessionProxyRoute', () => {
  it('parses Claude and Codex /v1/* model routes and rejects paths outside /v1/', () => {
    expect(parseSessionProxyRoute('POST', '/model/claude/v1/messages', '?beta=true')).toEqual({
      kind: 'model',
      harness: 'claude',
      upstreamPath: '/v1/messages',
      search: '?beta=true',
    });
    expect(parseSessionProxyRoute('GET', '/model/codex/v1/models')).toEqual({
      kind: 'model',
      harness: 'codex',
      upstreamPath: '/v1/models',
      search: '',
    });
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(parseSessionProxyRoute(method, '/model/claude/v1/files/abc').kind).toBe('model');
    }
    expect(parseSessionProxyRoute('HEAD', '/model/claude/v1/messages')).toEqual({
      kind: 'method_not_allowed',
      allow: 'GET, POST, PUT, PATCH, DELETE',
    });
    for (const bad of [
      '/model/claude/v1',
      '/model/claude/v1/',
      '/model/claude/v2/messages',
      '/model/claude/v1beta/messages',
      '/model/other/v1/messages',
    ]) {
      expect(parseSessionProxyRoute('POST', bad)).toEqual({ kind: 'not_found' });
    }
    expect(parseSessionProxyRoute('POST', '/model/claude/v1/../v2/messages')).toEqual({
      kind: 'invalid',
    });
    expect(parseSessionProxyRoute('POST', '/model/claude/v1/messages', '?x=\r\n')).toEqual({
      kind: 'invalid',
    });
  });

  it('parses Git Smart HTTP routes strictly', () => {
    expect(
      parseSessionProxyRoute(
        'GET',
        '/git/sprocket/catalog-portal.git/info/refs',
        '?service=git-upload-pack',
      ),
    ).toEqual({
      kind: 'git',
      repository: 'sprocket/catalog-portal',
      endpoint: 'info/refs',
      query: '?service=git-upload-pack',
    });
    expect(
      parseSessionProxyRoute(
        'GET',
        '/git/sprocket/catalog.portal/info/refs',
        '?service=git-receive-pack',
      ),
    ).toEqual({
      kind: 'git',
      repository: 'sprocket/catalog.portal',
      endpoint: 'info/refs',
      query: '?service=git-receive-pack',
    });
    expect(
      parseSessionProxyRoute('POST', '/git/sprocket/catalog-portal.git/git-upload-pack'),
    ).toEqual({
      kind: 'git',
      repository: 'sprocket/catalog-portal',
      endpoint: 'git-upload-pack',
      query: '',
    });
    expect(parseSessionProxyRoute('POST', '/git/sprocket/catalog-portal/git-receive-pack')).toEqual(
      {
        kind: 'git',
        repository: 'sprocket/catalog-portal',
        endpoint: 'git-receive-pack',
        query: '',
      },
    );

    // Wrong methods
    expect(
      parseSessionProxyRoute(
        'POST',
        '/git/sprocket/catalog-portal.git/info/refs',
        '?service=git-upload-pack',
      ),
    ).toEqual({ kind: 'method_not_allowed', allow: 'GET' });
    expect(
      parseSessionProxyRoute('GET', '/git/sprocket/catalog-portal.git/git-upload-pack'),
    ).toEqual({ kind: 'method_not_allowed', allow: 'POST' });

    // Invalid queries
    for (const badQuery of ['', '?service=other', '?service=git-upload-pack&extra=1', '?foo=bar']) {
      expect(
        parseSessionProxyRoute('GET', '/git/sprocket/catalog-portal.git/info/refs', badQuery),
      ).toEqual({ kind: 'invalid' });
    }
    expect(
      parseSessionProxyRoute(
        'POST',
        '/git/sprocket/catalog-portal.git/git-upload-pack',
        '?service=git-upload-pack',
      ),
    ).toEqual({ kind: 'invalid' });

    // Invalid repo segments
    for (const badPath of [
      '/git/.sprocket/catalog-portal.git/info/refs',
      '/git/sprocket/.hidden.git/info/refs',
      '/git/sprocket/.git/info/refs',
      '/git/sprocket/bad$repo.git/info/refs',
      '/git/sprocket/../other/info/refs',
    ]) {
      expect(parseSessionProxyRoute('GET', badPath, '?service=git-upload-pack')).toEqual({
        kind: 'invalid',
      });
    }
    expect(parseSessionProxyRoute('GET', '/git/sprocket/catalog-portal/HEAD')).toEqual({
      kind: 'not_found',
    });
  });

  it('parses GitHub REST and GraphQL routes and extracts scopedRepo', () => {
    expect(parseSessionProxyRoute('GET', '/api/v3')).toEqual({
      kind: 'github-rest',
      upstreamPath: '/',
      search: '',
      scopedRepo: null,
    });
    expect(parseSessionProxyRoute('GET', '/api/v3/user')).toEqual({
      kind: 'github-rest',
      upstreamPath: '/user',
      search: '',
      scopedRepo: null,
    });
    expect(
      parseSessionProxyRoute('GET', '/api/v3/repos/sprocket/catalog-portal/pulls', '?state=open'),
    ).toEqual({
      kind: 'github-rest',
      upstreamPath: '/repos/sprocket/catalog-portal/pulls',
      search: '?state=open',
      scopedRepo: 'sprocket/catalog-portal',
    });
    expect(parseSessionProxyRoute('GET', '/api/v3/REPOS/Sprocket/Other/issues')).toEqual({
      kind: 'github-rest',
      upstreamPath: '/REPOS/Sprocket/Other/issues',
      search: '',
      scopedRepo: 'Sprocket/Other',
    });
    expect(
      parseSessionProxyRoute(
        'GET',
        '/api/v3/repos/sprocket/catalog-portal/contents/.github/workflows/ci.yml',
      ),
    ).toEqual({
      kind: 'github-rest',
      upstreamPath: '/repos/sprocket/catalog-portal/contents/.github/workflows/ci.yml',
      search: '',
      scopedRepo: 'sprocket/catalog-portal',
    });
    expect(parseSessionProxyRoute('GET', '/api/v3/repos')).toEqual({ kind: 'invalid' });
    expect(parseSessionProxyRoute('GET', '/api/v3/repos/sprocket')).toEqual({ kind: 'invalid' });

    expect(parseSessionProxyRoute('POST', '/api/graphql')).toEqual({
      kind: 'github-graphql',
      upstreamPath: '/graphql',
      search: '',
    });
    expect(parseSessionProxyRoute('GET', '/api/graphql')).toEqual({
      kind: 'method_not_allowed',
      allow: 'POST',
    });
    expect(parseSessionProxyRoute('POST', '/api/graphql/extra')).toEqual({ kind: 'not_found' });
  });
});

describe('pure base64 codec', () => {
  it('round-trips ASCII and UTF-8 across every padding length', () => {
    for (const sample of ['', 'a', 'ab', 'abc', 'x-access-token:ghs_0123456789abcdef', 'héllo✓']) {
      const encoded = encodeBase64Utf8(sample);
      expect(encoded).toBe(Buffer.from(sample, 'utf8').toString('base64'));
      if (sample !== '') expect(decodeBase64Utf8(encoded)).toBe(sample);
    }
    expect(gitBasicAuthHeader('ghs_abc123')).toBe(
      `Basic ${Buffer.from('x-access-token:ghs_abc123', 'utf8').toString('base64')}`,
    );
  });

  it('rejects malformed base64', () => {
    for (const bad of ['', 'abc', 'ab=c', 'ab==cd', '!!!!', '////']) {
      expect(decodeBase64Utf8(bad)).toBeNull();
    }
  });
});

describe('extractSessionToken', () => {
  const claudeRoute = parseSessionProxyRoute('POST', '/model/claude/v1/messages');
  const codexRoute = parseSessionProxyRoute('POST', '/model/codex/v1/responses');
  const gitRoute = parseSessionProxyRoute(
    'GET',
    '/git/sprocket/catalog-portal/info/refs',
    '?service=git-upload-pack',
  );
  const ghRoute = parseSessionProxyRoute('GET', '/api/v3/user');
  if (
    claudeRoute.kind !== 'model' ||
    codexRoute.kind !== 'model' ||
    gitRoute.kind !== 'git' ||
    ghRoute.kind !== 'github-rest'
  ) {
    throw new Error('routes did not parse');
  }

  it('extracts tokens per route auth scheme', () => {
    expect(extractSessionToken(claudeRoute, new Headers({ authorization: 'Bearer tok-1' }))).toBe(
      'tok-1',
    );
    expect(extractSessionToken(claudeRoute, new Headers({ 'x-api-key': 'tok-2' }))).toBe('tok-2');
    expect(
      extractSessionToken(claudeRoute, new Headers({ authorization: 'token tok-3' })),
    ).toBeNull();

    expect(extractSessionToken(codexRoute, new Headers({ authorization: 'Bearer tok-4' }))).toBe(
      'tok-4',
    );
    expect(extractSessionToken(codexRoute, new Headers({ 'x-api-key': 'tok-4' }))).toBeNull();

    expect(extractSessionToken(gitRoute, new Headers({ authorization: 'Bearer tok-5' }))).toBe(
      'tok-5',
    );
    expect(
      extractSessionToken(
        gitRoute,
        new Headers({ authorization: `Basic ${encodeBase64Utf8('x-access-token:tok-6')}` }),
      ),
    ).toBe('tok-6');
    expect(
      extractSessionToken(
        gitRoute,
        new Headers({ authorization: `Basic ${encodeBase64Utf8('no-colon')}` }),
      ),
    ).toBeNull();
    expect(
      extractSessionToken(
        gitRoute,
        new Headers({ authorization: `Basic ${encodeBase64Utf8('user:')}` }),
      ),
    ).toBeNull();

    expect(extractSessionToken(ghRoute, new Headers({ authorization: 'token tok-7' }))).toBe(
      'tok-7',
    );
    expect(extractSessionToken(ghRoute, new Headers({ authorization: 'Bearer tok-8' }))).toBe(
      'tok-8',
    );
    expect(extractSessionToken(ghRoute, new Headers({ 'x-api-key': 'tok-8' }))).toBeNull();
  });
});

describe('header sanitization', () => {
  it('strips sensitive/hop-by-hop/edge headers and enforces per-route allowlists', () => {
    const claudeRoute = parseSessionProxyRoute('POST', '/model/claude/v1/messages');
    const codexRoute = parseSessionProxyRoute('POST', '/model/codex/v1/responses');
    const gitRoute = parseSessionProxyRoute('POST', '/git/sprocket/catalog-portal/git-upload-pack');
    const ghRoute = parseSessionProxyRoute('GET', '/api/v3/user');
    if (
      claudeRoute.kind !== 'model' ||
      codexRoute.kind !== 'model' ||
      gitRoute.kind !== 'git' ||
      ghRoute.kind !== 'github-rest'
    ) {
      throw new Error('routes did not parse');
    }

    const dirty = new Headers({
      authorization: 'Bearer client-relay-token',
      'x-api-key': 'client-relay-token',
      cookie: 'session=abc',
      host: 'relay.invalid',
      connection: 'keep-alive, x-stainless-os',
      'keep-alive': 'timeout=5',
      'transfer-encoding': 'chunked',
      'proxy-authorization': 'Basic secret',
      'x-forwarded-for': '1.2.3.4',
      'cf-connecting-ip': '1.2.3.4',
      'x-serverless-authorization': 'Bearer gcp-id-token',
      'x-request-id': 'req-123',
      pragma: 'no-cache',
      'cache-control': 'no-store',
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'prompt-caching-2024-07-31',
      'x-stainless-lang': 'ts',
      'x-stainless-os': 'Linux',
      'openai-beta': 'responses=v1',
      originator: 'codex_cli_rs',
      session_id: 'sess-1',
      'git-protocol': 'version=2',
      'x-github-api-version': '2022-11-28',
      'if-none-match': '"etag-1"',
      'x-unknown-custom': 'dropped',
    });

    expect(sanitizeRequestHeaders(claudeRoute, dirty, 'POST')).toEqual({
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'prompt-caching-2024-07-31',
      'x-stainless-lang': 'ts',
    });
    expect(sanitizeRequestHeaders(codexRoute, dirty, 'POST')).toEqual({
      'content-type': 'application/json',
      'x-stainless-lang': 'ts',
      'openai-beta': 'responses=v1',
      originator: 'codex_cli_rs',
      session_id: 'sess-1',
    });
    expect(sanitizeRequestHeaders(gitRoute, dirty, 'POST')).toEqual({
      'content-type': 'application/json',
      'git-protocol': 'version=2',
    });
    expect(sanitizeRequestHeaders(ghRoute, dirty, 'GET')).toEqual({
      'content-type': 'application/json',
      'x-github-api-version': '2022-11-28',
      'if-none-match': '"etag-1"',
    });
  });

  it('sanitizes response headers and strips content-length only on /git/*', () => {
    const gitRoute = parseSessionProxyRoute('POST', '/git/sprocket/catalog-portal/git-upload-pack');
    const ghRoute = parseSessionProxyRoute('GET', '/api/v3/user');
    if (gitRoute.kind !== 'git' || ghRoute.kind !== 'github-rest') throw new Error('bad route');

    const upstream: Array<[string, string]> = [
      ['content-type', 'application/json'],
      ['content-encoding', 'gzip'],
      ['content-length', '1234'],
      ['etag', '"abc"'],
      ['connection', 'keep-alive'],
      ['transfer-encoding', 'chunked'],
      ['set-cookie', 'gh_sess=secret'],
      ['www-authenticate', 'Basic realm="GitHub"'],
      ['x-request-id', 'upstream-id'],
      ['proxy-authenticate', 'Basic'],
      ['location', 'https://api.github.com/elsewhere'],
    ];

    const ghHeaders = sanitizeResponseHeaders(ghRoute, upstream);
    expect(ghHeaders.get('content-encoding')).toBe('gzip');
    expect(ghHeaders.get('content-length')).toBe('1234');
    expect(ghHeaders.get('etag')).toBe('"abc"');
    for (const stripped of [
      'connection',
      'transfer-encoding',
      'set-cookie',
      'www-authenticate',
      'x-request-id',
      'proxy-authenticate',
      'location',
    ]) {
      expect(ghHeaders.get(stripped)).toBeNull();
    }

    const gitHeaders = sanitizeResponseHeaders(gitRoute, upstream);
    expect(gitHeaders.get('content-length')).toBeNull();
    expect(gitHeaders.get('content-encoding')).toBe('gzip');
  });
});

describe('rewriteGitHubRedirectLocation', () => {
  const origin = 'https://api.github.com';
  const reqUrl = 'https://api.github.com/repos/sprocket/catalog-portal/tarball/main';

  it('rewrites same-origin redirects to /api/v3/...', () => {
    expect(
      rewriteGitHubRedirectLocation(
        301,
        'https://api.github.com/repositories/12345/pulls?state=open',
        reqUrl,
        origin,
      ),
    ).toBe('/api/v3/repositories/12345/pulls?state=open');
    expect(rewriteGitHubRedirectLocation(307, '/repositories/12345', reqUrl, origin)).toBe(
      '/api/v3/repositories/12345',
    );
  });

  it('passes 302 redirects to known GitHub signed download hosts through', () => {
    for (const target of [
      'https://objects.githubusercontent.com/github-production-release-asset/1?sig=abc',
      'https://codeload.github.com/sprocket/catalog-portal/legacy.tar.gz/main?token=signed',
      'https://pipelinesghubeus1.actions.githubusercontent.com/logs/1?sig=xyz',
    ]) {
      expect(rewriteGitHubRedirectLocation(302, target, reqUrl, origin)).toBe(target);
      // Only 302 is passed through to external hosts; 307/308 could replay bodies/methods.
      expect(rewriteGitHubRedirectLocation(307, target, reqUrl, origin)).toBeNull();
    }
  });

  it('refuses unknown hosts, non-https external redirects, credentials, and traversal', () => {
    for (const bad of [
      null,
      '',
      'https://evil.example/steal',
      'http://objects.githubusercontent.com/insecure',
      'https://user:pass@objects.githubusercontent.com/file',
      'https://api.github.com/repos/%2e%2e/other',
      'https://objects.githubusercontent.com.evil.example/file',
    ]) {
      expect(rewriteGitHubRedirectLocation(302, bad, reqUrl, origin)).toBeNull();
    }
  });
});

describe('runDoorRoute and runDoorMaxBytes', () => {
  it('maps every route to a static template with no dynamic segments', () => {
    expect(runDoorRoute('/mcp/linear')).toBe('/mcp/{server}');
    expect(runDoorRoute('/model/claude/v1/messages')).toBe('/model/claude/v1/*');
    expect(runDoorRoute('/model/codex/v1/responses')).toBe('/model/codex/v1/*');
    expect(runDoorRoute('/git/sprocket/catalog-portal.git/info/refs')).toBe('/git/{repo}');
    expect(runDoorRoute('/git/sprocket/catalog-portal/git-receive-pack')).toBe('/git/{repo}');
    expect(runDoorRoute('/api/v3')).toBe('/api/v3/*');
    expect(runDoorRoute('/api/v3/repos/sprocket/catalog-portal/pulls')).toBe('/api/v3/*');
    expect(runDoorRoute('/api/graphql')).toBe('/api/graphql');
    expect(runDoorRoute('/model/claude/v1/../admin')).toBe('unknown');
    expect(runDoorRoute('/model/claude/v2/messages')).toBe('unknown');
    expect(runDoorRoute('/elsewhere')).toBe('unknown');
  });

  it('assigns route-aware request body size limits', () => {
    expect(runDoorMaxBytes('/mcp/linear')).toBe(LIMITS.messageBytes);
    expect(runDoorMaxBytes('/model/claude/v1/messages')).toBe(32 * 1024 * 1024);
    expect(runDoorMaxBytes('/model/codex/v1/responses')).toBe(32 * 1024 * 1024);
    expect(runDoorMaxBytes('/api/v3/repos/sprocket/catalog-portal/issues')).toBe(32 * 1024 * 1024);
    expect(runDoorMaxBytes('/api/graphql')).toBe(32 * 1024 * 1024);
    expect(runDoorMaxBytes('/git/sprocket/catalog-portal.git/git-receive-pack')).toBe(
      100 * 1024 * 1024,
    );
    expect(runDoorMaxBytes('/unknown')).toBe(LIMITS.initializeBytes);
  });
});
