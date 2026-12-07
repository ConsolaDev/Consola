import { execFile } from 'node:child_process';
import type { Server } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const INSTRUMENT = fileURLToPath(new URL('./instrument.ts', import.meta.url));
const LOG = fileURLToPath(new URL('./log.ts', import.meta.url));
const INDEX = fileURLToPath(new URL('./index.ts', import.meta.url));
const PACKAGE = fileURLToPath(new URL('..', import.meta.url));

// Preloaded before the entry, it prints every OpenTelemetry module the process resolved.
const RECORDER = `data:text/javascript,${encodeURIComponent(`
import { registerHooks } from 'node:module';
const resolved = [];
registerHooks({
  resolve(specifier, context, next) {
    if (/^@opentelemetry\\/|import-in-the-middle/.test(specifier)) resolved.push(specifier);
    return next(specifier, context);
  },
});
process.on('exit', () => process.stdout.write('RESOLVED ' + JSON.stringify(resolved) + '\\n'));
`)}`;

// A service in small: a server, and requests to it carrying a grant, a secret and user info.
const SERVICE = `
import { createServer, get } from 'node:http';
import { createLog } from ${JSON.stringify(LOG)};
createLog({ service: 'probe', secrets: () => ['s3cr3t-path-value'], destination: { write() {} } });
const server = createServer((request, response) => response.end('ok'));
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
await (await fetch(origin + '/x?grant=abc123secret')).text();
await (await fetch(origin + '/z/s3cr3t-path-value')).text();
await new Promise((resolve) => get('http://u:pw12345678@' + origin.slice(7) + '/y?token=abc123secret', (response) => response.resume().on('end', resolve)));
server.close();
`;

function withoutOtel(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('OTEL_')));
}

async function runService(env: Record<string, string>): Promise<string[]> {
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      ['--import', RECORDER, '--import', INSTRUMENT, '--input-type=module', '-e', SERVICE],
      { env: { ...withoutOtel(process.env), ...env }, timeout: 20_000 },
      (error, out, err) => (error ? reject(new Error(`${error.message}\n${err}`)) : resolve(out)),
    );
  });
  const line = stdout.split('\n').find((entry) => entry.startsWith('RESOLVED '));
  return JSON.parse(line?.slice('RESOLVED '.length) ?? 'null') as string[];
}

const received: string[] = [];
let collector: Server;
let endpoint: string;

beforeAll(async () => {
  collector = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      received.push(`${request.url} ${Buffer.concat(chunks).toString('latin1')}`);
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  await new Promise<void>((resolve) => collector.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`;
});

afterAll(() => {
  collector.close();
});

describe('node --import @consola/logging/instrument', () => {
  it.each([
    ['no endpoint is set', {}],
    [
      'the SDK is disabled',
      { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9', OTEL_SDK_DISABLED: 'true' },
    ],
  ])('loads no OpenTelemetry module but the API the logger reads when %s', async (_, env) => {
    expect(await runService(env)).toEqual(['@opentelemetry/api']);
  });

  it('exports the spans of incoming and outgoing requests with no query string, user info or secret', async () => {
    const resolved = await runService({
      OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
      OTEL_SERVICE_NAME: 'logging-probe',
    });

    expect(resolved).toContain('@opentelemetry/sdk-node');
    const exported = received.join('\n');
    expect(exported).toContain('/v1/traces');
    expect(exported).toContain('logging-probe');
    expect(exported).toContain('/x');
    // The named import `get` is traced only through the module hooks.
    expect(exported).toMatch(/http:\/\/\[redacted\]@127\.0\.0\.1:\d+\/y\?\[redacted\]/);
    expect(exported).not.toContain('process.command_args');
    for (const secret of ['abc123secret', 'pw12345678', 's3cr3t-path-value']) {
      expect(exported).not.toContain(secret);
    }
  });

  it('exports the last span of a process that stops with process.exit once it flushed', async () => {
    // A batch waits five seconds before it is sent, and process.exit emits no beforeExit.
    const stopping = `
      import { trace } from '@opentelemetry/api';
      import { flushTelemetry } from ${JSON.stringify(INDEX)};
      trace.getTracer('probe').startSpan('the-span-before-exit').end();
      await flushTelemetry();
      process.exit(0);
    `;
    await new Promise<void>((resolve, reject) => {
      execFile(
        process.execPath,
        ['--import', INSTRUMENT, '--input-type=module', '-e', stopping],
        {
          cwd: PACKAGE,
          env: {
            ...withoutOtel(process.env),
            OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
            OTEL_SERVICE_NAME: 'flush-probe',
          },
          timeout: 20_000,
        },
        (error, _out, err) => (error ? reject(new Error(`${error.message}\n${err}`)) : resolve()),
      );
    });
    expect(received.join('\n')).toContain('the-span-before-exit');
  });

  it("writes the SDK's diagnostics to stderr as the log's lines, scrubbed of the collector's headers", async () => {
    const headerSecrets = ['hdr-s3cr3t-value-1', 'hdr-s3cr3t-value-2', 'hdr-s3cr3t-value-3'];
    // What a part of the SDK could say: the collector's headers, whole or one by one.
    const diagnosing = `
      import { diag, trace } from '@opentelemetry/api';
      import { flushTelemetry } from ${JSON.stringify(INDEX)};
      diag.debug('the exporter was configured', process.env.OTEL_EXPORTER_OTLP_HEADERS);
      diag.warn('a header was refused', ${JSON.stringify(headerSecrets[2])});
      trace.getTracer('probe').startSpan('a-span').end();
      await flushTelemetry();
      process.exit(0);
    `;
    const { stdout, stderr } = await new Promise<{ stdout: string; stderr: string }>(
      (resolve, reject) => {
        execFile(
          process.execPath,
          ['--import', INSTRUMENT, '--input-type=module', '-e', diagnosing],
          {
            cwd: PACKAGE,
            env: {
              ...withoutOtel(process.env),
              OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
              OTEL_SERVICE_NAME: 'diag-probe',
              OTEL_LOG_LEVEL: 'debug',
              OTEL_EXPORTER_OTLP_HEADERS: `authorization=Bearer%20${headerSecrets[0]},x-tenant=${headerSecrets[1]}`,
              OTEL_EXPORTER_OTLP_TRACES_HEADERS: `x-traces=${headerSecrets[2]}`,
            },
            timeout: 20_000,
          },
          (error, out, err) =>
            error
              ? reject(new Error(`${error.message}\n${err}`))
              : resolve({ stdout: out, stderr: err }),
        );
      },
    );

    expect(stdout).toBe('');
    const lines = stderr
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { service: string; msg: string });
    expect(lines.every((line) => line.service === 'diag-probe-tracing')).toBe(true);
    expect(lines.map((line) => line.msg)).toEqual(
      expect.arrayContaining(['the exporter was configured', 'a header was refused']),
    );
    for (const secret of headerSecrets) expect(stderr).not.toContain(secret);
  });
});
