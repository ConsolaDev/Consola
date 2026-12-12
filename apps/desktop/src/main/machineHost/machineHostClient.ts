import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { FolderAnswer, FolderQuestion, readMachineRefusal } from '@consola/runner-protocol';
import type { ConversationRuntimeMode } from '../../shared/preferences';

/**
 * Main's calls to the machine host, over its Unix socket (`@consola/host`'s
 * `machine/adapters/machineServer.ts`): list, open and close sessions, read an open session's
 * saved MCP app document, and list the worktrees the host's threads name. No credential travels: the socket is `0600` in a `0700`
 * folder, the person's own user's alone.
 *
 * An open names its harness record whole, `binaryPath` included, and the host runs that binary
 * as the person. So the request is built by main from main's records (`ConversationService`),
 * never from what a window sends.
 *
 * `@consola/runner-protocol` is ESM, which main's CommonJS loads with `require`, from inside
 * `app.asar` once packaged. So it is loaded only when the first call needs it
 * (`loadRunnerProtocol`), never as main's modules load: should it fail, only conversations stop,
 * in words, and every other IPC handler is there.
 */

/** The host's routes (`@consola/host`'s `machine/core/requests.ts`; pinned by this module's test). */
export const MACHINE_SESSIONS_PATH = '/machine/sessions';

/** The query parameter of `GET /ws` naming the open session a socket is served. */
export const SESSION_QUERY_PARAM = 'session';

/** `<MACHINE_SESSIONS_PATH>/<id>/<APP_DOCUMENTS_SEGMENT>/<attachment id>`: a saved app document. */
export const APP_DOCUMENTS_SEGMENT = 'app-documents';

/**
 * The worktrees the host's threads name, and the folders it is preparing (`@consola/host`'s
 * `MACHINE_WORKTREES_PATH`): what main reads before it calls a managed worktree an orphan.
 */
export const MACHINE_WORKTREES_PATH = '/machine/worktrees';

/**
 * The sandbox every app document is served in (`@consola/conversation/mcpApp`'s
 * `MCP_APP_FRAME_SANDBOX`, pinned by this module's test): its scripts and forms run, at an opaque
 * origin, never the page's, with no popup, top navigation or download.
 */
export const APP_DOCUMENT_SANDBOX = 'allow-scripts allow-forms';

/**
 * The headers of an app document's answer besides its policy: `mcpAppDocumentResponse`'s, which
 * the host answers with (pinned by this module's test). Main sends these and the policy, and
 * nothing else of the host's.
 */
export const APP_DOCUMENT_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

/**
 * The largest app document main reads: the largest the orchestration saves and a record names
 * (`@consola/runner-protocol`'s `CONVERSATION_RECORD_APP_DOCUMENT_MAX_BYTES`, 5 MiB and 72 KiB),
 * with 64 KiB of room for the bootstraps the host puts in front of it (pinned by this module's
 * test: main loads the protocol only when a call needs it).
 */
export const APP_DOCUMENT_MAX_BYTES = 5 * 1024 * 1024 + 72 * 1024 + 64 * 1024;

/** How long an open may take: it waits for t3 to hydrate the record's instance, maybe a probe. */
const OPEN_TIMEOUT_MS = 60_000;

/** How long a list or close may take. */
const CALL_TIMEOUT_MS = 15_000;

/** The largest answer main reads. */
const ANSWER_MAX_BYTES = 256 * 1024;

/**
 * The largest worktree listing main reads: every thread in the host's record names its folder,
 * archived ones included, so it outgrows the other answers (about twenty thousand threads).
 */
export const WORKTREES_ANSWER_MAX_BYTES = 4 * 1024 * 1024;

/** A harness record as the host reads it: the desktop's `Harness` launch fields. */
export interface MachineHarnessRecord {
  id: string;
  driverId: string;
  binaryPath?: string;
  configDir?: string;
  extraArgs: string[];
}

/** An open, as `POST /machine/sessions` reads it. */
export interface MachineOpenRequest {
  sessionId: string;
  cwd: string;
  harness: MachineHarnessRecord;
  model?: string;
  folderAnswer?: FolderAnswer;
  /**
   * The access mode a new thread opens in: the person's last choice (`Preferences`), which the
   * host makes one the harness offers. A thread the host already holds keeps its own.
   */
  runtimeMode?: ConversationRuntimeMode;
}

/** One open session, as the host answers an open and the list. */
export interface MachineSessionView {
  sessionId: string;
  harnessId: string;
  /** `harness-<id>`, which loads its folder's own settings, or `nofolder-<id>`, which does not. */
  instanceId: string;
  cwd: string;
}

/** What the host answered an open. */
export type MachineOpenAnswer =
  | { status: 'opened'; session: MachineSessionView }
  | { status: 'question'; reason: string; question: FolderQuestion }
  | { status: 'refused'; reason: string };

/**
 * What the host answered for an app document: the document, served as the host answered it (its
 * bytes and the policy its tool declared, with the frame's sandbox first), or none, in words.
 */
export type MachineAppDocument =
  | { status: 'document'; body: Buffer; policy: string }
  | { status: 'none'; reason: string };

/** A worktree a thread on the host names, archived threads' included. */
export interface MachineThreadWorktree {
  threadId: string;
  /** The session's thread a side chat belongs to; null for a session's own thread. */
  parentThreadId: string | null;
  worktreePath: string;
}

/**
 * What the host answers for `MACHINE_WORKTREES_PATH`: every worktree its threads name, and the
 * folders a preparation or a handoff claimed and has not yet bound or removed.
 */
export interface MachineWorktrees {
  worktrees: MachineThreadWorktree[];
  preparing: string[];
}

/** The host answered something main cannot read, or did not answer. */
export class MachineHostCallFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MachineHostCallFailed';
  }
}

/** The host answered more than main reads for that call. */
export class MachineHostAnswerTooLarge extends MachineHostCallFailed {
  constructor(message: string) {
    super(message);
    this.name = 'MachineHostAnswerTooLarge';
  }
}

interface Answer {
  status: number;
  body: string;
}

interface RawAnswer extends Answer {
  bytes: Buffer;
  headers: IncomingHttpHeaders;
}

function call(
  socketPath: string,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body: unknown,
  timeoutMs: number,
  maxBytes = ANSWER_MAX_BYTES,
): Promise<RawAnswer> {
  return new Promise<RawAnswer>((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const asked = request(
      {
        socketPath,
        method,
        path,
        headers:
          text === undefined
            ? {}
            : {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength(text),
              },
      },
      (response) => {
        let size = 0;
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            response.destroy();
            reject(
              new MachineHostAnswerTooLarge('The machine host answered more than main reads.'),
            );
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () => {
          const bytes = Buffer.concat(chunks);
          resolve({
            status: response.statusCode ?? 0,
            body: bytes.toString('utf8'),
            bytes,
            headers: response.headers,
          });
        });
        response.on('error', (error) => reject(new MachineHostCallFailed(error.message)));
      },
    );
    asked.setTimeout(timeoutMs, () => {
      asked.destroy(new MachineHostCallFailed('The machine host did not answer in time.'));
    });
    asked.once('error', (error) =>
      reject(
        error instanceof MachineHostCallFailed ? error : new MachineHostCallFailed(error.message),
      ),
    );
    asked.end(text);
  });
}

function json(body: string): unknown {
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return undefined;
  }
}

/** Reads a session view strictly: exactly its four fields, each a string. */
export function readSessionView(value: unknown): MachineSessionView | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  if (keys.join(',') !== 'cwd,harnessId,instanceId,sessionId') return null;
  const { sessionId, harnessId, instanceId, cwd } = record;
  if (
    typeof sessionId !== 'string' ||
    typeof harnessId !== 'string' ||
    typeof instanceId !== 'string' ||
    typeof cwd !== 'string'
  ) {
    return null;
  }
  return { sessionId, harnessId, instanceId, cwd };
}

/** What main reads of `@consola/runner-protocol`: the host's refusal. */
export interface RunnerProtocol {
  readMachineRefusal: typeof readMachineRefusal;
}

let runnerProtocol: Promise<RunnerProtocol> | undefined;

/**
 * `@consola/runner-protocol`, loaded once, on first use; rejects with `MachineHostCallFailed` in
 * words when it cannot be.
 */
export function loadRunnerProtocol(): Promise<RunnerProtocol> {
  runnerProtocol ??= import('@consola/runner-protocol').then(
    ({ readMachineRefusal: read }) => ({ readMachineRefusal: read }),
    (error: unknown) => {
      throw new MachineHostCallFailed(
        `Conversations are off: main could not load @consola/runner-protocol (${error instanceof Error ? error.message : String(error)}).`,
      );
    },
  );
  return runnerProtocol;
}

/** Reads what the host answered an open: the session, its question, or its refusal in words. */
export function readOpenAnswer(answer: Answer, protocol: RunnerProtocol): MachineOpenAnswer {
  const body = json(answer.body);
  if (answer.status === 201) {
    const session = readSessionView(body);
    if (!session) {
      throw new MachineHostCallFailed('The machine host opened a session it did not describe.');
    }
    return { status: 'opened', session };
  }
  if (answer.status >= 400 && answer.status < 500) {
    const refusal = protocol.readMachineRefusal(body);
    if (!refusal.ok) {
      throw new MachineHostCallFailed(
        `The machine host refused the open unreadably (${answer.status}).`,
      );
    }
    const { error, question } = refusal.value;
    // Only a `409` waits for the person; a question on any other refusal is not one main asks.
    if (answer.status === 409 && question !== undefined) {
      return { status: 'question', reason: error, question };
    }
    return { status: 'refused', reason: error };
  }
  throw new MachineHostCallFailed(
    `The machine host could not open the session (${answer.status}).`,
  );
}

export async function openMachineSession(
  socketPath: string,
  open: MachineOpenRequest,
): Promise<MachineOpenAnswer> {
  // Before the open is sent: a host's answer main cannot read opens nothing.
  const protocol = await loadRunnerProtocol();
  return readOpenAnswer(
    await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, open, OPEN_TIMEOUT_MS),
    protocol,
  );
}

export async function listMachineSessions(socketPath: string): Promise<MachineSessionView[]> {
  const answer = await call(socketPath, 'GET', MACHINE_SESSIONS_PATH, undefined, CALL_TIMEOUT_MS);
  const body = json(answer.body) as { sessions?: unknown } | undefined;
  if (answer.status !== 200 || !Array.isArray(body?.sessions)) {
    throw new MachineHostCallFailed(
      `The machine host did not list its sessions (${answer.status}).`,
    );
  }
  return body.sessions.map((entry) => {
    const view = readSessionView(entry);
    if (!view) {
      throw new MachineHostCallFailed('The machine host listed a session it did not describe.');
    }
    return view;
  });
}

const absolute = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('/');

/**
 * Reads the host's worktree listing, or null when any part of it is not what main reads: every
 * thread's id, its parent (a string or null) and an absolute folder, and every preparing folder
 * absolute. Fields beyond those are left unread. A listing main cannot read whole is none: a
 * folder judged an orphan on a partial listing could be a live thread's.
 */
export function readWorktreesAnswer(value: unknown): MachineWorktrees | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  if (!('worktrees' in value) || !('preparing' in value)) return null;
  const { worktrees, preparing } = value;
  if (!Array.isArray(worktrees) || !Array.isArray(preparing)) return null;
  const entries: readonly unknown[] = worktrees;
  const read: MachineThreadWorktree[] = [];
  for (const entry of entries) {
    const worktree = readThreadWorktree(entry);
    if (!worktree) return null;
    read.push(worktree);
  }
  const folders: readonly unknown[] = preparing;
  const preparingRead: string[] = [];
  for (const folder of folders) {
    if (!absolute(folder)) return null;
    preparingRead.push(folder);
  }
  return { worktrees: read, preparing: preparingRead };
}

/** One thread's entry of the listing, or null when it is not what main reads. */
function readThreadWorktree(entry: unknown): MachineThreadWorktree | null {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return null;
  if (!('threadId' in entry) || !('parentThreadId' in entry) || !('worktreePath' in entry)) {
    return null;
  }
  const { threadId, parentThreadId, worktreePath } = entry;
  if (typeof threadId !== 'string' || threadId === '') return null;
  if (parentThreadId !== null && typeof parentThreadId !== 'string') return null;
  if (!absolute(worktreePath)) return null;
  return { threadId, parentThreadId, worktreePath };
}

/** The worktrees the host's threads name, and the folders it is preparing. */
export async function listMachineWorktrees(socketPath: string): Promise<MachineWorktrees> {
  const answer = await call(
    socketPath,
    'GET',
    MACHINE_WORKTREES_PATH,
    undefined,
    CALL_TIMEOUT_MS,
    WORKTREES_ANSWER_MAX_BYTES,
  );
  if (answer.status !== 200) {
    throw new MachineHostCallFailed(
      `The machine host did not list its worktrees (${answer.status}).`,
    );
  }
  const read = readWorktreesAnswer(json(answer.body));
  if (!read) throw new MachineHostCallFailed('The machine host listed worktrees unreadably.');
  return read;
}

/** Closes an open session: true when it was open, false when none was. */
export async function closeMachineSession(socketPath: string, sessionId: string): Promise<boolean> {
  const answer = await call(
    socketPath,
    'DELETE',
    `${MACHINE_SESSIONS_PATH}/${encodeURIComponent(sessionId)}`,
    undefined,
    CALL_TIMEOUT_MS,
  );
  if (answer.status === 204) return true;
  if (answer.status === 404) return false;
  throw new MachineHostCallFailed(
    `The machine host did not close session ${sessionId} (${answer.status}).`,
  );
}

/**
 * Reads what the host answered for an app document strictly: a `200` whose headers are exactly
 * `APP_DOCUMENT_HEADERS` and a policy that starts with the frame's sandbox, or a `404` refusal.
 * Anything else throws: main never serves a document whose answer it cannot vouch for.
 */
export function readAppDocumentAnswer(
  answer: RawAnswer,
  protocol: RunnerProtocol,
): MachineAppDocument {
  if (answer.status === 404) {
    const refusal = protocol.readMachineRefusal(json(answer.body));
    if (!refusal.ok) {
      throw new MachineHostCallFailed('The machine host refused an app document unreadably.');
    }
    return { status: 'none', reason: refusal.value.error };
  }
  if (answer.status !== 200) {
    throw new MachineHostCallFailed(
      `The machine host did not answer the app document (${answer.status}).`,
    );
  }
  for (const [name, value] of Object.entries(APP_DOCUMENT_HEADERS)) {
    if (answer.headers[name.toLowerCase()] !== value) {
      throw new MachineHostCallFailed(`The machine host answered an app document without ${name}.`);
    }
  }
  const policy = answer.headers['content-security-policy'];
  if (typeof policy !== 'string' || !policy.startsWith(`sandbox ${APP_DOCUMENT_SANDBOX}; `)) {
    throw new MachineHostCallFailed('The machine host answered an app document with no sandbox.');
  }
  return { status: 'document', body: answer.bytes, policy };
}

/**
 * An open session's saved MCP app document (`attachmentId`), as the host serves it: only one its
 * thread drew. `hostSessionId` is the session's id on the host (`hostSessionIdOf`).
 */
export async function readMachineAppDocument(
  socketPath: string,
  hostSessionId: string,
  attachmentId: string,
): Promise<MachineAppDocument> {
  const protocol = await loadRunnerProtocol();
  const path = `${MACHINE_SESSIONS_PATH}/${encodeURIComponent(hostSessionId)}/${APP_DOCUMENTS_SEGMENT}/${encodeURIComponent(attachmentId)}`;
  return readAppDocumentAnswer(
    await call(socketPath, 'GET', path, undefined, CALL_TIMEOUT_MS, APP_DOCUMENT_MAX_BYTES),
    protocol,
  );
}

/** Main's calls, bound to nothing: each names the socket the host is on now. */
export interface MachineHostCalls {
  open: (socketPath: string, open: MachineOpenRequest) => Promise<MachineOpenAnswer>;
  list: (socketPath: string) => Promise<MachineSessionView[]>;
  close: (socketPath: string, sessionId: string) => Promise<boolean>;
  appDocument: (
    socketPath: string,
    hostSessionId: string,
    attachmentId: string,
  ) => Promise<MachineAppDocument>;
  worktrees: (socketPath: string) => Promise<MachineWorktrees>;
}

export const machineHostCalls: MachineHostCalls = {
  open: openMachineSession,
  list: listMachineSessions,
  close: closeMachineSession,
  appDocument: readMachineAppDocument,
  worktrees: listMachineWorktrees,
};
