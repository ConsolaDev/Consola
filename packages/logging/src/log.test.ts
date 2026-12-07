import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLog, inRequest } from './index.ts';
import { memoryLog } from './testing.ts';

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('a line', () => {
  it('is one JSON object: level label, ISO time, service, msg and the fields', () => {
    const { log, lines, text } = memoryLog({ service: 'relay' });
    log.warn('call refused', { connectionId: 'c1', count: 2 });
    log.info('call made');

    expect(text().split('\n')).toHaveLength(3);
    const [line] = lines();
    expect(line).toEqual({
      level: 'warn',
      time: expect.stringMatching(ISO_TIME),
      service: 'relay',
      msg: 'call refused',
      connectionId: 'c1',
      count: 2,
    });
  });

  it('names its level by label', () => {
    const { log, lines } = memoryLog({ service: 'runner' });
    log.debug('d');
    log.info('i');
    log.warn('w');
    log.error('e');
    expect(lines().map((line) => line.level)).toEqual(['debug', 'info', 'warn', 'error']);
  });

  it('is written only at or above the level, LOG_LEVEL when none is given, else info', () => {
    const write = (level?: string) => {
      const written: string[] = [];
      const log = createLog({
        service: 's',
        level,
        destination: { write: (line) => void written.push(line) },
      });
      log.debug('d');
      log.info('i');
      log.warn('w');
      return written.map((line) => (JSON.parse(line) as { msg: string }).msg);
    };
    expect(write('warn')).toEqual(['w']);
    expect(write()).toEqual(['i', 'w']);
    vi.stubEnv('LOG_LEVEL', 'debug');
    expect(write()).toEqual(['d', 'i', 'w']);
  });

  it("carries a child's fields", () => {
    const { log, lines } = memoryLog({ service: 'cloud-api' });
    log.child({ sessionId: 's1' }).child({ runnerId: 'r1' }).info('claimed');
    expect(lines()[0]).toMatchObject({ sessionId: 's1', runnerId: 'r1', msg: 'claimed' });
  });

  it('carries the request id inside inRequest, across awaits, and none outside it', async () => {
    const { log, lines } = memoryLog();
    log.info('before');
    await inRequest('req-1', async () => {
      log.info('inside');
      await new Promise((resolve) => setTimeout(resolve, 1));
      log.info('after an await');
    });
    log.info('outside');

    const ids = lines().map((line) => line.requestId);
    expect(ids).toEqual([undefined, 'req-1', 'req-1', undefined]);
  });
});

describe('err', () => {
  it('keeps the name, message, stack and cause chain', () => {
    const { log, lines } = memoryLog();
    const cause = new TypeError('socket closed');
    log.error('sync failed', { err: new Error('push refused', { cause }) });

    const err = lines()[0]?.err as Record<string, unknown>;
    expect(err).toMatchObject({ type: 'Error', message: 'push refused' });
    expect(err.stack).toEqual(expect.stringContaining('Error: push refused'));
    expect(err.cause).toMatchObject({ type: 'TypeError', message: 'socket closed' });
    expect((err.cause as Record<string, unknown>).stack).toEqual(
      expect.stringContaining('TypeError: socket closed'),
    );
  });

  it('is logged when what was thrown is no Error', () => {
    const { log, lines } = memoryLog();
    log.error('failed', { err: 'boom' });
    log.error('failed', { err: 42 });
    log.error('failed', { err: { code: 'E_PIPE' } });
    expect(lines().map((line) => line.err)).toEqual([
      'boom',
      42,
      { type: 'Object', code: 'E_PIPE' },
    ]);
  });

  it('leaves out every property but its class, message, stack, code and causes', () => {
    const { log, text, lines } = memoryLog();
    const unknownToken = 'tok_unlisted_0000';
    const deep = Object.assign(new Error('upstream said 401'), {
      code: 'E_AUTH',
      response: { request: { headers: { 'x-custom-auth': unknownToken } }, body: unknownToken },
    });
    log.error('call failed', { err: new AggregateError([deep], 'all failed', { cause: deep }) });

    expect(text()).not.toContain(unknownToken);
    expect(lines()[0]?.err).toMatchObject({
      type: 'AggregateError',
      message: 'all failed',
      cause: { type: 'Error', message: 'upstream said 401', code: 'E_AUTH' },
      errors: [{ type: 'Error', message: 'upstream said 401', code: 'E_AUTH' }],
    });
  });

  it("leaves out a query's values, which follow its first line, keeping its SQLSTATE", () => {
    class DrizzleQueryError extends Error {
      readonly query: string;
      readonly params: unknown[];
      constructor(query: string, params: unknown[], cause: unknown) {
        super(`Failed query: ${query}\nparams: ${params.join(',')}`, { cause });
        this.query = query;
        this.params = params;
      }
    }
    const driverError = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
      detail: 'Key (branch)=(checkout-of-a-secret-plan) already exists.',
    });
    const { log, text, lines } = memoryLog();
    const query = 'insert into "session" ("branch", "note") values ($1, $2)';
    log.error('the store failed', {
      err: new DrizzleQueryError(
        query,
        ['checkout-of-a-secret-plan', 'a private note'],
        driverError,
      ),
    });

    expect(text()).not.toContain('checkout-of-a-secret-plan');
    expect(text()).not.toContain('a private note');
    const err = lines()[0]?.err as { message: string; stack: string; cause: unknown };
    expect(err.message).toBe(`Failed query: ${query}`);
    expect(err.stack).toMatch(/^Error: Failed query: insert into "session"/);
    expect(err.stack).toMatch(/\n\s+at /);
    expect(err.cause).toMatchObject({
      type: 'Error',
      message: 'duplicate key value violates unique constraint',
      code: '23505',
    });
  });

  it('cuts a chain of causes off past five', () => {
    const { log, lines } = memoryLog();
    let error = new Error('cause 0');
    for (let i = 1; i <= 8; i++) error = new Error(`cause ${i}`, { cause: error });
    log.error('deep', { err: error });

    let depth = 0;
    let at = lines()[0]?.err as { cause?: unknown } | undefined;
    while (at?.cause !== undefined) {
      depth++;
      at = at.cause as { cause?: unknown };
    }
    expect(depth).toBe(5);
  });

  it('is scrubbed in its message, stack and cause', () => {
    const secret = 'sk-live-0123456789';
    const { log, text, lines } = memoryLog({ service: 'runner', secrets: () => [secret] });
    const cause = new Error(`git push with ${secret} refused: Bearer abcdefghijk`);
    log.error('push failed', {
      err: new Error('fetch https://u:pw12345678@example.com/y?token=abc123secret failed', {
        cause,
      }),
    });

    expect(text()).not.toContain(secret);
    expect(text()).not.toContain('pw12345678');
    expect(text()).not.toContain('abc123secret');
    expect(text()).not.toContain('abcdefghijk');
    const err = lines()[0]?.err as { message: string; stack: string; cause: { message: string } };
    expect(err.message).toBe('fetch https://[redacted]@example.com/y?[redacted] failed');
    expect(err.stack).toContain('fetch https://[redacted]@example.com/y?[redacted] failed');
    expect(err.cause.message).toBe('git push with [redacted] refused: Bearer [redacted]');
  });
});

describe('redaction by key', () => {
  const keys = [
    'authorization',
    'proxy-authorization',
    'cookie',
    'set-cookie',
    'x-api-key',
    'headers',
    'token',
    'accessToken',
    'refreshToken',
    'idToken',
    'secret',
    'clientSecret',
    'signingSecret',
    'password',
    'apiKey',
    'privateKey',
    'pass',
    'grant',
    'ticket',
    'credential',
    'credentials',
    'hostHeaders',
    'gitToken',
    'botToken',
    'modelKey',
    'sessionSecrets',
  ];

  it.each(keys)('replaces %s at the top level, one level deep and two levels deep', (key) => {
    const { log, lines } = memoryLog();
    const value = { nested: 'x' };
    log.info('m', { [key]: value, a: { [key]: value, b: { [key]: value } } });
    expect(lines()[0]).toMatchObject({
      [key]: '[redacted]',
      a: { [key]: '[redacted]', b: { [key]: '[redacted]' } },
    });
  });

  it('replaces a key in an array element and in a child binding', () => {
    const { log, lines } = memoryLog();
    log.child({ token: 'bound' }).info('m', { calls: [{ authorization: 'Basic x' }] });
    expect(lines()[0]).toMatchObject({
      token: '[redacted]',
      calls: [{ authorization: '[redacted]' }],
    });
  });

  it('leaves other keys alone', () => {
    const { log, lines } = memoryLog();
    log.info('m', { sessionId: 's1', tokenCount: 3, a: { status: 'ok' } });
    expect(lines()[0]).toMatchObject({ sessionId: 's1', tokenCount: 3, a: { status: 'ok' } });
  });
});

describe('scrubbing every line', () => {
  it('replaces a secret in its raw, URL-encoded and JSON-escaped forms, in the message and the fields', () => {
    const secret = 'pa"ss/word with space';
    const { log, text } = memoryLog({ service: 'test', secrets: () => [secret] });
    log.info(`raw ${secret}`, {
      encoded: `https://example.com/p/${encodeURIComponent(secret)}`,
      nested: { raw: secret },
    });
    expect(text()).not.toContain(JSON.stringify(secret).slice(1, -1));
    expect(text()).not.toContain(encodeURIComponent(secret));
    expect(text()).not.toContain('word with space');
  });

  it('takes out a secret however short, but never an empty one', () => {
    const { log, lines } = memoryLog({ service: 'test', secrets: () => ['pw1', ''] });
    log.info('the password pw1 was refused');
    expect(lines()[0]?.msg).toBe('the password [redacted] was refused');
  });

  it('honours a set of secrets that changes', () => {
    const secrets = new Set<string>();
    const { log, messages } = memoryLog({ service: 'test', secrets: () => secrets });
    log.info('session key key-0000-aaaa');
    secrets.add('key-0000-aaaa');
    log.info('session key key-0000-aaaa');
    secrets.delete('key-0000-aaaa');
    secrets.add('key-1111-bbbb');
    log.info('session key key-1111-bbbb');
    expect(messages()).toEqual([
      'session key key-0000-aaaa',
      'session key [redacted]',
      'session key [redacted]',
    ]);
  });

  it.each([
    [
      'a URL query string',
      'GET https://api.example.com/v1/x?page=2&grant=g1 done',
      'GET https://api.example.com/v1/x?[redacted] done',
    ],
    [
      'a credential parameter on a bare path',
      'GET /open?consola_link_grant=g1&x=1',
      'GET /open?consola_link_grant=[redacted]&x=1',
    ],
    [
      "a socket's ticket or pass on a bare path",
      'GET /ws?wsTicket=t1&pass=p1&ticket=t2',
      'GET /ws?wsTicket=[redacted]&pass=[redacted]&ticket=[redacted]',
    ],
    [
      'every credential parameter',
      '/a?grant=1&token=2&access_token=3&code=4&state=5&key=6&sig=7&signature=8&secret=9&password=10',
      '/a?grant=[redacted]&token=[redacted]&access_token=[redacted]&code=[redacted]&state=[redacted]&key=[redacted]&sig=[redacted]&signature=[redacted]&secret=[redacted]&password=[redacted]',
    ],
    [
      'URL user info',
      'cloning https://x-access-token:ghs_abc123@github.com/o/r.git',
      'cloning https://[redacted]@github.com/o/r.git',
    ],
    ['a Bearer credential', 'sent Bearer eyJhbGciOi.payload.sig-_~+/=', 'sent Bearer [redacted]'],
    ['a Basic credential', 'sent Basic dXNlcjpwYXNz==', 'sent Basic [redacted]'],
    [
      'the query of a URL glued to a long word',
      `${'x'.repeat(40)}https://h.example/p?token=t1 done`,
      `${'x'.repeat(40)}https://h.example/p?[redacted] done`,
    ],
  ])('replaces %s', (_, message, scrubbed) => {
    const { log, lines } = memoryLog();
    log.info(message, { field: message });
    expect(lines()[0]).toMatchObject({ msg: scrubbed, field: scrubbed });
  });

  it.each([
    ['a word', 'a'.repeat(512 * 1024)],
    ['base64', 'Zm9v'.repeat(128 * 1024)],
    ['scheme characters', 'ab+c.d-'.repeat(75 * 1024)],
    ['one URL', `https://${'a'.repeat(512 * 1024)}`],
    ['URLs end to end', 'a://'.repeat(128 * 1024)],
  ])('scrubs half a mebibyte of %s with no space in it within a second', (_, message) => {
    const { log, lines } = memoryLog();
    const started = performance.now();
    log.info(message);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(lines()).toHaveLength(1);
  });

  it('keeps the line valid JSON when a URL sits beside escaped characters', () => {
    const { log, lines } = memoryLog();
    log.info('said "https://h.example/x?token=t1"\nthen "/y?grant=g2"');
    expect(lines()[0]?.msg).toBe(
      'said "https://h.example/x?[redacted]"\nthen "/y?grant=[redacted]"',
    );
  });
});
