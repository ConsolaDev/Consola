import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import { SpanKind } from '@opentelemetry/api';
import type { NodeSDK } from '@opentelemetry/sdk-node';
import type { ReadableSpan } from '@opentelemetry/sdk-trace';
import { InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { memoryLog } from './testing.ts';
import { startTracing } from './tracing.ts';

const SECRETS = ['abc123secret', 'pw12345678', 's3cr3t-path-value'];

const exported = new InMemorySpanExporter();
const { log, lines } = memoryLog({ service: 'test', secrets: () => ['s3cr3t-path-value'] });
let sdk: NodeSDK;
let server: import('node:http').Server;
let origin: string;

async function get(http: typeof import('node:http'), url: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    http.get(url, (response) => response.resume().on('end', resolve)).on('error', reject);
  });
}

beforeAll(async () => {
  sdk = startTracing(new SimpleSpanProcessor({ exporter: exported }), 'logging-test');
  // Loaded after tracing starts, as `--import` orders it, so the instrumentation patches it.
  const http = createRequire(import.meta.url)('node:http') as typeof import('node:http');
  server = http.createServer((request, response) => {
    log.info('handled', { path: request.url?.split('?')[0] });
    response.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  await (await fetch(`${origin}/x?grant=abc123secret`)).text();
  await get(
    http,
    `http://u:pw12345678@127.0.0.1:${(server.address() as AddressInfo).port}/y?token=abc123secret`,
  );
  await (
    await fetch(`${origin}/z/s3cr3t-path-value`, {
      headers: { authorization: 'Bearer abc123secret' },
    })
  ).text();
  await (await fetch(`${origin}/healthz`)).text();
  await vi.waitFor(() => expect(exported.getFinishedSpans()).toHaveLength(7));
});

afterAll(async () => {
  server.close();
  await sdk.shutdown();
});

const spans = (): ReadableSpan[] => exported.getFinishedSpans();
const serverSpan = (path: string) =>
  spans().find((span) => span.kind === SpanKind.SERVER && span.attributes['url.path'] === path);
const clientSpans = () => spans().filter((span) => span.kind === SpanKind.CLIENT);

describe('spans', () => {
  it('carry no query string, user info, header value or secret', () => {
    const everything = JSON.stringify(
      spans().map(({ name, attributes, events, status }) => ({ name, attributes, events, status })),
    );
    for (const secret of SECRETS) expect(everything).not.toContain(secret);
    expect(everything).not.toContain('Bearer');
  });

  it('keep the request without its query string', () => {
    expect(serverSpan('/x')?.attributes['url.query']).toBe('[redacted]');
    expect(clientSpans().map((span) => span.attributes['url.full'])).toEqual(
      expect.arrayContaining([
        `${origin}/x?[redacted]`,
        `http://[redacted]@127.0.0.1:${new URL(origin).port}/y?[redacted]`,
        `${origin}/z/[redacted]`,
      ]),
    );
  });

  it('are not made for an incoming health check', () => {
    expect(serverSpan('/healthz')).toBeUndefined();
    expect(serverSpan('/x')).toBeDefined();
  });

  it("name the trace and span on a line logged while a request's span is active", () => {
    const line = lines().find((entry) => entry.path === '/x');
    const span = serverSpan('/x')?.spanContext();
    expect(line).toMatchObject({ trace_id: span?.traceId, span_id: span?.spanId });
  });
});
