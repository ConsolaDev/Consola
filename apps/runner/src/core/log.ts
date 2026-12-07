/**
 * The runner's log, the port its adapters say what happened through: a line is an Effect, with
 * ids and kinds as fields and a failure's cause as `err`. `bin.ts` fills it with
 * `@consola/logging`'s logger (`effectLog` over `createLog`), which writes each line as JSON to
 * stderr, scrubbed of every secret the runner holds then. Pure: no I/O of its own.
 */
import * as Effect from 'effect/Effect';

/** What the runner says happened: ids and kinds as fields, a failure's cause as `err`. */
export type LogFields = Readonly<Record<string, unknown>>;

/** A logger that writes as it is called, as `@consola/logging`'s `Log` does. */
export type LineLog = {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(fields: LogFields): LineLog;
};

/** The runner's log: each line written when its Effect runs. */
export type Log = {
  readonly debug: (message: string, fields?: LogFields) => Effect.Effect<void>;
  readonly info: (message: string, fields?: LogFields) => Effect.Effect<void>;
  readonly warn: (message: string, fields?: LogFields) => Effect.Effect<void>;
  readonly error: (message: string, fields?: LogFields) => Effect.Effect<void>;
  readonly child: (fields: LogFields) => Log;
};

/** `lines`, each line an Effect that writes it. */
export function effectLog(lines: LineLog): Log {
  return {
    debug: (message, fields) => Effect.sync(() => lines.debug(message, fields)),
    info: (message, fields) => Effect.sync(() => lines.info(message, fields)),
    warn: (message, fields) => Effect.sync(() => lines.warn(message, fields)),
    error: (message, fields) => Effect.sync(() => lines.error(message, fields)),
    child: (fields) => effectLog(lines.child(fields)),
  };
}
