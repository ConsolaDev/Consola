import {
  AGENT_RUN_SUMMARY_MAX,
  DISPATCHED_SUMMARY_MAX,
  CONVERSATION_RECORD_LINE_MAX_BYTES,
  REDACTED,
  readAgentRunReport,
  SESSION_TEMPLATE,
} from '@consola/runner-protocol';
import type { AgentRun, SessionStart } from '@consola/runner-protocol';
import { describe, expect, it } from 'vite-plus/test';
import {
  AGENT_RUN_FILE,
  AGENT_RUN_RELAY_TOKENS_FILE,
  agentRunFilesFor,
  cellUrlProblem,
  EndedSessions,
  HostLineBuffer,
  harnessesFromEnv,
  JsonScrubber,
  lifetimeStopAfterMs,
  MAX_ENDED_SESSIONS,
  MAX_ERROR_LENGTH,
  MAX_LINE_BYTES,
  MAX_OTHER_LINE_BYTES,
  offerRefusal,
  Pings,
  RECONNECT_CAP_MS,
  RECORD_LINE_START,
  RUNNER_SECRET_VARIABLES,
  readRepositories,
  reconnectDelayMs,
  SANDBOX_LEASE_RENEW_SECONDS,
  SANDBOX_LEASE_SECONDS,
  SESSION_START_ARGV,
  STDERR_TAIL_LENGTH,
  StderrTail,
  sandboxEnvFor,
  sessionSecretValuesOf,
  sandboxLifetimeSeconds,
  sandboxLinkRefusal,
  scrubSecrets,
  scrubUpdate,
  SECRET_FRAGMENT_MIN,
  sessionTemplateFrom,
  updateForExit,
  updateForLine,
  utf8Length,
} from './runnerDecisions.ts';
import type { SandboxEnd } from './runnerDecisions.ts';

const ID = 'session-sprocket-1';

describe('harnessesFromEnv', () => {
  it('offers claude for an Anthropic key', () => {
    expect(harnessesFromEnv({ ANTHROPIC_API_KEY: 'k' })).toEqual(['claude']);
  });

  it('offers codex for an OpenAI key', () => {
    expect(harnessesFromEnv({ OPENAI_API_KEY: 'k' })).toEqual(['codex']);
  });

  it('offers both for both keys, in the protocol order', () => {
    expect(harnessesFromEnv({ OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'a' })).toEqual([
      'claude',
      'codex',
    ]);
  });

  it('offers nothing with no key, or an empty one', () => {
    expect(harnessesFromEnv({})).toEqual([]);
    expect(harnessesFromEnv({ ANTHROPIC_API_KEY: '', OPENAI_API_KEY: undefined })).toEqual([]);
  });
});

describe('readRepositories', () => {
  it('reads a comma-separated list of owner/name, trimming spaces', () => {
    expect(readRepositories('sprocket/catalog-portal, sprocket/acme.web')).toEqual({
      ok: true,
      repositories: ['sprocket/catalog-portal', 'sprocket/acme.web'],
    });
  });

  it('keeps each repository once', () => {
    expect(readRepositories('sprocket/a,sprocket/a')).toEqual({
      ok: true,
      repositories: ['sprocket/a'],
    });
  });

  it.each([
    ['nothing', undefined],
    ['an empty list', ' , '],
  ])('refuses %s', (_case, value) => {
    expect(readRepositories(value)).toMatchObject({ ok: false });
  });

  it.each(['sprocket', 'sprocket/..', 'sprocket/.git', 'https://github.com/sprocket/a'])(
    'refuses %s, naming it',
    (repository) => {
      const read = readRepositories(`sprocket/a,${repository}`);
      expect(read.ok).toBe(false);
      if (!read.ok) expect(read.problem).toContain(repository);
    },
  );
});

describe('cellUrlProblem', () => {
  it.each([
    'wss://eu.cells.sprocket.test/api/runner',
    'ws://127.0.0.1:3101/api/runner',
    'ws://127.4.5.6/api/runner',
    'ws://localhost:3101/api/runner',
    'ws://[::1]:3101/api/runner',
  ])('takes %s', (url) => {
    expect(cellUrlProblem(url)).toBeNull();
  });

  it.each([
    ['ws: to a host that is not loopback', 'ws://eu.cells.sprocket.test/api/runner', /loopback/],
    ['ws: to a LAN address', 'ws://192.168.1.20:3101/api/runner', /loopback/],
    ['http:', 'https://eu.cells.sprocket.test/api/runner', /wss:/],
    ['no address at all', 'sprocket', /--cell-url/],
    ['user info', 'wss://runner:secret@eu.cells.sprocket.test/api/runner', /credentials/],
    ['a query', 'wss://eu.cells.sprocket.test/api/runner?token=sprocket', /query/],
    ['a fragment', 'wss://eu.cells.sprocket.test/api/runner#sprocket', /fragment/],
  ])('refuses %s', (_case, url, problem) => {
    expect(cellUrlProblem(url)).toMatch(problem);
  });

  it('never quotes user info it refuses', () => {
    expect(cellUrlProblem('wss://runner:s3cret@eu.cells.sprocket.test/x')).not.toContain('s3cret');
  });
});

describe('HostLineBuffer', () => {
  it('joins a line split across chunks', () => {
    const buffer = new HostLineBuffer();
    expect(buffer.push('{"type":"re')).toEqual([]);
    expect(buffer.push('ady","port":4100}\n')).toEqual(['{"type":"ready","port":4100}']);
  });

  it('splits two lines in one chunk', () => {
    const buffer = new HostLineBuffer();
    expect(buffer.push('{"type":"title","title":"a"}\n{"type":"exit","reason":"idle"}\n')).toEqual([
      '{"type":"title","title":"a"}',
      '{"type":"exit","reason":"idle"}',
    ]);
  });

  it('keeps an unfinished line for the next chunk, and drops empty lines and a carriage return', () => {
    const buffer = new HostLineBuffer();
    expect(buffer.push('\n\r\n{"type":"ready","port":1}\r\n{"type"')).toEqual([
      '{"type":"ready","port":1}',
    ]);
    expect(buffer.push(':"exit","reason":"idle"}\n')).toEqual(['{"type":"exit","reason":"idle"}']);
  });

  it('drops a line longer than it keeps, up to its end, and reads the next one', () => {
    const buffer = new HostLineBuffer();
    expect(buffer.push('x'.repeat(MAX_LINE_BYTES))).toEqual([]);
    expect(buffer.push('more\n{"type":"ready","port":2}\n')).toEqual(['{"type":"ready","port":2}']);
  });

  it("reads a record line up to the protocol's longest, in bytes", () => {
    expect(MAX_LINE_BYTES).toBe(CONVERSATION_RECORD_LINE_MAX_BYTES);
    const start = `${RECORD_LINE_START}event","event":"`;
    const longest = `${start}${'x'.repeat(MAX_LINE_BYTES - start.length - 2)}"}`;
    expect(longest.length).toBe(MAX_LINE_BYTES);
    const buffer = new HostLineBuffer();
    expect(buffer.push(`${longest}\r`)).toEqual([]);
    expect(buffer.push('\n')).toEqual([longest]);
    expect(buffer.push(`${longest}x\n`)).toEqual([]);
  });

  it('reads any other line up to 64 KiB, however it arrives', () => {
    expect(MAX_OTHER_LINE_BYTES).toBe(64 * 1024);
    const shell = '{"type":"title","title":""}';
    const title = `${shell.slice(0, -2)}${'t'.repeat(MAX_OTHER_LINE_BYTES - shell.length)}"}`;
    expect(title.length).toBe(MAX_OTHER_LINE_BYTES);
    const buffer = new HostLineBuffer();
    expect(buffer.push(`${title}\n`)).toEqual([title]);
    expect(buffer.push(`${title}x\n`)).toEqual([]);
    // Split, before its start can tell: held as a record line's start until it cannot be one.
    expect(buffer.push('{"ty')).toEqual([]);
    expect(buffer.push(`pe":"title","title":"${'t'.repeat(MAX_OTHER_LINE_BYTES)}`)).toEqual([]);
    expect(buffer.push('"}\n{"type":"ready","port":3}\n')).toEqual(['{"type":"ready","port":3}']);
  });

  it('reads a record line of megabytes in small chunks in time that grows with its length, not its square', () => {
    const start = `${RECORD_LINE_START}event","event":"`;
    const line = `${start}${'x'.repeat(4_000_000 - start.length - 2)}"}`;
    const buffer = new HostLineBuffer();
    const began = performance.now();
    let read: string[] = [];
    for (let at = 0; at < line.length; at += 512) {
      read = read.concat(buffer.push(line.slice(at, at + 512)));
    }
    read = read.concat(buffer.push('\n'));
    const took = performance.now() - began;
    expect(read).toEqual([line]);
    // A line grown and read again at every chunk took about two seconds here.
    expect(took).toBeLessThan(100);
  });

  it('keeps the 64 KiB of any other line however small the chunks it comes in', () => {
    const shell = '{"type":"title","title":""}';
    const title = `${shell.slice(0, -2)}${'t'.repeat(MAX_OTHER_LINE_BYTES - shell.length)}"}`;
    const inChunks = (text: string, size: number) => {
      const buffer = new HostLineBuffer();
      let read: string[] = [];
      for (let at = 0; at < text.length; at += size) {
        read = read.concat(buffer.push(text.slice(at, at + size)));
      }
      return read.concat(buffer.push('\n{"type":"ready","port":4}\n'));
    };
    for (const size of [1, 7, 512]) {
      expect(inChunks(title, size)).toEqual([title, '{"type":"ready","port":4}']);
      expect(inChunks(`${title}x`, size)).toEqual(['{"type":"ready","port":4}']);
    }
  });

  it('counts a line in bytes of UTF-8, never in UTF-16 code units', () => {
    // Three bytes each (U+20AC), and four for a character outside the BMP (two code units).
    const buffer = new HostLineBuffer({ otherMaxBytes: 12 });
    expect(buffer.push('€€€€\n')).toEqual(['€€€€']);
    expect(buffer.push('€€€€€\n')).toEqual([]);
    expect(buffer.push('😀😀😀\n')).toEqual(['😀😀😀']);
    expect(buffer.push('😀😀😀😀x\n')).toEqual([]);
    // Split across chunks, counted the same, and the next line read.
    expect(buffer.push('€€')).toEqual([]);
    expect(buffer.push('€€€')).toEqual([]);
    expect(buffer.push('€\n{"a":1}\n')).toEqual(['{"a":1}']);
  });
});

describe('utf8Length', () => {
  it('counts what an encoder writes', () => {
    for (const text of ['', 'ascii', 'ñ', '€', '😀', 'a\u{10FFFF}b', '\ud800', 'x\udc00y']) {
      expect(utf8Length(text)).toBe(new TextEncoder().encode(text).length);
    }
  });
});

describe('sandboxLinkRefusal', () => {
  const ready = {
    ready: true,
    over: false,
    hostPort: 7420,
    asked: new Set<number>(),
    reserved: [49_983],
  };

  it("exposes a port of a ready session's sandbox that it has not asked for", () => {
    expect(sandboxLinkRefusal(ready, 5173)).toBeNull();
  });

  it.each([
    ['before ready', { ...ready, ready: false }, 5173, /not ready/],
    ['once the session is over', { ...ready, over: true }, 5173, /ended/],
    ["for the host's own port", ready, 7420, /host's own port/],
    ["for a port the provider's own service holds", ready, 49_983, /provider's own service/],
    [
      "for a port the protocol names a provider's, whatever this provider names",
      { ...ready, reserved: [] },
      49_983,
      /provider's own service/,
    ],
    ['for another port this provider names its own', { ...ready, reserved: [4] }, 4, /provider's/],
    ['for a port asked for before', { ...ready, asked: new Set([5173]) }, 5173, /before/],
    [
      'past the most a session may link',
      { ...ready, asked: new Set([1, 2, 3, 4, 5, 6, 7, 8]) },
      5173,
      /8 links already/,
    ],
  ])('refuses %s, in words for the log', (_name, facts, port, reason) => {
    expect(sandboxLinkRefusal(facts, port)).toMatch(reason);
  });

  it('carries a link through scrubUpdate whole', () => {
    const link = { port: 5173, url: 'https://5173-x.e2b.app', headers: {}, endsBy: 1_800_000_000 };
    expect(scrubUpdate({ type: 'session.update', sessionId: 's', link }, ['secret'])).toEqual({
      type: 'session.update',
      sessionId: 's',
      link,
    });
  });
});

describe('updateForLine', () => {
  it('turns a title into a title update', () => {
    expect(updateForLine(ID, '{"type":"title","title":"Sprocket catalog"}')).toEqual({
      type: 'session.update',
      sessionId: ID,
      title: 'Sprocket catalog',
    });
  });

  it("turns the start script's clone-failed into a failure with its message", () => {
    expect(
      updateForLine(ID, '{"type":"exit","reason":"clone-failed","message":"Repository not found"}'),
    ).toEqual({
      type: 'session.update',
      sessionId: ID,
      status: 'failed',
      error: 'Repository not found',
    });
  });

  it("turns an agent run's line into its report", () => {
    const report = {
      state: 'working',
      summary: 'Dispatched two.',
      agents: [{ id: 'thread-2', agent: 'reviewer', status: 'working' }],
    };
    expect(updateForLine(ID, JSON.stringify({ type: 'agent-run', ...report }))).toEqual({
      type: 'session.update',
      sessionId: ID,
      agentRun: report,
    });
  });

  it.each([
    ['ready, which the runner answers once it has the address', '{"type":"ready","port":4100}'],
    ['an agent run line it cannot read', '{"type":"agent-run","state":"paused"}'],
    ['a status', '{"type":"status","status":"working"}'],
    ['a dev pass', '{"type":"dev-pass","pass":"a.b.c","expiresInSeconds":43200}'],
    ["the host's own exit", '{"type":"exit","reason":"idle"}'],
    ['an empty title', '{"type":"title","title":""}'],
    ['an unknown line', '{"type":"hello"}'],
    ['a line that is not JSON', 'consola-host: warning'],
    ['a line that is not an object', '7'],
  ])('says nothing for %s', (_case, line) => {
    expect(updateForLine(ID, line)).toBeNull();
  });
});

describe('updateForExit', () => {
  const ended = (end: Partial<SandboxEnd>): SandboxEnd => ({
    exitCode: 0,
    sawExitLine: false,
    stoppedByRunner: false,
    lastStderrLine: null,
    ready: true,
    stopRequested: false,
    ...end,
  });

  it('is stopped for exit 0 after an exit line', () => {
    expect(updateForExit(ID, ended({ exitCode: 0, sawExitLine: true }))).toEqual({
      type: 'session.update',
      sessionId: ID,
      status: 'stopped',
    });
  });

  it('is failed with the last stderr line for a non-zero exit with no exit line', () => {
    expect(
      updateForExit(
        ID,
        ended({ exitCode: 1, lastStderrLine: 'consola-host: Cannot listen on 0.0.0.0:7420' }),
      ),
    ).toEqual({
      type: 'session.update',
      sessionId: ID,
      status: 'failed',
      error: 'consola-host: Cannot listen on 0.0.0.0:7420',
    });
  });

  it('names the exit code when a non-zero exit left nothing on stderr', () => {
    expect(updateForExit(ID, ended({ exitCode: 3 }))).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('3'),
    });
  });

  it("is stopped when the sandbox ended after the runner's own stop", () => {
    expect(updateForExit(ID, ended({ exitCode: null, stoppedByRunner: true }))).toEqual({
      type: 'session.update',
      sessionId: ID,
      status: 'stopped',
    });
  });

  it('is failed, saying the sandbox ended, for any other end by a signal', () => {
    expect(updateForExit(ID, ended({ exitCode: null }))).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/sandbox ended/),
    });
  });

  it('is failed for exit 0 with no exit line: the host ends that way only when something else stopped it', () => {
    expect(updateForExit(ID, ended({ exitCode: 0 }))).toMatchObject({
      status: 'failed',
      error: expect.any(String),
    });
  });

  it('is stopped whenever the cell asked for the stop, ready or not', () => {
    for (const ready of [true, false]) {
      expect(
        updateForExit(
          ID,
          ended({ exitCode: null, stoppedByRunner: true, stopRequested: true, ready }),
        ),
      ).toMatchObject({ status: 'stopped' });
    }
  });

  it.each([
    ['exit 0 after an exit line', { exitCode: 0, sawExitLine: true }],
    ["a signal after the runner's own stop", { exitCode: null, stoppedByRunner: true }],
    ['a signal', { exitCode: null }],
    ['a non-zero exit', { exitCode: 1, lastStderrLine: 'fatal: Repository not found' }],
    ['exit 0', { exitCode: 0 }],
  ])(
    'is failed for an end before ready the cell did not ask for: %s',
    (_case, end: Partial<SandboxEnd>) => {
      const update = updateForExit(ID, ended({ ...end, ready: false }));
      expect(update.status).toBe('failed');
      expect(update.error).toEqual(expect.any(String));
    },
  );

  it('keeps the last stderr line when the host failed before it was ready', () => {
    expect(
      updateForExit(ID, ended({ exitCode: 1, ready: false, lastStderrLine: 'fatal: no repo' })),
    ).toMatchObject({ status: 'failed', error: 'fatal: no repo' });
  });
});

/** A token as GitHub writes them, and an API key: long enough that a piece of one gives it away. */
const GIT_TOKEN = 'ghp_sprocketGitTokenAbCdEf0123456789';
const API_KEY = 'sk-ant-api03-sprocketKeyZyXwVu9876543210';

/** No piece of `secret` eight characters or longer is in `text`. */
const expectNoPieceOf = (text: string, secret: string) => {
  for (let start = 0; start + 8 <= secret.length; start += 1) {
    expect(text).not.toContain(secret.slice(start, start + 8));
  }
};

describe('StderrTail', () => {
  it('answers the last line that holds text', () => {
    const tail = new StderrTail();
    tail.push('consola-host: warning: turns in /workspace/repo load…\n');
    tail.push('consola-host: Cannot listen');
    tail.push(' on 0.0.0.0:7420: EADDRINUSE.\n\n  \n');
    expect(tail.lastLine()).toBe('consola-host: Cannot listen on 0.0.0.0:7420: EADDRINUSE.');
  });

  it('answers null for nothing written', () => {
    expect(new StderrTail().lastLine()).toBeNull();
    const blank = new StderrTail();
    blank.push('\n  \n');
    expect(blank.lastLine()).toBeNull();
  });

  it('keeps a bounded tail, however much is written', () => {
    const tail = new StderrTail();
    for (let each = 0; each < 1000; each += 1) tail.push(`${'x'.repeat(1000)}\n`);
    tail.push(`${'y'.repeat(MAX_ERROR_LENGTH * 3)}\n`);
    const last = tail.lastLine() ?? '';
    expect(last.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH);
    expect(last.startsWith('y')).toBe(true);
  });

  it('takes a secret out of the line', () => {
    const tail = new StderrTail([GIT_TOKEN, API_KEY]);
    tail.push(`fatal: Authentication failed (${GIT_TOKEN}, ${API_KEY})\n`);
    expect(tail.lastLine()).toBe('fatal: Authentication failed ([redacted], [redacted])');
  });

  it('takes out a secret split across two chunks, wherever it is split', () => {
    for (let at = 1; at < GIT_TOKEN.length; at += 1) {
      const tail = new StderrTail([GIT_TOKEN]);
      tail.push(`fatal: token ${GIT_TOKEN.slice(0, at)}`);
      tail.push(`${GIT_TOKEN.slice(at)} refused\n`);
      expect(tail.lastLine()).toBe('fatal: token [redacted] refused');
    }
  });

  it('takes out a secret written one character at a time', () => {
    const tail = new StderrTail([GIT_TOKEN]);
    for (const character of `token=${GIT_TOKEN}\n`) tail.push(character);
    expect(tail.lastLine()).toBe('token=[redacted]');
  });

  it('leaves no piece of a secret that straddles the start of the tail it keeps', () => {
    for (const offset of [1, 8, GIT_TOKEN.length - 1]) {
      const tail = new StderrTail([GIT_TOKEN]);
      tail.push(`${GIT_TOKEN}${'y'.repeat(STDERR_TAIL_LENGTH - offset)}`);
      tail.push('\n');
      expectNoPieceOf(tail.lastLine() ?? '', GIT_TOKEN);
    }
  });

  it('leaves no piece of a secret that straddles the length an error is cut to', () => {
    for (const before of [MAX_ERROR_LENGTH - 8, MAX_ERROR_LENGTH - 1, MAX_ERROR_LENGTH - 20]) {
      const tail = new StderrTail([GIT_TOKEN]);
      tail.push(`${'e'.repeat(before)}${GIT_TOKEN} and more\n`);
      const last = tail.lastLine() ?? '';
      expect(last.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH);
      expectNoPieceOf(last, GIT_TOKEN);
    }
  });

  it('leaves no piece of a secret the output ended part-way through', () => {
    const tail = new StderrTail([GIT_TOKEN]);
    tail.push(`fatal: token ${GIT_TOKEN.slice(0, 20)}`);
    const last = tail.lastLine() ?? '';
    expect(last.startsWith('fatal: token')).toBe(true);
    expectNoPieceOf(last, GIT_TOKEN);
  });
});

describe('scrubSecrets', () => {
  const TOKEN = 'ghp_sprocketToken123';

  it('takes every secret out of the text', () => {
    expect(
      scrubSecrets(`git: auth failed for ${TOKEN} (key sk-ant-1); ${TOKEN}`, [TOKEN, 'sk-ant-1']),
    ).toBe('git: auth failed for [redacted] (key [redacted]); [redacted]');
  });

  it('takes out a secret written URL-encoded', () => {
    const secret = 'a/b+c=d';
    expect(scrubSecrets(`https://x:${encodeURIComponent(secret)}@github.com`, [secret])).toBe(
      'https://x:[redacted]@github.com',
    );
  });

  it('takes out the longer of two secrets that overlap whole', () => {
    expect(scrubSecrets('abcdef', ['abc', 'abcdef'])).toBe('[redacted]');
  });

  it('ignores empty secrets', () => {
    expect(scrubSecrets('Repository not found', ['', 'zzz'])).toBe('Repository not found');
  });
});

describe('JsonScrubber', () => {
  const TOKEN = 'ghp_sprocketToken0123';
  const QUOTED = String.raw`a"b\c0123`;

  it("takes secrets out of a value's strings and keys, and leaves the rest as it was", () => {
    const scrubber = new JsonScrubber([TOKEN, QUOTED, '']);
    const value: unknown = JSON.parse(
      JSON.stringify({
        [`${TOKEN}-key`]: [`git ${TOKEN}`, encodeURIComponent(QUOTED), 7, false, null],
        nested: { deeper: { text: `say ${QUOTED}` } },
      }),
    );
    expect(scrubber.scrub(value)).toEqual({
      [`${REDACTED}-key`]: [`git ${REDACTED}`, REDACTED, 7, false, null],
      nested: { deeper: { text: `say ${REDACTED}` } },
    });
    expect(scrubber.scrub(3)).toBe(3);
    expect(scrubber.scrub(null)).toBe(null);
  });

  it('keeps `__proto__` an own key, as `JSON.parse` made it', () => {
    const scrubbed = new JsonScrubber([TOKEN]).scrub(JSON.parse(`{"__proto__":"${TOKEN}"}`));
    expect(Object.hasOwn(scrubbed as object, '__proto__')).toBe(true);
    expect(JSON.stringify(scrubbed)).toBe(`{"__proto__":"${REDACTED}"}`);
  });

  it("says whether a value's JSON may hold a secret, as it is, URL-encoded or escaped", () => {
    const scrubber = new JsonScrubber([TOKEN, QUOTED]);
    expect(scrubber.mayHold(JSON.stringify({ text: 'nothing here' }))).toBe(false);
    expect(scrubber.mayHold(JSON.stringify({ text: `x${TOKEN}y` }))).toBe(true);
    expect(scrubber.mayHold(JSON.stringify({ text: `x${QUOTED}y` }))).toBe(true);
    expect(scrubber.mayHold(JSON.stringify([encodeURIComponent(QUOTED)]))).toBe(true);
    expect(new JsonScrubber([]).mayHold(JSON.stringify({ text: TOKEN }))).toBe(false);
  });
});

describe('scrubUpdate', () => {
  it('takes secrets out of the error and bounds its length', () => {
    const update = scrubUpdate(
      {
        type: 'session.update',
        sessionId: ID,
        status: 'failed',
        error: `clone failed with ${GIT_TOKEN} ${'e'.repeat(MAX_ERROR_LENGTH * 2)}`,
      },
      [GIT_TOKEN],
    );
    expectNoPieceOf(update.error ?? '', GIT_TOKEN);
    expect(update.error?.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH);
    expect(update.error?.startsWith('clone failed with [redacted]')).toBe(true);
  });

  it('takes secrets out of the title: it is made from the conversation, which may hold one', () => {
    expect(
      scrubUpdate(
        { type: 'session.update', sessionId: ID, title: `Use ${GIT_TOKEN} and ${API_KEY}` },
        [GIT_TOKEN, API_KEY],
      ),
    ).toEqual({ type: 'session.update', sessionId: ID, title: 'Use [redacted] and [redacted]' });
  });

  it.each([
    ['error', MAX_ERROR_LENGTH - 8],
    ['error', MAX_ERROR_LENGTH - 1],
    ['title', MAX_ERROR_LENGTH - 8],
    ['title', MAX_ERROR_LENGTH - 1],
  ] as const)(
    'leaves no piece of a secret that straddles the length a %s is cut to (%i before it)',
    (field, before) => {
      const update = scrubUpdate(
        {
          type: 'session.update',
          sessionId: ID,
          [field]: `${'e'.repeat(before)}${GIT_TOKEN} tail`,
        },
        [GIT_TOKEN],
      );
      const said = update[field] ?? '';
      expect(said.length).toBeLessThanOrEqual(MAX_ERROR_LENGTH);
      expectNoPieceOf(said, GIT_TOKEN);
    },
  );

  it("takes secrets out of an agent run's summaries and ids, bounds them to what the protocol takes, and leaves out an agent whose name held one", () => {
    const update = scrubUpdate(
      {
        type: 'session.update',
        sessionId: ID,
        agentRun: {
          state: 'done',
          summary: `Pushed with ${GIT_TOKEN}. ${'s'.repeat(AGENT_RUN_SUMMARY_MAX)}`,
          agents: [
            { id: `t-${API_KEY}`, agent: 'reviewer', status: 'done', summary: `Key ${API_KEY}` },
            { id: 't-3', agent: 'tester', status: 'failed' },
            { id: 't-4', agent: 'leaky', status: 'done' },
          ],
        },
      },
      [GIT_TOKEN, API_KEY, 'leaky'],
    );
    const report = update.agentRun;
    expect(report?.summary?.startsWith('Pushed with [redacted]. ')).toBe(true);
    expect(report?.summary?.length).toBe(AGENT_RUN_SUMMARY_MAX);
    expect(report?.agents).toEqual([
      { id: 't-[redacted]', agent: 'reviewer', status: 'done', summary: 'Key [redacted]' },
      { id: 't-3', agent: 'tester', status: 'failed' },
    ]);
    expect(readAgentRunReport(JSON.parse(JSON.stringify(report))).ok).toBe(true);
  });

  it.each([
    ["the orchestrator's", AGENT_RUN_SUMMARY_MAX],
    ["a dispatched agent's", DISPATCHED_SUMMARY_MAX],
  ])(
    'leaves no piece of a relay token that straddles where the host cut %s summary',
    (who, max) => {
      const token = `SprocketRelay${'k'.repeat(51)}`;
      for (const before of [1, 5, 20, 63]) {
        // As the host cuts it: whole text first, then its first `max` characters.
        const summary = `${'e'.repeat(max - before)}${token} tail`.slice(0, max);
        const agent = { id: 't-1', agent: 'reviewer', status: 'done' as const };
        const { agentRun } = scrubUpdate(
          {
            type: 'session.update',
            sessionId: ID,
            agentRun:
              who === "the orchestrator's"
                ? { state: 'done', summary }
                : { state: 'done', agents: [{ ...agent, summary }] },
          },
          [token],
        );
        const said = agentRun?.summary ?? agentRun?.agents?.[0]?.summary ?? '';
        expect(said.startsWith('e'.repeat(max - before))).toBe(true);
        // Fewer characters than `SECRET_FRAGMENT_MIN` tell nothing of a secret.
        if (before >= SECRET_FRAGMENT_MIN) expect(said).not.toContain(token.slice(0, before));
        expect(said).not.toContain(token.slice(0, SECRET_FRAGMENT_MIN + 1));
      }
    },
  );

  it.each([
    ['a failure line’s cut', 'The run failed: Refused: Bearer START…'],
    ['a cut in the middle', 'It printed START… and went on, and START… again.'],
  ])('leaves no piece of a token before %s', (_what, text) => {
    const token = `SprocketRelay${'k'.repeat(51)}`;
    const summary = text.replaceAll('START', token.slice(0, 30));
    const { agentRun } = scrubUpdate(
      {
        type: 'session.update',
        sessionId: ID,
        agentRun: {
          state: 'failed',
          summary,
          agents: [{ id: 't-1', agent: 'reviewer', status: 'failed', summary }],
        },
      },
      [token],
    );
    const said = text.replaceAll('START', '[redacted]');
    expect(agentRun?.summary).toBe(said);
    expect(agentRun?.agents?.[0]?.summary).toBe(said);
  });

  it('keeps the last words of a summary the host did not cut, though a secret begins as they do', () => {
    const token = 'github_pat_sprocket_0123456789';
    const { agentRun } = scrubUpdate(
      {
        type: 'session.update',
        sessionId: ID,
        agentRun: { state: 'done', summary: 'Pushed the branch to github' },
      },
      [token],
    );
    expect(agentRun?.summary).toBe('Pushed the branch to github');
  });

  it('leaves an update with neither an error nor a title as it is', () => {
    const update = {
      type: 'session.update' as const,
      sessionId: ID,
      status: 'running' as const,
      hostUrl: 'https://4100-sprocket.e2b.app',
    };
    expect(scrubUpdate(update, [GIT_TOKEN])).toEqual(update);
  });
});

describe('offerRefusal', () => {
  const offer = { repositories: ['sprocket/catalog-portal'], harnesses: ['claude' as const] };

  it('takes a repository and a harness the runner offers', () => {
    expect(
      offerRefusal(offer, { repository: 'sprocket/catalog-portal', harness: 'claude' }),
    ).toBeNull();
  });

  it('refuses a repository it does not offer, naming it', () => {
    expect(offerRefusal(offer, { repository: 'sprocket/other', harness: 'claude' })).toMatch(
      /sprocket\/other/,
    );
  });

  it('refuses a harness it does not offer, naming it', () => {
    expect(
      offerRefusal(offer, { repository: 'sprocket/catalog-portal', harness: 'codex' }),
    ).toMatch(/codex/);
  });

  it('takes a start with no repository, checking its harness alone', () => {
    expect(offerRefusal(offer, { harness: 'claude' })).toBeNull();
    expect(offerRefusal({ ...offer, repositories: [] }, { harness: 'claude' })).toBeNull();
    expect(offerRefusal(offer, { harness: 'codex' })).toMatch(/codex/);
  });
});

describe('sandboxEnvFor', () => {
  const start = (harness: SessionStart['harness']): SessionStart => ({
    type: 'session.start',
    sessionId: ID,
    workspaceId: 'ws-sprocket',
    repository: 'sprocket/catalog-portal',
    harness,
    passPublicKeyPem: '-----BEGIN PUBLIC KEY-----\nMCow\n-----END PUBLIC KEY-----\n',
  });
  const secrets = {
    gitToken: 'ghp_sprocket',
    apiKeys: { claude: 'sk-ant-sprocket', codex: 'sk-openai-sprocket' },
  };

  it('gives a claude session its variables and the Anthropic key only', () => {
    expect(sandboxEnvFor(start('claude'), secrets, 10)).toEqual({
      CONSOLA_SESSION_ID: ID,
      CONSOLA_HARNESS: 'claude',
      CONSOLA_REPOSITORY: 'sprocket/catalog-portal',
      CONSOLA_PASS_PUBLIC_KEY: start('claude').passPublicKeyPem,
      CONSOLA_SESSION_IDLE_MINUTES: '10',
      GIT_TOKEN: 'ghp_sprocket',
      ANTHROPIC_API_KEY: 'sk-ant-sprocket',
    });
  });

  it('gives a codex session the OpenAI key only', () => {
    const env = sandboxEnvFor(start('codex'), secrets, 2.5);
    expect(env.OPENAI_API_KEY).toBe('sk-openai-sprocket');
    expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(env.CONSOLA_SESSION_IDLE_MINUTES).toBe('2.5');
  });

  it('gives no git token when the runner has none', () => {
    expect(
      sandboxEnvFor(start('claude'), { ...secrets, gitToken: undefined }, 10),
    ).not.toHaveProperty('GIT_TOKEN');
  });

  it('names the session template and its start command', () => {
    expect(SESSION_TEMPLATE).toBe('consola-session');
    expect(SESSION_START_ARGV).toEqual(['consola-session-start']);
  });

  const run: AgentRun = {
    agent: 'orchestrator',
    prompt: 'Review pull request 12.',
    checkout: { ref: 'refs/pull/12/head', sha: 'a'.repeat(40) },
    agents: [{ name: 'reviewer', description: 'Reviews', instructions: 'Review it.' }],
    files: [{ path: 'agents/reviewer.md', content: '# Reviewer\n' }],
  };

  it('gives an agent run where its run is, the commit to check out, and the git token for gh', () => {
    expect(sandboxEnvFor({ ...start('claude'), agentRun: run }, secrets, 10)).toEqual({
      ...sandboxEnvFor(start('claude'), secrets, 10),
      CONSOLA_AGENT_RUN: AGENT_RUN_FILE,
      CONSOLA_CHECKOUT_REF: 'refs/pull/12/head',
      CONSOLA_CHECKOUT_SHA: 'a'.repeat(40),
      GH_TOKEN: 'ghp_sprocket',
    });
    expect(AGENT_RUN_FILE).toBe('/workspace/.consola/agent-run.json');
  });

  it('gives an agent run with no checkout and no git token neither', () => {
    const { checkout: _checkout, ...noCheckout } = run;
    const env = sandboxEnvFor(
      { ...start('claude'), agentRun: noCheckout },
      { ...secrets, gitToken: undefined },
      10,
    );
    expect(env.CONSOLA_AGENT_RUN).toBe(AGENT_RUN_FILE);
    for (const name of ['CONSOLA_CHECKOUT_REF', 'CONSOLA_CHECKOUT_SHA', 'GH_TOKEN', 'GIT_TOKEN']) {
      expect(env).not.toHaveProperty(name);
    }
  });

  it("gives an ordinary session none of an agent run's variables", () => {
    const env = sandboxEnvFor(start('claude'), secrets, 10);
    for (const name of [
      'CONSOLA_AGENT_RUN',
      'CONSOLA_CHECKOUT_REF',
      'CONSOLA_CHECKOUT_SHA',
      'GH_TOKEN',
    ]) {
      expect(env).not.toHaveProperty(name);
    }
  });

  it("writes an agent run's files under the factory folder, then the run itself", () => {
    expect(agentRunFilesFor(run)).toEqual([
      { path: '/workspace/factory/agents/reviewer.md', content: '# Reviewer\n' },
      { path: AGENT_RUN_FILE, content: `${JSON.stringify(run)}\n` },
    ]);
  });

  const relay = {
    url: 'https://relay.sprocket.dev',
    agents: [
      { agent: 'orchestrator', token: `SprocketRelay${'k'.repeat(51)}`, servers: ['tracker'] },
      { agent: 'reviewer', token: `SprocketOther${'j'.repeat(51)}`, servers: ['tracker', 'docs'] },
    ],
  };
  const relayTokens = relay.agents.map((each) => each.token);

  it("writes a run's relay without its tokens, and the tokens alone in a file of their own", () => {
    const files = agentRunFilesFor({ ...run, relay });
    expect(files.map((file) => file.path)).toEqual([
      '/workspace/factory/agents/reviewer.md',
      AGENT_RUN_FILE,
      AGENT_RUN_RELAY_TOKENS_FILE,
    ]);
    expect(AGENT_RUN_RELAY_TOKENS_FILE).toBe('/workspace/.consola/agent-run-relay-tokens');
    const [, runFile, tokensFile] = files;
    expect(JSON.parse(runFile?.content ?? '')).toEqual({
      ...run,
      relay: {
        url: 'https://relay.sprocket.dev',
        agents: [
          { agent: 'orchestrator', servers: ['tracker'] },
          { agent: 'reviewer', servers: ['tracker', 'docs'] },
        ],
      },
    });
    for (const token of relayTokens) expect(runFile?.content).not.toContain(token);
    expect(JSON.parse(tokensFile?.content ?? '')).toEqual({
      orchestrator: relayTokens[0],
      reviewer: relayTokens[1],
    });
  });

  it('names where the relay tokens are, never a token, and only for a run with a relay', () => {
    const env = sandboxEnvFor({ ...start('claude'), agentRun: { ...run, relay } }, secrets, 10);
    expect(env.CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE).toBe(AGENT_RUN_RELAY_TOKENS_FILE);
    for (const token of relayTokens) expect(JSON.stringify(env)).not.toContain(token);
    expect(sandboxEnvFor({ ...start('claude'), agentRun: run }, secrets, 10)).not.toHaveProperty(
      'CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE',
    );
  });

  it("counts every agent's relay token among its session's own secrets, and nothing for another", () => {
    expect(sessionSecretValuesOf({ ...start('claude'), agentRun: { ...run, relay } })).toEqual(
      relayTokens,
    );
    expect(sessionSecretValuesOf({ ...start('claude'), agentRun: run })).toEqual([]);
    expect(sessionSecretValuesOf(start('claude'))).toEqual([]);
  });

  it('gives a session with no repository no repository and no git token, so it can push nowhere', () => {
    const { repository: _repository, ...withNone } = start('claude');
    const { checkout: _checkout, ...onNoCheckout } = run;
    for (const session of [withNone, { ...withNone, agentRun: onNoCheckout }]) {
      const env = sandboxEnvFor(session, secrets, 10);
      for (const name of ['CONSOLA_REPOSITORY', 'GIT_TOKEN', 'GH_TOKEN']) {
        expect(env).not.toHaveProperty(name);
      }
      // Nothing the sandbox is given holds the token, under any name.
      expect(Object.values(env)).not.toContain(secrets.gitToken);
      expect(env.CONSOLA_HARNESS).toBe('claude');
      expect(env.ANTHROPIC_API_KEY).toBe('sk-ant-sprocket');
    }
    expect(sandboxEnvFor({ ...withNone, agentRun: onNoCheckout }, secrets, 10)).toEqual({
      CONSOLA_SESSION_ID: ID,
      CONSOLA_HARNESS: 'claude',
      CONSOLA_PASS_PUBLIC_KEY: withNone.passPublicKeyPem,
      CONSOLA_SESSION_IDLE_MINUTES: '10',
      ANTHROPIC_API_KEY: 'sk-ant-sprocket',
      CONSOLA_AGENT_RUN: AGENT_RUN_FILE,
    });
  });

  it('lists GH_TOKEN among the secrets, so its value is scrubbed like the git token', () => {
    expect(RUNNER_SECRET_VARIABLES).toContain('GH_TOKEN');
  });
});

describe('sessionTemplateFrom', () => {
  it('is consola-session unless CONSOLA_SESSION_TEMPLATE names another', () => {
    expect(sessionTemplateFrom({})).toEqual({ ok: true, template: 'consola-session' });
    expect(sessionTemplateFrom({ CONSOLA_SESSION_TEMPLATE: '' })).toEqual({
      ok: true,
      template: 'consola-session',
    });
    expect(
      sessionTemplateFrom({ CONSOLA_SESSION_TEMPLATE: 'consola-session-orchestrator' }),
    ).toEqual({
      ok: true,
      template: 'consola-session-orchestrator',
    });
  });

  it.each([
    ['upper case', 'Consola-session'],
    ['a space', 'consola session'],
    ['a leading -', '-consola'],
    ['a slash', 'consola/session'],
    ['64 characters', 'a'.repeat(64)],
  ])('refuses a name with %s, naming it', (_case, name) => {
    const read = sessionTemplateFrom({ CONSOLA_SESSION_TEMPLATE: name });
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.problem).toContain(JSON.stringify(name));
  });
});

describe('sandboxLifetimeSeconds', () => {
  it('leases a sandbox for ten minutes at a time, renewed every three', () => {
    expect(SANDBOX_LEASE_SECONDS).toBe(600);
    expect(SANDBOX_LEASE_RENEW_SECONDS).toBe(180);
    expect(sandboxLifetimeSeconds(8 * 3_600_000, SANDBOX_LEASE_SECONDS)).toBe(600);
  });

  it('never runs past the cap: what is left of it, in whole seconds, once that is shorter', () => {
    expect(sandboxLifetimeSeconds(599_999, 600)).toBe(599);
    expect(sandboxLifetimeSeconds(90_500, 600)).toBe(90);
    expect(sandboxLifetimeSeconds(1000, 600)).toBe(1);
  });

  it('is the whole of what is left of the cap without a lease', () => {
    expect(sandboxLifetimeSeconds(8 * 3_600_000, null)).toBe(28_800);
    expect(sandboxLifetimeSeconds(28_800_999, null)).toBe(28_800);
  });

  it('is a second at least, the grain a provider takes, when the cap is less than one away', () => {
    expect(sandboxLifetimeSeconds(300, 600)).toBe(1);
    expect(sandboxLifetimeSeconds(0, null)).toBe(1);
    expect(sandboxLifetimeSeconds(-5000, 600)).toBe(1);
  });
});

describe('lifetimeStopAfterMs', () => {
  const STOP_TIMEOUT_MS = 30_000;

  it("stops a sandbox a stop's length before its cap, where its provider stops it", () => {
    expect(lifetimeStopAfterMs(8 * 3_600_000, STOP_TIMEOUT_MS)).toBe(8 * 3_600_000 - 30_000);
    expect(lifetimeStopAfterMs(10 * 60_000, STOP_TIMEOUT_MS)).toBe(570_000);
  });

  it('stops it halfway to a cap under twice that', () => {
    expect(lifetimeStopAfterMs(40_000, STOP_TIMEOUT_MS)).toBe(20_000);
    expect(lifetimeStopAfterMs(300, STOP_TIMEOUT_MS)).toBe(150);
  });

  it('always comes before its provider may stop it: the cap less the second a lifetime is counted in, a second at least', () => {
    for (const capMs of [300, 1500, 2500, 45_000, 60_500, 61_000, 8 * 3_600_000]) {
      const providerEarliestMs = Math.max(1000, capMs - 1000);
      expect(lifetimeStopAfterMs(capMs, STOP_TIMEOUT_MS), `${capMs}`).toBeLessThan(
        providerEarliestMs,
      );
      expect(lifetimeStopAfterMs(capMs, STOP_TIMEOUT_MS), `${capMs}`).toBeGreaterThan(0);
    }
  });
});

describe('reconnectDelayMs', () => {
  it('grows with each failure and stays within half to all of its step', () => {
    expect(reconnectDelayMs(0, 0)).toBe(250);
    expect(reconnectDelayMs(0, 0.999999)).toBeCloseTo(500, 0);
    expect(reconnectDelayMs(3, 0)).toBe(2000);
  });

  it('is capped at 30 seconds', () => {
    expect(RECONNECT_CAP_MS).toBe(30_000);
    expect(reconnectDelayMs(50, 0.999999)).toBeLessThanOrEqual(30_000);
    expect(reconnectDelayMs(50, 0)).toBe(15_000);
  });
});

describe('EndedSessions', () => {
  const stopped = (sessionId: string) => ({ sessionId, status: 'stopped' as const });

  it('keeps an end for the next hello until it is sent', () => {
    const ends = new EndedSessions();
    ends.add(stopped('a'));
    ends.add({ sessionId: 'b', status: 'failed', error: 'Repository not found' });
    expect(ends.forHello()).toEqual([
      stopped('a'),
      { sessionId: 'b', status: 'failed', error: 'Repository not found' },
    ]);
  });

  it('takes an end as heard once the pong of the ping that followed it comes back', () => {
    const ends = new EndedSessions();
    ends.add(stopped('a'));
    ends.sent(['a'], 1, 3);
    expect(ends.forHello()).toEqual([]);
    ends.heard(1, 2);
    expect(ends.size).toBe(1);
    ends.heard(1, 3);
    expect(ends.size).toBe(0);
    ends.closed(1);
    expect(ends.forHello()).toEqual([]);
  });

  it('sends an end again when its connection closed before its ping was answered, however long it was open', () => {
    const ends = new EndedSessions();
    ends.add(stopped('a'));
    ends.sent(['a'], 1, 1);
    ends.closed(1);
    expect(ends.forHello()).toEqual([stopped('a')]);
  });

  it('leaves alone ends sent on another connection', () => {
    const ends = new EndedSessions();
    ends.add(stopped('a'));
    ends.sent(['a'], 2, 1);
    ends.heard(1, 5);
    ends.closed(1);
    expect(ends.forHello()).toEqual([]);
    expect(ends.size).toBe(1);
  });

  it('keeps one end per session, the latest', () => {
    const ends = new EndedSessions();
    ends.add(stopped('a'));
    ends.add({ sessionId: 'a', status: 'failed', error: 'late' });
    expect(ends.forHello()).toEqual([{ sessionId: 'a', status: 'failed', error: 'late' }]);
  });

  it('holds a bounded number, dropping the oldest', () => {
    const ends = new EndedSessions();
    for (let each = 0; each <= MAX_ENDED_SESSIONS; each += 1) ends.add(stopped(`s-${each}`));
    const held = ends.forHello();
    expect(held).toHaveLength(MAX_ENDED_SESSIONS);
    expect(held[0]?.sessionId).toBe('s-1');
  });
});

describe('Pings', () => {
  const timing = { intervalMs: 100, timeoutMs: 50 };

  it('numbers its pings from 1, and pings again an interval after the last', () => {
    const pings = new Pings(0, timing);
    expect(pings.step(0)).toEqual({ kind: 'wait', ms: 100 });
    expect(pings.step(100)).toEqual({ kind: 'ping' });
    expect(pings.next(100)).toBe(1);
    expect(pings.answer('1')).toBe(1);
    expect(pings.step(150)).toEqual({ kind: 'wait', ms: 50 });
    expect(pings.next(200)).toBe(2);
  });

  it('drops the socket once a ping has gone unanswered for the timeout', () => {
    const pings = new Pings(0, timing);
    pings.next(0);
    expect(pings.step(49)).toEqual({ kind: 'wait', ms: 1 });
    expect(pings.step(50)).toEqual({ kind: 'drop' });
  });

  it('counts the timeout from the oldest ping not answered', () => {
    const pings = new Pings(0, timing);
    pings.next(0);
    pings.next(40);
    expect(pings.answer('1')).toBe(1);
    expect(pings.step(60)).toEqual({ kind: 'wait', ms: 30 });
    expect(pings.step(90)).toEqual({ kind: 'drop' });
  });

  it('takes an answer to a ping as answering every ping before it', () => {
    const pings = new Pings(0, timing);
    pings.next(0);
    pings.next(10);
    expect(pings.answer('2')).toBe(2);
    expect(pings.answer('1')).toBeNull();
    expect(pings.step(60)).toEqual({ kind: 'wait', ms: 50 });
  });

  it.each(['', '0', '01', '3', '1.0', ' 1', 'x', '9'.repeat(20)])(
    'ignores a pong carrying %j, which names no ping it is waiting on',
    (payload) => {
      const pings = new Pings(0, timing);
      pings.next(0);
      pings.next(1);
      expect(pings.answer(payload)).toBeNull();
      expect(pings.step(50)).toEqual({ kind: 'drop' });
    },
  );
});
