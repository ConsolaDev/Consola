import { readHostHeaders } from '@consola/runner-protocol';
import type { HostHeaders } from '@consola/runner-protocol';
import type { Sealed } from '../domain/slack.js';
import type { SessionSecrets } from './ports.js';

/**
 * What a request to a session's host must carry to reach it through its sandbox's provider (a
 * locked sandbox's credential, which its runner reports with the host's address), as the app keeps
 * it: sealed under `SESSION_SECRETS_KEY` as the JSON of the headers, never in the clear, never in
 * a session's answer or a log. Only the app's own calls to a host (a follow-up) and the gateway's
 * route open it.
 */

/**
 * The headers to keep, sealed, or null for none. Without a sealer the app has no runner (the key
 * is one of the runner's settings), so no runner could have reported any; were one to, nothing is
 * kept in the clear.
 */
export function sealHostHeaders(
  secrets: SessionSecrets | null,
  headers: HostHeaders | undefined,
): Sealed | null {
  if (headers === undefined || Object.keys(headers).length === 0 || secrets === null) return null;
  return secrets.seal(JSON.stringify(headers));
}

/**
 * The headers kept for a host: none (`{}`) when none were kept, or null when they cannot be opened
 * (sealed under another key, changed, or no key to open them with), so no call reaches the host
 * without them.
 */
export function openHostHeaders(
  secrets: SessionSecrets | null,
  sealed: Sealed | null,
): HostHeaders | null {
  if (sealed === null) return {};
  if (secrets === null) return null;
  const text = secrets.open(sealed);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const read = readHostHeaders(value);
  return read.ok ? read.value : null;
}
