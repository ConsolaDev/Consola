/**
 * What desktop main asks of the machine host over its socket, before any conversation: the paths
 * (`MACHINE_SESSIONS_PATH`) and the readers of their bodies. Main is the only client: the socket
 * is `0600` in a `0700` folder, so no credential travels (`machine/adapters/machineServer.ts`).
 */
import { readHarnessRecord } from './harnessRecord.ts';
import type { HarnessRecord } from './harnessRecord.ts';

/** `GET` lists the open sessions, `POST` opens one; `DELETE <path>/<id>` closes one. */
export const MACHINE_SESSIONS_PATH = '/machine/sessions';

/** The query parameter of `GET /ws` that names the open session a socket is served. */
export const SESSION_QUERY_PARAM = 'session';

/** The largest request body the machine host reads. */
export const MACHINE_REQUEST_MAX_BYTES = 64 * 1024;

/** A session id: what the desktop makes (a UUID), or any id of these characters. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

/** Opening a session: its id, its folder, the harness record it runs on and, if any, its model. */
export type OpenRequest = {
  readonly sessionId: string;
  readonly cwd: string;
  readonly harness: HarnessRecord;
  readonly model?: string;
};

/** One open session, as the list answers it. */
export type OpenSessionView = {
  readonly sessionId: string;
  readonly harnessId: string;
  readonly cwd: string;
};

export function isSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

/** Reads an open request from JSON, or says what is wrong with it. */
export function readOpenRequest(value: unknown): OpenRequest | { readonly problem: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { problem: 'The request must be a JSON object.' };
  }
  const { sessionId, cwd, harness, model } = value as Record<string, unknown>;
  if (!isSessionId(sessionId)) {
    return { problem: 'sessionId must be letters, digits, ".", ":", "-" and "_", 200 at most.' };
  }
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) {
    return { problem: 'cwd must be an absolute path.' };
  }
  if (model !== undefined && (typeof model !== 'string' || model.trim() === '')) {
    return { problem: 'model, when given, must be a model name.' };
  }
  const record = readHarnessRecord(harness);
  if ('problem' in record) return record;
  return { sessionId, cwd, harness: record, ...(model === undefined ? {} : { model }) };
}

/** The session id a `DELETE` names (`<MACHINE_SESSIONS_PATH>/<id>`), or null for another path. */
export function sessionIdOfPath(pathname: string): string | null {
  const prefix = `${MACHINE_SESSIONS_PATH}/`;
  if (!pathname.startsWith(prefix)) return null;
  // Session ids need no escaping, so a path is taken as written: `%` is no character of one.
  const id = pathname.slice(prefix.length);
  return isSessionId(id) ? id : null;
}
