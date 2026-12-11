import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { Server as TcpServer, Socket } from 'node:net';
import { gunzipSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { Refused } from '../../domain/refused.js';
import type { RefusalReason } from '../../domain/refused.js';
import { RequestBodyTooLarge } from '../../domain/sessionProxy.js';
import type { Lookup } from './guardedFetch.js';
import { createProxyStream } from './proxyStream.js';

const PUBLIC_V4 = { address: '203.0.113.7', family: 4 } as const;
const NAME = 'catalog-portal.sprocket.example';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

async function startStub(
  handle: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<{ port: number; origin: string; requests: string[] }> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    handle(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { port: address.port, origin: `http://127.0.0.1:${address.port}`, requests };
}

async function startTcp(onSocket: (socket: Socket) => void): Promise<{ port: number }> {
  const sockets = new Set<Socket>();
  const server: TcpServer = createTcpServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    onSocket(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { port: address.port };
}

async function refusalOf(work: Promise<unknown>): Promise<RefusalReason> {
  try {
    await work;
  } catch (error) {
    if (error instanceof Refused) return error.reason;
    throw error;
  }
  throw new Error('expected Refused');
}

async function readAllBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const step = await reader.read();
    if (step.done) break;
    chunks.push(step.value);
    total += step.value.byteLength;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

const defaults = {
  maxResponseBytes: 1024 * 1024,
  headersTimeoutMs: 5000,
  bodyTimeoutMs: 5000,
  timeoutMs: 10_000,
};

describe('createProxyStream', () => {
  it('streams request bodies and SSE response chunks without buffering', async () => {
    let releaseSecondChunk: () => void = () => {};
    const secondChunkGate = new Promise<void>((resolve) => {
      releaseSecondChunk = resolve;
    });
    const receivedChunks: string[] = [];

    const stub = await startStub((request, response) => {
      request.on('data', (chunk: Buffer) => receivedChunks.push(chunk.toString('utf8')));
      request.on('end', () => {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('event: delta\ndata: one\n\n');
        void secondChunkGate.then(() => {
          response.write('event: delta\ndata: two\n\n');
          response.end();
        });
      });
    });

    const stream = createProxyStream({ allowLoopback: true });
    const outgoing = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('part-1-'));
        controller.enqueue(new TextEncoder().encode('part-2'));
        controller.close();
      },
    });
    const answer = await stream({
      ...defaults,
      url: `${stub.origin}/v1/messages`,
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: outgoing,
    });
    expect(answer.status).toBe(200);
    expect(receivedChunks.join('')).toBe('part-1-part-2');
    const reader = answer.body?.getReader();
    if (reader === undefined) throw new Error('expected body');

    // First SSE event arrives BEFORE the upstream releases the second chunk or finishes.
    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(new TextDecoder().decode(first.value)).toBe('event: delta\ndata: one\n\n');

    releaseSecondChunk();
    const rest: string[] = [];
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      rest.push(new TextDecoder().decode(next.value));
    }
    expect(rest.join('')).toBe('event: delta\ndata: two\n\n');
  });

  it('preserves Content-Encoding: gzip and raw compressed bytes verbatim (no auto-decompression)', async () => {
    const rawPayload = JSON.stringify({ repository: 'sprocket/catalog-portal', open: true });
    const compressed = gzipSync(Buffer.from(rawPayload, 'utf8'));
    const stub = await startStub((_request, response) => {
      response.writeHead(200, {
        'content-type': 'application/json',
        'content-encoding': 'gzip',
        'content-length': String(compressed.byteLength),
      });
      response.end(compressed);
    });

    const stream = createProxyStream({ allowLoopback: true });
    const answer = await stream({
      ...defaults,
      url: `${stub.origin}/repos/sprocket/catalog-portal`,
      method: 'GET',
      headers: { 'accept-encoding': 'gzip' },
      body: null,
    });
    expect(answer.status).toBe(200);
    const headerMap = new Map(answer.headers.map(([k, v]) => [k.toLowerCase(), v]));
    expect(headerMap.get('content-encoding')).toBe('gzip');
    expect(headerMap.get('content-length')).toBe(String(compressed.byteLength));
    const bytes = await readAllBytes(answer.body!);
    expect(Buffer.from(bytes)).toEqual(compressed);
    expect(gunzipSync(bytes).toString('utf8')).toBe(rawPayload);
  });

  it('enforces maxResponseBytes on both declared content-length and streamed chunks', async () => {
    const stub = await startStub((request, response) => {
      if (request.url === '/declared') {
        response.writeHead(200, { 'content-length': '2048' });
        response.end('x'.repeat(2048));
        return;
      }
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.write('a'.repeat(600));
      response.write('b'.repeat(600));
      response.end();
    });

    const stream = createProxyStream({ allowLoopback: true });
    expect(
      await refusalOf(
        stream({
          ...defaults,
          url: `${stub.origin}/declared`,
          method: 'GET',
          headers: {},
          body: null,
          maxResponseBytes: 1024,
        }),
      ),
    ).toBe('too_large');

    const streamed = await stream({
      ...defaults,
      url: `${stub.origin}/chunked`,
      method: 'GET',
      headers: {},
      body: null,
      maxResponseBytes: 1024,
    });
    expect(await refusalOf(readAllBytes(streamed.body!))).toBe('too_large');
  });

  it('passes 304 Not Modified cleanly and returns 3xx redirects without auto-following', async () => {
    let targetHits = 0;
    const stub = await startStub((request, response) => {
      if (request.url === '/target') {
        targetHits += 1;
        response.writeHead(200).end('should not follow');
        return;
      }
      if (request.url === '/not-modified') {
        response.writeHead(304, { etag: '"v1"' }).end();
        return;
      }
      const status = Number((request.url ?? '/302').slice(1));
      response.writeHead(status, { location: `${stub.origin}/target` }).end();
    });

    const stream = createProxyStream({ allowLoopback: true });
    const notModified = await stream({
      ...defaults,
      url: `${stub.origin}/not-modified`,
      method: 'GET',
      headers: { 'if-none-match': '"v1"' },
      body: null,
    });
    expect(notModified.status).toBe(304);
    expect(notModified.body).toBeNull();
    expect(notModified.headers).toContainEqual(['etag', '"v1"']);

    for (const status of [301, 302, 303, 307, 308]) {
      const redirect = await stream({
        ...defaults,
        url: `${stub.origin}/${status}`,
        method: 'GET',
        headers: {},
        body: null,
      });
      expect(redirect.status).toBe(status);
      expect(redirect.headers).toContainEqual(['location', `${stub.origin}/target`]);
      await redirect.body?.cancel();
    }
    expect(targetHits).toBe(0);
  });

  it('enforces SSRF guards: https-only, private IP refusal, and loopback gating', async () => {
    const privateLookup: Lookup = async () => [{ address: '10.0.0.5', family: 4 }];
    const mixedLookup: Lookup = async () => [PUBLIC_V4, { address: '169.254.169.254', family: 4 }];
    const stub = await startStub((_req, res) => res.writeHead(200).end('ok'));

    const strict = createProxyStream({ allowLoopback: false, lookup: privateLookup });
    expect(
      await refusalOf(
        strict({ ...defaults, url: `${stub.origin}/x`, method: 'GET', headers: {}, body: null }),
      ),
    ).toBe('not_https');
    expect(
      await refusalOf(
        strict({
          ...defaults,
          url: `https://${NAME}/x`,
          method: 'GET',
          headers: {},
          body: null,
        }),
      ),
    ).toBe('private_address');
    expect(
      await refusalOf(
        strict({
          ...defaults,
          url: 'https://169.254.169.254/latest/meta-data',
          method: 'GET',
          headers: {},
          body: null,
        }),
      ),
    ).toBe('private_address');

    const mixed = createProxyStream({ allowLoopback: true, lookup: mixedLookup });
    expect(
      await refusalOf(
        mixed({ ...defaults, url: `https://${NAME}/x`, method: 'GET', headers: {}, body: null }),
      ),
    ).toBe('private_address');
  });

  it('maps timeouts to Refused(timeout) and sanitizes raw undici errors', async () => {
    const slowHeaders = await startStub(() => {
      // Never sends headers
    });
    const slowBody = await startStub((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('first');
      // Never ends
    });
    const secretInGarbage = 'UPSTREAM_RAW_SECRET_PAYLOAD_12345';
    const garbage = await startTcp((socket) => {
      socket.once('data', () => {
        socket.end(`NOT-HTTP/1.1 999 ${secretInGarbage}\r\n\r\n`);
      });
    });

    const stream = createProxyStream({ allowLoopback: true });
    expect(
      await refusalOf(
        stream({
          ...defaults,
          url: `${slowHeaders.origin}/hang`,
          method: 'GET',
          headers: {},
          body: null,
          headersTimeoutMs: 120,
          timeoutMs: 5000,
        }),
      ),
    ).toBe('timeout');

    const hangingBody = await stream({
      ...defaults,
      url: `${slowBody.origin}/stream`,
      method: 'GET',
      headers: {},
      body: null,
      bodyTimeoutMs: 150,
      timeoutMs: 5000,
    });
    expect(await refusalOf(readAllBytes(hangingBody.body!))).toBe('timeout');

    let failure: unknown;
    try {
      await stream({
        ...defaults,
        url: `http://127.0.0.1:${garbage.port}/secret-path?key=raw-query`,
        method: 'GET',
        headers: {},
        body: null,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(TypeError);
    expect((failure as Error).message).toBe('upstream failed');
    const serialized = `${String(failure)} ${String((failure as Error).cause ?? '')}`;
    expect(serialized).not.toContain(secretInGarbage);
    expect(serialized).not.toContain('secret-path');
    expect(serialized).not.toContain('raw-query');
  });

  it('maps RangeError from an oversized incoming chunked request body to RequestBodyTooLarge', async () => {
    const stub = await startStub((request, response) => {
      request.resume();
      request.on('end', () => response.writeHead(200).end('ok'));
    });
    const stream = createProxyStream({ allowLoopback: true });
    let pulls = 0;
    const failingUpload = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(new TextEncoder().encode('chunk-1'));
        else controller.error(new RangeError('The body is larger than the relay reads.'));
      },
    });
    await expect(
      stream({
        ...defaults,
        url: `${stub.origin}/upload`,
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream' },
        body: failingUpload,
      }),
    ).rejects.toBeInstanceOf(RequestBodyTooLarge);
  });
});
