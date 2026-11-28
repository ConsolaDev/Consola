/**
 * A line a session's sandbox printed, read as its runner reads one (`@consola/runner`'s
 * `readSessionLine`), with the protocol's readers: the start script's own line, one of the host's,
 * or neither. `bundle.test.ts` reads what the bundle and the start script print with it.
 */
import { readHostLine, readStartScriptLine } from '@consola/runner-protocol';
import type { HostLine } from '@consola/runner-protocol';

/**
 * What the start script writes in a token's place: the runner's own word for a secret it takes
 * out (`@consola/runner`'s `REDACTED`).
 */
export const REDACTED = '[redacted]';

export type SessionLine =
  | { readonly kind: 'host'; readonly line: HostLine }
  | { readonly kind: 'clone-failed'; readonly message: string }
  | { readonly kind: 'other' };

export const readSessionLine = (text: string): SessionLine => {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { kind: 'other' };
  }
  const script = readStartScriptLine(json);
  if (script.ok) return { kind: 'clone-failed', message: script.value.message };
  const line = readHostLine(json);
  return line.ok ? { kind: 'host', line: line.value } : { kind: 'other' };
};
