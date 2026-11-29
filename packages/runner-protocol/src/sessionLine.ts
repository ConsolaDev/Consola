import { readHostLine } from './hostLine.js';
import type { HostLine } from './hostLine.js';
import { readStartScriptLine } from './startScript.js';

/**
 * What a secret becomes in text that leaves a sandbox for the cell: the runner puts it in place of
 * every secret it takes out of what it says, and the start script in place of the git token in its
 * `clone-failed` line.
 */
export const REDACTED = '[redacted]';

/** One line a session's sandbox printed on its stdout, as its runner reads it. */
export type SessionLine =
  | { readonly kind: 'host'; readonly line: HostLine }
  /** The start script's `exit` (`StartScriptLine`): the clone failed, and the host never ran. */
  | { readonly kind: 'clone-failed'; readonly message: string }
  /** Anything else: not JSON, or no line the protocol names. */
  | { readonly kind: 'other' };

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/**
 * Reads one line of a sandbox's stdout, without its newline: the start script's own line, one of
 * the host's, or neither. It never throws on what it reads.
 */
export function readSessionLine(text: string): SessionLine {
  const json = parseJson(text);
  const script = readStartScriptLine(json);
  if (script.ok) return { kind: 'clone-failed', message: script.value.message };
  const line = readHostLine(json);
  return line.ok ? { kind: 'host', line: line.value } : { kind: 'other' };
}
