import { request } from 'node:http';
import type { FolderAnswer, FolderQuestion, readMachineRefusal } from '@consola/runner-protocol';

/**
 * Main's calls to the machine host, over its Unix socket (`@consola/host`'s
 * `machine/adapters/machineServer.ts`): list, open and close sessions. No credential travels:
 * the socket is `0600` in a `0700` folder, the person's own user's alone.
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

/** How long an open may take: it waits for t3 to hydrate the record's instance, maybe a probe. */
const OPEN_TIMEOUT_MS = 60_000;

/** How long a list or close may take. */
const CALL_TIMEOUT_MS = 15_000;

/** The largest answer main reads. */
const ANSWER_MAX_BYTES = 256 * 1024;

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

/** The host answered something main cannot read, or did not answer. */
export class MachineHostCallFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MachineHostCallFailed';
  }
}

interface Answer {
  status: number;
  body: string;
}

function call(
  socketPath: string,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body: unknown,
  timeoutMs: number,
): Promise<Answer> {
  return new Promise<Answer>((resolve, reject) => {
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
          if (size > ANSWER_MAX_BYTES) {
            response.destroy();
            reject(new MachineHostCallFailed('The machine host answered more than main reads.'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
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

/** Main's calls, bound to nothing: each names the socket the host is on now. */
export interface MachineHostCalls {
  open: (socketPath: string, open: MachineOpenRequest) => Promise<MachineOpenAnswer>;
  list: (socketPath: string) => Promise<MachineSessionView[]>;
  close: (socketPath: string, sessionId: string) => Promise<boolean>;
}

export const machineHostCalls: MachineHostCalls = {
  open: openMachineSession,
  list: listMachineSessions,
  close: closeMachineSession,
};
