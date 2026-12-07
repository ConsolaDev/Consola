import type { AttributeValue } from '@opentelemetry/api';
import { SpanStatusCode } from '@opentelemetry/api';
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

/**
 * Starts tracing incoming and outgoing HTTP requests (`http` and `undici`, which `fetch` runs on),
 * every span scrubbed before `exportTo` sees it. The resource leaves out the process detector,
 * whose `process.command_args` is the whole command line.
 */
export function startTracing(exportTo: SpanProcessor, serviceName: string | undefined): NodeSDK {
  const sdk = new NodeSDK({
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
  });
  sdk.start();
  return sdk;
}
