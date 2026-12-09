/**
 * What reading a value the other side sent gives: the value as the contract types it, or why it
 * was refused. A reason names the field, never what the field held, so it can be logged.
 */
export type ReadResult<T> = { ok: true; value: T } | { ok: false; reason: string };

export const read = <T>(value: T): ReadResult<T> => ({ ok: true, value });

export const refused = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

/** A plain object: not null, not an array. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An id one side gave a thing: a string with something in it. */
export function isId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** A UTF-16 code unit of a surrogate pair standing alone: in `u` mode a whole pair never matches. */
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

/**
 * Whether `text` is kept exactly as text wherever a store keeps it: it holds no U+0000, which a
 * Postgres text column refuses (the write fails), and no lone surrogate, which no UTF-8 holds (a
 * store writes U+FFFD for it, so two ids that differ here would be one id there).
 */
export function isStorableText(text: string): boolean {
  return !text.includes('\u0000') && !LONE_SURROGATE.test(text);
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * An `https:` origin, or an `http:` one for the machine's own loopback address: no user info,
 * path, query or fragment.
 */
export function isOrigin(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  // `origin` leaves out user info, path, query and fragment, so only the bare origin equals it.
  if (url.origin !== value) return false;
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
}

/** A whole number that survives JSON both ways. */
export function isWholeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/**
 * The first problem with a record's fields: one of `fields` it lacks, or one it has that the
 * contract does not name. An unnamed field is refused rather than ignored, so nothing the
 * contract does not name (an email, say) can ride along to a cell.
 */
export function fieldProblem(
  record: Record<string, unknown>,
  fields: readonly string[],
  what: string,
): string | null {
  const missing = fields.find((field) => !Object.hasOwn(record, field));
  if (missing !== undefined) return `${what} has no \`${missing}\``;
  const extra = Object.keys(record).find((field) => !fields.includes(field));
  if (extra !== undefined) return `${what} has \`${extra}\`, which the contract does not name`;
  return null;
}

/**
 * How many bytes `text` takes in UTF-8, as a request's body or a pipe carries it. A lone
 * surrogate counts as the three bytes of U+FFFD, which is what an encoder writes in its place.
 */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x8_00) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Whether two JSON values say the same thing: the same lists in the same order, and objects with
 * the same keys holding the same values, whatever order the keys come in (a database may keep them
 * in another). It walks the values with a list of its own, never the call stack, so a value nested
 * deeper than a function can recurse is compared too, and it never throws.
 */
export function sameJson(left: unknown, right: unknown): boolean {
  const pending: Array<readonly [unknown, unknown]> = [[left, right]];
  for (let pair = pending.pop(); pair !== undefined; pair = pending.pop()) {
    const [a, b] = pair;
    if (a === b) continue;
    if (Array.isArray(a)) {
      if (!Array.isArray(b) || a.length !== b.length) return false;
      for (let index = 0; index < a.length; index += 1) pending.push([a[index], b[index]]);
      continue;
    }
    if (!isRecord(a) || !isRecord(b)) return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(b, key)) return false;
      pending.push([a[key], b[key]]);
    }
  }
  return true;
}
