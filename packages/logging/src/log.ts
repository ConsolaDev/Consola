import { isSpanContextValid, trace } from '@opentelemetry/api';
import pino from 'pino';
import { safeError } from './error.ts';
import { currentRequestId } from './request.ts';
import { REDACT_PATHS, REDACTED, rememberSecrets, scrub } from './scrub.ts';

/** Ids, kinds and counts; `err` is the cause. */
export type LogFields = Readonly<Record<string, unknown>>;

export interface Log {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(fields: LogFields): Log;
}

export type LogOptions = {
  /** 'cloud-api', 'session-gateway', 'relay', 'runner'. */
  service: string;
  /** Read for every line, so a set that changes is honoured. */
  secrets?: () => Iterable<string>;
  /** Defaults to `LOG_LEVEL`, else 'info'. */
  level?: string;
  /** Defaults to stdout. */
  destination?: pino.DestinationStream;
};

const noSecrets = (): Iterable<string> => [];

type LineContext = { requestId?: string; trace_id?: string; span_id?: string };

function lineContext(): LineContext {
  const fields: LineContext = {};
  const requestId = currentRequestId();
  if (requestId !== undefined) fields.requestId = requestId;
  const span = trace.getActiveSpan()?.spanContext();
  if (span && isSpanContextValid(span)) {
    fields.trace_id = span.traceId;
    fields.span_id = span.spanId;
  }
  return fields;
}

function adapt(logger: pino.Logger): Log {
  return {
    debug: (message, fields = {}) => logger.debug(fields, message),
    info: (message, fields = {}) => logger.info(fields, message),
    warn: (message, fields = {}) => logger.warn(fields, message),
    error: (message, fields = {}) => logger.error(fields, message),
    child: (fields) => adapt(logger.child(fields)),
  };
}

export function createLog(options: LogOptions): Log {
  const secrets = options.secrets ?? noSecrets;
  rememberSecrets(secrets);
  const logger = pino(
    {
      level: options.level ?? process.env.LOG_LEVEL ?? 'info',
      base: { service: options.service },
      timestamp: pino.stdTimeFunctions.isoTime,
      formatters: { level: (label) => ({ level: label }) },
      serializers: { err: safeError },
      redact: { paths: [...REDACT_PATHS], censor: REDACTED },
      mixin: lineContext,
      hooks: { streamWrite: (line) => scrub(line, secrets()) },
    },
    options.destination,
  );
  return adapt(logger);
}
