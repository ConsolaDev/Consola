import type { AttributeValue, DiagLogger } from '@opentelemetry/api';
import { DiagLogLevel, diag, SpanStatusCode } from '@opentelemetry/api';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici';
import {
  envDetector,
  hostDetector,
  osDetector,
  serviceInstanceIdDetector,
} from '@opentelemetry/resources';
import { NodeSDK } from '@opentelemetry/sdk-node';
import type { Span, SpanProcessor } from '@opentelemetry/sdk-trace';
import { safeError } from './error.ts';
import type { LogFields } from './log.ts';
import { createLog } from './log.ts';
import { knownSecrets, REDACTED, scrub } from './scrub.ts';

const UNTRACED_PATHS = new Set(['/healthz', '/api/health']);

/** Attributes whose whole value is a secret or may hold one: headers, query strings, parameters. */
const SECRET_ATTRIBUTE =
  /(^|\.)(header|headers|params|parameter|parameters|cookie|authorization|token|secret|password|credential|credentials)(\.|$)|^url\.query$/i;

/** Attributes holding a URL or a request target, which keep no query string. */
const URL_ATTRIBUTE = /^(url\.full|url\.original|http\.url|http\.target)$/;

const isStrings = (value: AttributeValue): value is Array<string | null | undefined> =>
  Array.isArray(value) && value.some((item) => typeof item === 'string');

function scrubAttribute(key: string, value: AttributeValue, secrets: string[]): AttributeValue {
  if (SECRET_ATTRIBUTE.test(key)) return REDACTED;
  if (isStrings(value)) return value.map((item) => (item == null ? item : scrub(item, secrets)));
  if (typeof value !== 'string') return value;
  const scrubbed = scrub(value, secrets);
  return URL_ATTRIBUTE.test(key) ? scrubbed.replace(/\?.*$/s, `?${REDACTED}`) : scrubbed;
}

function scrubSpan(span: Span): void {
  const secrets = knownSecrets();
  span.updateName(scrub(span.name, secrets));
  for (const [key, value] of Object.entries(span.attributes)) {
    if (value !== undefined) span.setAttribute(key, scrubAttribute(key, value, secrets));
  }
  for (const event of span.events) {
    const attributes = event.attributes ?? {};
    for (const [key, value] of Object.entries(attributes)) {
      if (value !== undefined) attributes[key] = scrubAttribute(key, value, secrets);
    }
  }
  if (span.status.code === SpanStatusCode.ERROR && span.status.message !== undefined) {
    span.setStatus({ code: SpanStatusCode.ERROR, message: scrub(span.status.message, secrets) });
  }
}

/** Scrubs every span as it ends, before any processor after it exports the span. */
const scrubSpans: SpanProcessor = {
  onStart: () => {},
  onEnding: scrubSpan,
  onEnd: () => {},
  forceFlush: async () => {},
  shutdown: async () => {},
};

/** `OTEL_LOG_LEVEL`'s values, read in any case, as NodeSDK reads them. */
const DIAG_LEVELS: Readonly<Record<string, DiagLogLevel>> = {
  none: DiagLogLevel.NONE,
  error: DiagLogLevel.ERROR,
  warn: DiagLogLevel.WARN,
  info: DiagLogLevel.INFO,
  debug: DiagLogLevel.DEBUG,
  verbose: DiagLogLevel.VERBOSE,
  all: DiagLogLevel.ALL,
};

const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** Each value the collector's headers hold (`key=value,…`), as written and decoded. */
function collectorHeaderValues(env: NodeJS.ProcessEnv): string[] {
  return [env.OTEL_EXPORTER_OTLP_HEADERS, env.OTEL_EXPORTER_OTLP_TRACES_HEADERS].flatMap((list) =>
    (list ?? '').split(',').flatMap((pair) => {
      const value = pair.slice(pair.indexOf('=') + 1).trim();
      return [value, decoded(value)];
    }),
  );
}

/**
 * Routes the SDK's own diagnostics, which `OTEL_LOG_LEVEL` turns on, through a logger on stderr
 * scrubbed of the collector's headers (`<service>-tracing`), before anything of the SDK can say a
 * word.
 */
function routeDiagnostics(serviceName: string | undefined): void {
  const level = process.env.OTEL_LOG_LEVEL?.trim();
  if (!level) return;
  const headers = collectorHeaderValues(process.env);
  const log = createLog({
    service: serviceName ? `${serviceName}-tracing` : 'tracing',
    secrets: () => headers,
    level: 'debug',
    destination: { write: (line) => void process.stderr.write(line) },
  });
  const fields = (args: unknown[]): LogFields | undefined =>
    args.length === 0
      ? undefined
      : { args: args.map((arg) => (arg instanceof Error ? safeError(arg) : arg)) };
  const logger: DiagLogger = {
    error: (message, ...args) => log.error(message, fields(args)),
    warn: (message, ...args) => log.warn(message, fields(args)),
    info: (message, ...args) => log.info(message, fields(args)),
    debug: (message, ...args) => log.debug(message, fields(args)),
    verbose: (message, ...args) => log.debug(message, fields(args)),
  };
  diag.setLogger(logger, {
    logLevel: DIAG_LEVELS[level.toLowerCase()] ?? DiagLogLevel.INFO,
    suppressOverrideMessage: true,
  });
}

/**
 * Makes what `make` makes with `OTEL_LOG_LEVEL` out of sight. NodeSDK installs its console logger
 * when it sees the variable, whose lines are unscrubbed and its debug ones on stdout; the logger
 * `routeDiagnostics` installed stays.
 */
function withoutLogLevel<T>(make: () => T): T {
  const level = process.env.OTEL_LOG_LEVEL;
  delete process.env.OTEL_LOG_LEVEL;
  try {
    return make();
  } finally {
    if (level !== undefined) process.env.OTEL_LOG_LEVEL = level;
  }
}

/**
 * Starts tracing incoming and outgoing HTTP requests (`http` and `undici`, which `fetch` runs on),
 * every span scrubbed before `exportTo` sees it. The resource leaves out the process detector,
 * whose `process.command_args` is the whole command line.
 */
export function startTracing(exportTo: SpanProcessor, serviceName: string | undefined): NodeSDK {
  routeDiagnostics(serviceName);
  const sdk = withoutLogLevel(
    () =>
      new NodeSDK({
        serviceName,
        resourceDetectors: [envDetector, hostDetector, osDetector, serviceInstanceIdDetector],
        spanProcessors: [scrubSpans, exportTo],
        metricReaders: [],
        logRecordProcessors: [],
        instrumentations: [
          new HttpInstrumentation({
            ignoreIncomingRequestHook: (request) =>
              UNTRACED_PATHS.has((request.url ?? '').split('?')[0] ?? ''),
          }),
          new UndiciInstrumentation(),
        ],
      }),
  );
  sdk.start();
  return sdk;
}
