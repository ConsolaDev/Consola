const MAX_CAUSES = 5;
const MAX_ERRORS = 10;

export type SafeError = {
  type: string;
  message?: string;
  stack?: string;
  code?: string | number;
  cause?: unknown;
  errors?: unknown[];
};

/** A stack's frame: `    at name (file:line:column)`. */
const FRAME = /^\s+at /;

/** The first line of a message, which names the failure; what follows is often its payload. */
const firstLine = (text: string): string => text.split('\n', 1)[0] ?? '';

/** A stack's first line and its frames, without the rest of the message they would repeat. */
function framesOf(stack: string): string {
  const [head = '', ...rest] = stack.split('\n');
  return [head, ...rest.filter((line) => FRAME.test(line))].join('\n');
}

/**
 * What a failure says, and nothing it carries: its class, the first line of its message, its
 * stack's frames and `code`, its chain of causes and an `AggregateError`'s errors, each cut off past
 * a few. Every other property is left out, since an SDK's error can carry the request it sent or
 * the response it got, headers and all; and so is a message's second line on, where a query's error
 * lists the values it was given (Drizzle's `params:`). A string, number or boolean that was thrown
 * is logged as it is.
 */
export function safeError(value: unknown, depth = 0): unknown {
  if (typeof value !== 'object' || value === null) return value;
  const fields = value as Record<string, unknown>;
  const type =
    value.constructor?.name || (typeof fields.name === 'string' ? fields.name : 'Object');
  const safe: SafeError = { type };
  if (typeof fields.message === 'string') safe.message = firstLine(fields.message);
  if (typeof fields.stack === 'string') safe.stack = framesOf(fields.stack);
  if (typeof fields.code === 'string' || typeof fields.code === 'number') safe.code = fields.code;
  if (depth >= MAX_CAUSES) return safe;
  if (fields.cause !== undefined) safe.cause = safeError(fields.cause, depth + 1);
  if (Array.isArray(fields.errors)) {
    safe.errors = fields.errors.slice(0, MAX_ERRORS).map((error) => safeError(error, depth + 1));
  }
  return safe;
}
