import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import { RELAY_PROBE_PATH, createRelayProbe } from './relayProbe.js';
import type { IdTokens } from './relayProbe.js';

// The relay's internal door, stood in for by a `node:http` server on loopback: what the app sends
// it, how it reads the answer, and that every way it can fail is `relay_unavailable`.

const SECRET = 'sprocket-relay-secret-0123456789abcdef';
const TARGET = {
  url: 'https://mcp.tracker.example/mcp',
  headers: { authorization: 'Bearer sprocket-tracker-key' },
};
const HASH = 'f'.repeat(64);
const TOOLS = [
  {
    name: 'list_issues',
    description: 'Lists issues',
    inputSchema: { type: 'object' },
    readOnly: true,
  },
  { name: 'save_comment', title: 'Save a comment', inputSchema: {}, readOnly: false },
];

type Asked = { method?: string; url?: string; headers: IncomingMessage['headers']; body: string };
type Answer = (asked: Asked, response: ServerResponse) => void;

let server: Server | null = null;
const asked: Asked[] = [];

/** A stand-in on a free port that answers each request with `answer`; its address. */
async function standIn(answer: Answer): Promise<string> {
  asked.length = 0;
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const each = {
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      asked.push(each);
      answer(each, response);
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const json =
  (status: number, body: unknown): Answer =>
  (_asked, response) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(typeof body === 'string' ? body : JSON.stringify(body));
  };

async function closeStandIn(): Promise<void> {
  const closing = server;
  server = null;
  if (closing) {
    closing.closeAllConnections();
    await new Promise<void>((resolve) => closing.close(() => resolve()));
  }
}

afterEach(closeStandIn);

const probeAt = (internalUrl: string, reported = memoryLog(), timeoutMs = 15_000) =>
  createRelayProbe({ internalUrl, secret: SECRET, timeoutMs, log: reported.log });

describe('the relay probe', () => {
  it("asks the internal door with the relay's secret, and reads the tools it answers", async () => {
    const at = await standIn(
      json(200, {
        kind: 'tools',
        // A field the app does not keep is left out.
        tools: TOOLS.map((tool) => ({ ...tool, annotations: { readOnlyHint: tool.readOnly } })),
        toolsHash: HASH,
      }),
    );
    expect(await probeAt(at).probe(TARGET)).toEqual({
      kind: 'tools',
      tools: TOOLS,
      toolsHash: HASH,
    });
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ method: 'POST', url: RELAY_PROBE_PATH });
    expect(asked[0]?.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(asked[0]?.headers['content-type']).toBe('application/json');
    expect(JSON.parse(asked[0]?.body ?? '')).toEqual(TARGET);
  });

  it.each(['unreachable', 'unauthorized', 'refused', 'not_mcp', 'too_large'] as const)(
    'reads why the relay could not read the server: %s',
    async (kind) => {
      const at = await standIn(json(200, { kind, message: 'The server said no.' }));
      expect(await probeAt(at).probe(TARGET)).toEqual({ kind, message: 'The server said no.' });
    },
  );

  it('refuses a tool list with an over-long or repeated tool, and cuts a failure message', async () => {
    const tool = (name: string, extra: Record<string, unknown> = {}) => ({
      name,
      inputSchema: {},
      readOnly: true,
      ...extra,
    });
    const answered = (tools: unknown[]) => json(200, { kind: 'tools', tools, toolsHash: HASH });

    for (const tools of [
      [tool('a'), tool('a')],
      [tool('')],
      [tool('n'.repeat(129))],
      [tool('a', { title: 't'.repeat(201) })],
      [tool('a', { description: 'd'.repeat(10_001) })],
    ]) {
      const reported = memoryLog();
      const at = await standIn(answered(tools));
      expect(await probeAt(at, reported).probe(TARGET)).toEqual({ kind: 'relay_unavailable' });
      expect(reported.messages()).toHaveLength(1);
      await closeStandIn();
    }
    const limit = await standIn(
      answered([tool('a', { title: 't'.repeat(200), description: 'd'.repeat(10_000) })]),
    );
    expect(await probeAt(limit).probe(TARGET)).toMatchObject({ kind: 'tools' });
    await closeStandIn();
    const long = await standIn(json(200, { kind: 'unreachable', message: 'm'.repeat(900) }));
    expect(await probeAt(long).probe(TARGET)).toEqual({
      kind: 'unreachable',
      message: 'm'.repeat(500),
    });
  });

  it('refuses a redirect, and asks nowhere else', async () => {
    const at = await standIn((each, response) => {
      if (each.url === RELAY_PROBE_PATH) {
        response.writeHead(307, { location: '/elsewhere' });
        response.end();
      } else json(200, { kind: 'tools', tools: TOOLS, toolsHash: HASH })(each, response);
    });
    const reported = memoryLog();
    expect(await probeAt(at, reported).probe(TARGET)).toEqual({ kind: 'relay_unavailable' });
    expect(asked.map((each) => each.url)).toEqual([RELAY_PROBE_PATH]);
    expect(reported.messages()).toHaveLength(1);
  });

  it.each([
    ['a refusal of the secret', json(401, { error: 'relay_refused' })],
    ['a failure', json(500, { kind: 'tools', tools: TOOLS, toolsHash: HASH })],
    ['what is no JSON', json(200, '<html>no</html>')],
    ['an answer of no kind it knows', json(200, { kind: 'maybe', message: 'x' })],
    [
      'a tool with no read-only mark',
      json(200, { kind: 'tools', tools: [{ name: 'a', inputSchema: {} }], toolsHash: HASH }),
    ],
    ['a hash that is no SHA-256', json(200, { kind: 'tools', tools: TOOLS, toolsHash: 'hash-1' })],
    ['a failure with no message', json(200, { kind: 'refused' })],
    [
      'an answer past its cap',
      json(200, { kind: 'unreachable', message: 'x'.repeat(5 * 1024 * 1024) }),
    ],
  ])('says relay_unavailable for %s, quoting none of it', async (_what, answer) => {
    const at = await standIn(answer);
    const reported = memoryLog();
    expect(await probeAt(at, reported).probe(TARGET)).toEqual({ kind: 'relay_unavailable' });
    expect(reported.messages()).toHaveLength(1);
    expect(reported.text()).not.toMatch(/sprocket|tracker|<html>|xxxx/);
  });

  it('says relay_unavailable when the relay does not answer in time', async () => {
    const at = await standIn(() => {
      // Never answers.
    });
    const started = Date.now();
    expect(await probeAt(at, memoryLog(), 300).probe(TARGET)).toEqual({
      kind: 'relay_unavailable',
    });
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  describe('with Google ID tokens (RELAY_INTERNAL_ID_TOKEN=google)', () => {
    // A stand-in for the metadata server's token: a JWT's shape, never a real token.
    const ID_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJleHAiOjF9.c3Byb2NrZXQtaWQtdG9rZW4';
    const tokens = (answer: Awaited<ReturnType<IdTokens['idToken']>>) => {
      const asks = { count: 0 };
      const idTokens: IdTokens = {
        idToken: () => {
          asks.count += 1;
          return Promise.resolve(answer);
        },
      };
      return { idTokens, asks };
    };
    const signedProbeAt = (internalUrl: string, idTokens: IdTokens, reported = memoryLog()) =>
      createRelayProbe({ internalUrl, secret: SECRET, idTokens, log: reported.log });

    it("sends the ID token in X-Serverless-Authorization, and the relay's secret as it did", async () => {
      const at = await standIn(json(200, { kind: 'tools', tools: TOOLS, toolsHash: HASH }));
      const { idTokens, asks } = tokens({ ok: true, token: ID_TOKEN });
      const probe = signedProbeAt(at, idTokens);
      expect(await probe.probe(TARGET)).toMatchObject({ kind: 'tools' });
      expect(await probe.probe(TARGET)).toMatchObject({ kind: 'tools' });
      expect(asks.count).toBe(2);
      expect(asked).toHaveLength(2);
      for (const each of asked) {
        expect(each.headers['x-serverless-authorization']).toBe(`Bearer ${ID_TOKEN}`);
        expect(each.headers.authorization).toBe(`Bearer ${SECRET}`);
      }
    });

    it('sends no token without them', async () => {
      const at = await standIn(json(200, { kind: 'tools', tools: TOOLS, toolsHash: HASH }));
      await probeAt(at).probe(TARGET);
      expect(asked[0]?.headers['x-serverless-authorization']).toBeUndefined();
    });

    it('says relay_unavailable with no token, never calling the door, and logs why', async () => {
      const at = await standIn(json(200, { kind: 'tools', tools: TOOLS, toolsHash: HASH }));
      const reported = memoryLog();
      const cause = new Error('metadata server down');
      const { idTokens } = tokens({
        ok: false,
        why: 'the metadata server answered 503',
        err: cause,
      });
      expect(await signedProbeAt(at, idTokens, reported).probe(TARGET)).toEqual({
        kind: 'relay_unavailable',
      });
      expect(asked).toHaveLength(0);
      expect(reported.messages()).toEqual([
        expect.stringContaining('no Google ID token for it (the metadata server answered 503)'),
      ]);
      expect(reported.text()).toContain('metadata server down');
    });

    it.each([
      [401, /Cloud Run refused the API's ID token, or the relay and the API hold different/],
      [403, /Cloud Run does not let the API's service account invoke it/],
    ])('says whose refusal a %s may be, quoting no token', async (status, words) => {
      const at = await standIn(json(status, '<html>Forbidden</html>'));
      const reported = memoryLog();
      const { idTokens } = tokens({ ok: true, token: ID_TOKEN });
      expect(await signedProbeAt(at, idTokens, reported).probe(TARGET)).toEqual({
        kind: 'relay_unavailable',
      });
      expect(reported.messages()).toEqual([expect.stringMatching(words)]);
      expect(reported.text()).not.toContain(ID_TOKEN);
      expect(reported.text()).not.toContain(SECRET);
    });
  });

  it('says relay_unavailable when nothing listens there', async () => {
    const at = await standIn(json(200, {}));
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = null;
    expect(await probeAt(at).probe(TARGET)).toEqual({ kind: 'relay_unavailable' });
  });
});
