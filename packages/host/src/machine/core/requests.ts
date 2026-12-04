/**
 * What desktop main asks of the machine host over its socket, beside the conversations
 * themselves: the paths (`MACHINE_SESSIONS_PATH`, and an open session's saved app documents
 * under it) and the readers of their bodies. Main is the only client: the socket is `0600` in a
 * `0700` folder, so no credential travels (`machine/adapters/machineServer.ts`).
 */
import type { RuntimeMode } from '@consola/conversation';
import { isFolderAnswer } from '@consola/runner-protocol';
import type { FolderAnswer } from '@consola/runner-protocol';
import { isRuntimeMode } from './openingMode.ts';
import { readHarnessRecord } from './harnessRecord.ts';
import type { HarnessRecord } from './harnessRecord.ts';

/** `GET` lists the open sessions, `POST` opens one; `DELETE <path>/<id>` closes one. */
export const MACHINE_SESSIONS_PATH = '/machine/sessions';

/**
 * `GET`: every thread's worktree in the record, archived ones included, and the folders a
 * preparation or a handoff has claimed but not yet bound or removed (`MachineWorktrees`), which
 * main reads before it takes a folder under its worktrees folder for an orphan. Served only by a
 * host started with a worktrees folder.
 */
export const MACHINE_WORKTREES_PATH = '/machine/worktrees';

/**
 * `GET <MACHINE_SESSIONS_PATH>/<session id>/<APP_DOCUMENTS_SEGMENT>/<attachment id>`: an MCP app's
 * document the orchestration saved for that open session's thread (42.43, CON-211).
 */
export const APP_DOCUMENTS_SEGMENT = 'app-documents';

/** The query parameter of `GET /ws` that names the open session a socket is served. */
export const SESSION_QUERY_PARAM = 'session';

/** The largest request body the machine host reads. */
export const MACHINE_REQUEST_MAX_BYTES = 64 * 1024;

/** A session id: what the desktop makes (a UUID), or any id of these characters. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

/**
 * An attachment id as a path names it: what t3's attachment store makes (`<thread>-<uuid>`, maybe
 * `-<extension>`), or any id of these characters. Whether it names a document is the thread's to
 * say (`machine/core/appDocuments.ts`).
 */
const ATTACHMENT_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,199}$/;

/**
 * Opening a session: its id, its folder, the harness record it runs on, if any its model, if the
 * person gave one their answer for the folder (`FolderAnswer`, which main keeps: may the folder's
 * own settings load? `machine/core/folderTrust.ts`), and the access mode a new thread opens in
 * (the person's last choice, which main keeps; `openingRuntimeMode` makes it one the harness
 * offers, and a thread the record holds keeps its own).
 */
export type OpenRequest = {
  readonly sessionId: string;
  readonly cwd: string;
  readonly harness: HarnessRecord;
  readonly model?: string;
  readonly folderAnswer?: FolderAnswer;
  readonly runtimeMode?: RuntimeMode;
};

/**
 * One open session, as an open and the list answer it: its harness record, and the record's
 * instance it runs on (`harness-<id>`, which loads what its CLI loads of the folder, or
 * `nofolder-<id>`, which loads nothing of it), the only instance its commands may name.
 */
export type OpenSessionView = {
  readonly sessionId: string;
  readonly harnessId: string;
  readonly instanceId: string;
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
  const { sessionId, cwd, harness, model, folderAnswer, runtimeMode } = value as Record<
    string,
    unknown
  >;
  if (!isSessionId(sessionId)) {
    return { problem: 'sessionId must be letters, digits, ".", ":", "-" and "_", 200 at most.' };
  }
  if (typeof cwd !== 'string' || !cwd.startsWith('/')) {
    return { problem: 'cwd must be an absolute path.' };
  }
  if (model !== undefined && (typeof model !== 'string' || model.trim() === '')) {
    return { problem: 'model, when given, must be a model name.' };
  }
  if (folderAnswer !== undefined && !isFolderAnswer(folderAnswer)) {
    return { problem: 'folderAnswer, when given, must be "yes" or "no".' };
  }
  if (runtimeMode !== undefined && !isRuntimeMode(runtimeMode)) {
    return {
      problem:
        'runtimeMode, when given, must be "approval-required", "auto-accept-edits", "auto" or "full-access".',
    };
  }
  const record = readHarnessRecord(harness);
  if ('problem' in record) return record;
  return {
    sessionId,
    cwd,
    harness: record,
    ...(model === undefined ? {} : { model }),
    ...(folderAnswer === undefined ? {} : { folderAnswer }),
    ...(runtimeMode === undefined ? {} : { runtimeMode }),
  };
}

/** The session id a `DELETE` names (`<MACHINE_SESSIONS_PATH>/<id>`), or null for another path. */
export function sessionIdOfPath(pathname: string): string | null {
  const prefix = `${MACHINE_SESSIONS_PATH}/`;
  if (!pathname.startsWith(prefix)) return null;
  // Session ids need no escaping, so a path is taken as written: `%` is no character of one.
  const id = pathname.slice(prefix.length);
  return isSessionId(id) ? id : null;
}

/** An app document a `GET` names (`<MACHINE_SESSIONS_PATH>/<id>/app-documents/<attachment id>`). */
export type AppDocumentPath = {
  readonly sessionId: string;
  readonly attachmentId: string;
};

/** The app document a path names, or null for another path. Ids need no escaping. */
export function appDocumentOfPath(pathname: string): AppDocumentPath | null {
  const prefix = `${MACHINE_SESSIONS_PATH}/`;
  if (!pathname.startsWith(prefix)) return null;
  const parts = pathname.slice(prefix.length).split('/');
  if (parts.length !== 3 || parts[1] !== APP_DOCUMENTS_SEGMENT) return null;
  const [sessionId = '', , attachmentId = ''] = parts;
  return isSessionId(sessionId) && ATTACHMENT_ID.test(attachmentId)
    ? { sessionId, attachmentId }
    : null;
}
