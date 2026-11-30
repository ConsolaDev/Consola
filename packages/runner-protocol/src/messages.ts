import { readAgentRun, readAgentRunReport } from './agentRun.js';
import type { AgentRun, AgentRunReport } from './agentRun.js';
import {
  CONVERSATION_RECORD_ID_MAX,
  readConversationRecordEnd,
  readConversationRecordHead,
} from './conversationRecord.js';
import type { ConversationRecordEnd, ConversationRecordHead } from './conversationRecord.js';
import { readHostHeaders } from './hostHeaders.js';
import type { HostHeaders } from './hostHeaders.js';
import { fieldProblem, isId, isRecord, isWholeNumber, read, refused, utf8Length } from './read.js';
import type { ReadResult } from './read.js';
import { isLinkPort } from './sandboxLink.js';

/**
 * The largest frame either side of the runner's socket sends or reads, in bytes: room for a
 * `session.start` carrying an agent run's prompt and files. Past it the socket closes with 1009.
 */
export const RUNNER_SOCKET_FRAME_LIMIT_BYTES = 4 * 1024 * 1024;

/** The agent CLIs a runner can start a session with. */
export const HARNESSES = ['claude', 'codex'] as const;
export type Harness = (typeof HARNESSES)[number];

export function isHarness(value: unknown): value is Harness {
  return typeof value === 'string' && (HARNESSES as readonly string[]).includes(value);
}

/** A repository as `owner/name`, the way a runner offers it and a session asks for it. */
export type Repository = string;

const REPOSITORY = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

/**
 * `owner/name`. The name may not be `.` or `..` or start with `.`, so a repository can never name
 * a path above the folder it is cloned into, nor `.git`.
 */
export function isRepository(value: unknown): value is Repository {
  if (typeof value !== 'string' || !REPOSITORY.test(value)) return false;
  return !(value.split('/')[1] ?? '.').startsWith('.');
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * The origin a session's host listens on, as `exposePort` gives it: an `https:` origin, or an
 * `http:` origin for the machine's own loopback address (local sandboxes). It carries no user
 * info, path, query or fragment, and `ws:` and `wss:` are refused: the chat's client adds its own
 * scheme.
 */
export function isHostUrl(value: unknown): value is string {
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

/** How a session's sandbox ended, as far as the runner reports it. */
export const ENDED_STATUSES = ['stopped', 'failed'] as const;
export type EndedStatus = (typeof ENDED_STATUSES)[number];

/** Every status a session update can name. */
export const SESSION_STATUSES = ['running', ...ENDED_STATUSES] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/**
 * A session that ended while the runner's socket was down. `hello` carries them, so the cell
 * records the real end and never takes the session for one lost in a restart.
 */
export type EndedSession = { sessionId: string; status: EndedStatus; error?: string };

/** The first message on a runner's socket: what it offers and what it still holds. */
export type RunnerHello = {
  type: 'hello';
  runnerId: string;
  repositories: Repository[];
  harnesses: Harness[];
  /** The sessions whose sandboxes the runner still has. */
  runningSessionIds: string[];
  /** The sessions that ended since the runner last spoke to the cell. */
  endedSessions: EndedSession[];
  /**
   * The sessions whose record the runner is still copying out (`RecordBatch`). A runner lists a
   * session in `copyingSessionIds` from, at the latest, the moment it leaves `runningSessionIds`,
   * until the cell acknowledges its seal or the runner drops its copy (refused, or given up).
   *
   * As it judges a `hello`, and only then, the cell seals a record it holds unsealed whose session
   * that `hello` lists in neither `runningSessionIds` nor `copyingSessionIds`: no runner will seal
   * it, so the cell seals it itself, `unfinished`. Never at another moment: a session started
   * after that `hello` is in neither list, and a cell that sealed a record at its session's end
   * would seal it mid-copy and refuse the runner's own seal. Absent from a runner that copies no
   * records.
   */
  copyingSessionIds?: string[];
};

/** A session's change, as the runner learned of it. */
export type SessionUpdate = {
  type: 'session.update';
  sessionId: string;
  status?: SessionStatus;
  hostUrl?: string;
  /**
   * What every request to `hostUrl` must carry to reach the host through its sandbox's provider
   * (`HostHeaders`), sent only with `hostUrl`: an address with none needs none.
   */
  hostHeaders?: HostHeaders;
  title?: string;
  error?: string;
  /** What the runner says of the session's agent run, for a session started as one. */
  agentRun?: AgentRunReport;
  /**
   * A port the runner exposed because the session's host asked for a link to it (42.49,
   * CON-217): the provider's address and headers for that port, said again after every `hello`.
   */
  link?: SandboxLinkReport;
};

/**
 * A sandbox link as the runner reports it (`sandboxLink.ts`): the port, where the provider exposed
 * it (`url`, an origin as `isHostUrl` reads one) and what every request there must carry
 * (`headers`, a locked sandbox's credential, as `hostHeaders`), and when the sandbox ends at the
 * latest (`endsBy`, whole seconds since the epoch: the session's start and the runner's lifetime
 * cap), so no link is ever said to outlive its sandbox. Who may open it is the cell's to say: the
 * report carries no one.
 */
export type SandboxLinkReport = {
  port: number;
  url: string;
  headers: HostHeaders;
  endsBy: number;
};

/** Reads a runner's report of a sandbox link, strictly; a refusal names the field. */
export function readSandboxLinkReport(value: unknown): ReadResult<SandboxLinkReport> {
  if (!isRecord(value)) return refused('`link` is not an object');
  const fields = fieldProblem(value, ['port', 'url', 'headers', 'endsBy'], '`link`');
  if (fields !== null) return refused(fields);
  const { port, url, headers, endsBy } = value;
  if (!isLinkPort(port)) return refused("`link`'s `port` is not a port from 1 to 65535");
  if (!isHostUrl(url)) return refused("`link`'s `url` is not the origin of a sandbox's port");
  const headersRead = readHostHeaders(headers, 'link.headers');
  if (!headersRead.ok) return headersRead;
  if (!isWholeNumber(endsBy) || endsBy <= 0) {
    return refused("`link`'s `endsBy` is not a time in whole seconds");
  }
  return read({ port, url, headers: headersRead.value, endsBy });
}

/**
 * A part of an ended session's record, as one batch carries it: what the record gained since the
 * batch before. The record's head comes in the first batch alone (`sequence` 0), and its events and
 * MCP app documents in every batch, in the order the host printed them. The record is these parts
 * put together in order, then the seal's end (`sealConversationRecordParts`).
 *
 * The events are JSON values the socket never opens, and so, until the record is put together,
 * are the documents: the record's reader reads each document then, leaving out one it cannot keep
 * and naming it (`droppedAppDocuments`), so no batch is ever refused for a document. A field a part
 * does not name is left out, as the record's reader leaves one out.
 *
 * `appDocumentChunks` are the documents' bytes (`ConversationRecordAppDocumentChunk`), which are
 * not the record's: the cell gathers them by hash as it puts the record together
 * (`gatherAppDocumentTexts`) and keeps each document beside the record once it has checked it
 * against its entry. A part from before 42.46 (CON-214) has none.
 */
export type ConversationRecordPart = {
  readonly head?: ConversationRecordHead;
  readonly events: readonly unknown[];
  readonly appDocuments: readonly unknown[];
  readonly appDocumentChunks?: readonly unknown[];
};

/**
 * One numbered batch of a session's record, from its runner to the cell. A record's messages are
 * numbered from 0, every batch and then the seal, one after the other: the cell keeps each in
 * order, acknowledges it (`RecordAck`), and drops a repeat of one it holds (the same content under
 * the same number), so a runner resends what was not acknowledged without a batch landing twice.
 *
 * A runner reads every batch it builds back as the cell will (`readRunnerMessage` of its JSON)
 * before it sends it, and ends the copy when that refuses it: the agent can print a head that
 * names another session's thread, and a batch the cell's reader refuses is dropped unanswered,
 * so every later message would be answered with a resend from 0, and resent, for as long as the
 * runner keeps the copy.
 */
export type RecordBatch = {
  readonly type: 'record.batch';
  readonly sessionId: string;
  readonly sequence: number;
  readonly part: ConversationRecordPart;
};

/**
 * A record's last numbered message: its end, which says the record is whole or why it is not. Its
 * `sequence` is the number of batches before it, so a seal that comes before the batches it
 * follows is refused. The runner writes the end when the session ends, never the host.
 */
export type RecordSeal = {
  readonly type: 'record.seal';
  readonly sessionId: string;
  readonly sequence: number;
  readonly end: ConversationRecordEnd;
};

export type RunnerMessage = RunnerHello | SessionUpdate | RecordBatch | RecordSeal;

export type SessionStart = {
  type: 'session.start';
  sessionId: string;
  workspaceId: string;
  /**
   * The repository the session works in, cloned into `SESSION_REPOSITORY_DIR`. Absent for a
   * session with none (an agent run of a factory that names no repository): that folder is left
   * empty, and the sandbox gets no git credentials.
   */
  repository?: Repository;
  harness: Harness;
  /** The key the session's host checks passes with. A public key: never a secret. */
  passPublicKeyPem: string;
  /** Starts the session as an agent run: its first message and its agents come with it. */
  agentRun?: AgentRun;
};

export type SessionStop = { type: 'session.stop'; sessionId: string };

/**
 * The cell holds every numbered message of the session's record up to and including `sequence`,
 * kept where it keeps records: cumulative, and sent only once the message is kept (the message and
 * the copy's state in one transaction), never once it is read, so a runner that counts a message
 * kept on its ack never loses one the cell dropped. A repeat, and any message below a sealed
 * record's last, is answered with the ack of the last message the cell holds.
 */
export type RecordAck = {
  readonly type: 'record.ack';
  readonly sessionId: string;
  readonly sequence: number;
};

/**
 * The cell holds every message of the session's record below `sequence` and none from it on: a
 * message came past the next one it takes (one before it was lost, a store that failed, say), so
 * the runner sends every message from `sequence` again, in order. It is how a gap is answered:
 * nothing was refused, and the copy goes on. Several can come for one gap, one for each message
 * the cell read past it; a runner resends once per gap.
 */
export type RecordResend = {
  readonly type: 'record.resend';
  readonly sessionId: string;
  readonly sequence: number;
};

/**
 * The cell refuses the session's record from `sequence` on: it keeps nothing more of it, and seals
 * what it holds at once. The runner drops what it holds of it and sends no more. `reason` is the
 * judge's or the reader's, which names a field and never its contents, at most
 * `RECORD_REFUSAL_REASON_MAX` characters.
 */
export type RecordRefusal = {
  readonly type: 'record.refused';
  readonly sessionId: string;
  readonly sequence: number;
  readonly reason: string;
};

export type CellMessage = SessionStart | SessionStop | RecordAck | RecordResend | RecordRefusal;

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

/** Reads each item of an array field, naming the field (never the item) on a refusal. */
function readList<T>(
  value: unknown,
  field: string,
  isItem: (item: unknown) => item is T,
): ReadResult<T[]> {
  if (!Array.isArray(value)) return refused(`\`${field}\` is not a list`);
  if (!value.every(isItem)) return refused(`\`${field}\` holds an item that is not valid`);
  return read([...value]);
}

const ENDED_FIELDS = ['sessionId', 'status', 'error'] as const;

function isEndedSession(value: unknown): value is EndedSession {
  if (!isRecord(value)) return false;
  const { sessionId, status, error } = value;
  const known = Object.keys(value).every((key) =>
    (ENDED_FIELDS as readonly string[]).includes(key),
  );
  return (
    known &&
    isId(sessionId) &&
    isOneOf(ENDED_STATUSES, status) &&
    (error === undefined || isId(error))
  );
}

const HELLO = [
  'type',
  'runnerId',
  'repositories',
  'harnesses',
  'runningSessionIds',
  'endedSessions',
] as const;

function readHello(message: Record<string, unknown>): ReadResult<RunnerHello> {
  const copying = Object.hasOwn(message, 'copyingSessionIds');
  const fields = fieldProblem(
    message,
    [...HELLO, ...(copying ? ['copyingSessionIds'] : [])],
    'the hello',
  );
  if (fields !== null) return refused(fields);
  const { runnerId } = message;
  if (!isId(runnerId)) return refused("`runnerId` is not a runner's id");
  const repositories = readList(message.repositories, 'repositories', isRepository);
  if (!repositories.ok) return repositories;
  const harnesses = readList(message.harnesses, 'harnesses', isHarness);
  if (!harnesses.ok) return harnesses;
  const running = readList(message.runningSessionIds, 'runningSessionIds', isId);
  if (!running.ok) return running;
  const ended = readList(message.endedSessions, 'endedSessions', isEndedSession);
  if (!ended.ok) return ended;
  const hello: RunnerHello = {
    type: 'hello',
    runnerId,
    repositories: repositories.value,
    harnesses: harnesses.value,
    runningSessionIds: running.value,
    endedSessions: ended.value,
  };
  if (!copying) return read(hello);
  const copyingIds = readList(message.copyingSessionIds, 'copyingSessionIds', isId);
  if (!copyingIds.ok) return copyingIds;
  return read({ ...hello, copyingSessionIds: copyingIds.value });
}

const UPDATE_FIELDS = [
  'type',
  'sessionId',
  'status',
  'hostUrl',
  'hostHeaders',
  'title',
  'error',
  'agentRun',
  'link',
] as const;

function readUpdate(message: Record<string, unknown>): ReadResult<SessionUpdate> {
  const extra = Object.keys(message).find(
    (key) => !(UPDATE_FIELDS as readonly string[]).includes(key),
  );
  if (extra !== undefined) {
    return refused(`the update has \`${extra}\`, which the protocol does not name`);
  }
  const { sessionId, status, hostUrl, hostHeaders, title, error, agentRun, link } = message;
  if (!isId(sessionId)) return refused("`sessionId` is not a session's id");
  const update: SessionUpdate = { type: 'session.update', sessionId };
  if (status !== undefined) {
    if (!isOneOf(SESSION_STATUSES, status)) return refused('`status` is not a session status');
    update.status = status;
  }
  if (hostUrl !== undefined) {
    if (!isHostUrl(hostUrl)) return refused('`hostUrl` is not the origin of a session host');
    update.hostUrl = hostUrl;
  }
  if (hostHeaders !== undefined) {
    // The headers belong to the address: an update that changes no address names none.
    if (hostUrl === undefined) return refused('`hostHeaders` comes only with `hostUrl`');
    const headers = readHostHeaders(hostHeaders);
    if (!headers.ok) return headers;
    update.hostHeaders = headers.value;
  }
  if (title !== undefined) {
    if (!isId(title)) return refused('`title` is not text');
    update.title = title;
  }
  if (error !== undefined) {
    if (!isId(error)) return refused('`error` is not text');
    update.error = error;
  }
  if (agentRun !== undefined) {
    const report = readAgentRunReport(agentRun);
    if (!report.ok) return refused(`\`agentRun\` is not an agent run's report: ${report.reason}`);
    update.agentRun = report.value;
  }
  if (link !== undefined) {
    const report = readSandboxLinkReport(link);
    if (!report.ok) return report;
    update.link = report.value;
  }
  return read(update);
}

/**
 * The most a record's batch may take, in bytes: the whole message as `JSON.stringify` writes it,
 * in UTF-8 (`conversationRecordBatchBytes`). It is the socket's frame limit, so a batch always
 * fits in one frame.
 */
export const CONVERSATION_RECORD_BATCH_MAX_BYTES = RUNNER_SOCKET_FRAME_LIMIT_BYTES;

/** The longest reason a refusal of a record carries, in characters. */
export const RECORD_REFUSAL_REASON_MAX = 1000;

/**
 * What a batch takes on the socket, in bytes, as `CONVERSATION_RECORD_BATCH_MAX_BYTES` and the
 * record's size cap count it: the message as `JSON.stringify` writes it, in UTF-8. A value JSON
 * cannot write (one an engine cannot walk) counts as larger than any cap. Never throws.
 */
export function conversationRecordBatchBytes(batch: RecordBatch): number {
  let text: string;
  try {
    text = JSON.stringify(batch);
  } catch {
    return Number.POSITIVE_INFINITY;
  }
  return utf8Length(text);
}

/** A record's session, which is also its thread: an id a record can name. */
const isRecordSessionId = (value: unknown): value is string =>
  isId(value) && value.length <= CONVERSATION_RECORD_ID_MAX && value.trim() === value;

/** A record's message number: a whole number from `from`. */
const isSequenceFrom = (value: unknown, from: number): value is number =>
  isWholeNumber(value) && value >= from;

/**
 * Reads a batch's part. The head comes in the first batch alone, and names the session's own
 * thread (a session host's thread is its session's id), so a batch can only ever start the
 * record of the session it is for. The head is read as the record's reader reads one, leaving
 * out a field it does not name, never refusing it; so is the part's own. A later part must hold
 * something.
 */
function readPart(
  value: unknown,
  sequence: number,
  sessionId: string,
): ReadResult<ConversationRecordPart> {
  if (!isRecord(value)) return refused('`part` is not an object');
  if (!Object.hasOwn(value, 'events')) return refused('`part` has no `events`');
  const { events } = value;
  if (!Array.isArray(events)) return refused('`part.events` is not a list');
  if (!Object.hasOwn(value, 'appDocuments')) return refused('`part` has no `appDocuments`');
  const { appDocuments } = value;
  if (!Array.isArray(appDocuments)) return refused('`part.appDocuments` is not a list');
  // Kept only when the part has them, so a part read again is the JSON it was.
  const withChunks = Object.hasOwn(value, 'appDocumentChunks');
  const { appDocumentChunks } = value;
  if (withChunks && !Array.isArray(appDocumentChunks)) {
    return refused('`part.appDocumentChunks` is not a list');
  }
  const chunks = withChunks ? { appDocumentChunks: [...(appDocumentChunks as unknown[])] } : {};
  const withHead = Object.hasOwn(value, 'head');
  if (sequence > 0) {
    if (withHead) return refused('`part.head` comes in the first batch alone (`sequence` 0)');
    if (
      events.length === 0 &&
      appDocuments.length === 0 &&
      (chunks.appDocumentChunks?.length ?? 0) === 0
    ) {
      return refused('`part` holds no event, no document and no chunk of one');
    }
    return read({
      events: [...(events as unknown[])],
      appDocuments: [...(appDocuments as unknown[])],
      ...chunks,
    });
  }
  if (!withHead) return refused("`part` has no `head`: the first batch carries the record's head");
  const head = readConversationRecordHead(value.head);
  if (!head.ok) return refused(`\`part.head\` is not a record's head: ${head.reason}`);
  if (head.value.threadId !== sessionId) {
    return refused("`part.head.threadId` is not the session's: its thread is named by its id");
  }
  return read({
    head: head.value,
    events: [...(events as unknown[])],
    appDocuments: [...(appDocuments as unknown[])],
    ...chunks,
  });
}

function readBatch(message: Record<string, unknown>): ReadResult<RecordBatch> {
  const fields = fieldProblem(message, ['type', 'sessionId', 'sequence', 'part'], 'the batch');
  if (fields !== null) return refused(fields);
  const { sessionId, sequence } = message;
  if (!isRecordSessionId(sessionId)) return refused("`sessionId` is not a session's id");
  if (!isSequenceFrom(sequence, 0)) return refused('`sequence` is not a whole number from 0');
  const part = readPart(message.part, sequence, sessionId);
  if (!part.ok) return part;
  const batch: RecordBatch = { type: 'record.batch', sessionId, sequence, part: part.value };
  if (conversationRecordBatchBytes(batch) > CONVERSATION_RECORD_BATCH_MAX_BYTES) {
    return refused(
      `the batch is larger than a batch may be (${CONVERSATION_RECORD_BATCH_MAX_BYTES} bytes)`,
    );
  }
  return read(batch);
}

function readSeal(message: Record<string, unknown>): ReadResult<RecordSeal> {
  const fields = fieldProblem(message, ['type', 'sessionId', 'sequence', 'end'], 'the seal');
  if (fields !== null) return refused(fields);
  const { sessionId, sequence } = message;
  if (!isRecordSessionId(sessionId)) return refused("`sessionId` is not a session's id");
  // The head comes in batch 0, so a seal follows one batch at least.
  if (!isSequenceFrom(sequence, 1)) {
    return refused(
      "`sequence` is not a whole number from 1: a seal follows the record's first batch",
    );
  }
  const end = readConversationRecordEnd(message.end);
  if (!end.ok) return refused(`\`end\` is not a record's end: ${end.reason}`);
  return read({ type: 'record.seal', sessionId, sequence, end: end.value });
}

/**
 * Reads what a runner sent the cell. It refuses a `type` it does not know and any field the
 * protocol does not name, and a reason names the field, never what it held. A record's parts are
 * the exception: they are read as the record's reader reads them (`ConversationRecordPart`).
 */
export function readRunnerMessage(json: unknown): ReadResult<RunnerMessage> {
  if (!isRecord(json)) return refused('the message is not an object');
  if (json.type === 'hello') return readHello(json);
  if (json.type === 'session.update') return readUpdate(json);
  if (json.type === 'record.batch') return readBatch(json);
  if (json.type === 'record.seal') return readSeal(json);
  return refused('`type` is not a runner message');
}

const START = ['type', 'sessionId', 'workspaceId', 'harness', 'passPublicKeyPem'] as const;

function readStart(message: Record<string, unknown>): ReadResult<SessionStart> {
  const asAgentRun = Object.hasOwn(message, 'agentRun');
  // A start with no repository leaves `repository` out; one that names it names a repository.
  const withRepository = Object.hasOwn(message, 'repository');
  const fields = fieldProblem(
    message,
    [...START, ...(withRepository ? ['repository'] : []), ...(asAgentRun ? ['agentRun'] : [])],
    'the start',
  );
  if (fields !== null) return refused(fields);
  const { sessionId, workspaceId, repository, harness, passPublicKeyPem } = message;
  if (!isId(sessionId)) return refused("`sessionId` is not a session's id");
  if (!isId(workspaceId)) return refused("`workspaceId` is not a workspace's id");
  if (withRepository && !isRepository(repository)) {
    return refused('`repository` is not `owner/name`');
  }
  if (!isHarness(harness)) return refused('`harness` is not a harness');
  if (!isId(passPublicKeyPem)) return refused('`passPublicKeyPem` is not a key');
  const start: SessionStart = {
    type: 'session.start',
    sessionId,
    workspaceId,
    ...(isRepository(repository) ? { repository } : {}),
    harness,
    passPublicKeyPem,
  };
  if (asAgentRun) {
    const run = readAgentRun(message.agentRun);
    if (!run.ok) return refused(`\`agentRun\` is not an agent run: ${run.reason}`);
    // A commit to check out is a commit of the repository: with none, there is nothing to fetch.
    if (run.value.checkout !== undefined && start.repository === undefined) {
      return refused('`agentRun` names a `checkout`, but the start names no `repository`');
    }
    start.agentRun = run.value;
  }
  return read(start);
}

function readStop(message: Record<string, unknown>): ReadResult<SessionStop> {
  const fields = fieldProblem(message, ['type', 'sessionId'], 'the stop');
  if (fields !== null) return refused(fields);
  const { sessionId } = message;
  if (!isId(sessionId)) return refused("`sessionId` is not a session's id");
  return read({ type: 'session.stop', sessionId });
}

/** An ack or a resend: a session and a message's number, both answers of the same shape. */
function readNumbered(
  message: Record<string, unknown>,
  what: string,
): ReadResult<{ sessionId: string; sequence: number }> {
  const fields = fieldProblem(message, ['type', 'sessionId', 'sequence'], what);
  if (fields !== null) return refused(fields);
  const { sessionId, sequence } = message;
  if (!isRecordSessionId(sessionId)) return refused("`sessionId` is not a session's id");
  if (!isSequenceFrom(sequence, 0)) return refused('`sequence` is not a whole number from 0');
  return read({ sessionId, sequence });
}

function readAck(message: Record<string, unknown>): ReadResult<RecordAck> {
  const numbered = readNumbered(message, 'the ack');
  if (!numbered.ok) return numbered;
  return read({ type: 'record.ack', ...numbered.value });
}

function readResend(message: Record<string, unknown>): ReadResult<RecordResend> {
  const numbered = readNumbered(message, 'the resend');
  if (!numbered.ok) return numbered;
  return read({ type: 'record.resend', ...numbered.value });
}

function readRefusal(message: Record<string, unknown>): ReadResult<RecordRefusal> {
  const fields = fieldProblem(message, ['type', 'sessionId', 'sequence', 'reason'], 'the refusal');
  if (fields !== null) return refused(fields);
  const { sessionId, sequence, reason } = message;
  if (!isRecordSessionId(sessionId)) return refused("`sessionId` is not a session's id");
  if (!isSequenceFrom(sequence, 0)) return refused('`sequence` is not a whole number from 0');
  if (
    typeof reason !== 'string' ||
    reason.trim() === '' ||
    reason.length > RECORD_REFUSAL_REASON_MAX
  ) {
    return refused(`\`reason\` is not text of 1 to ${RECORD_REFUSAL_REASON_MAX} characters`);
  }
  return read({ type: 'record.refused', sessionId, sequence, reason });
}

/** Reads what the cell sent a runner, as strictly as `readRunnerMessage`. */
export function readCellMessage(json: unknown): ReadResult<CellMessage> {
  if (!isRecord(json)) return refused('the message is not an object');
  if (json.type === 'session.start') return readStart(json);
  if (json.type === 'session.stop') return readStop(json);
  if (json.type === 'record.ack') return readAck(json);
  if (json.type === 'record.resend') return readResend(json);
  if (json.type === 'record.refused') return readRefusal(json);
  return refused('`type` is not a cell message');
}
