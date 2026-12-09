/**
 * How the edge logs: one JSON line per event on the console, which Workers Logs keeps.
 * `@consola/logging` is Node's (pino writing to a file descriptor, OpenTelemetry's Node SDK), so
 * the edge keeps its rule instead: a field is an id, a kind or a count, never a header, a body, a
 * token or a URL. Fields take plain values alone, so no request or error object can be logged
 * whole.
 */
export type LogFields = Readonly<Record<string, string | number | boolean>>;

export type Log = {
  info(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
};

const line = (level: 'info' | 'error', message: string, fields: LogFields) =>
  JSON.stringify({ ...fields, level, service: 'edge', message });

export const consoleLog: Log = {
  info: (message, fields = {}) => console.info(line('info', message, fields)),
  error: (message, fields = {}) => console.error(line('error', message, fields)),
};

/** What failed, in a word the log may hold: an error's class, never its message. */
export const kindOf = (caught: unknown): string =>
  caught instanceof Error ? caught.name : typeof caught;
