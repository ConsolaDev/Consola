import { readAgentRunReport } from './agentRun.js';
import type { AgentRunReport } from './agentRun.js';
import {
  readConversationRecordAppDocument,
  readConversationRecordAppDocumentChunk,
  readConversationRecordHead,
} from './conversationRecord.js';
import type {
  ConversationRecordAppDocument,
  ConversationRecordAppDocumentChunk,
  ConversationRecordHead,
} from './conversationRecord.js';
import { fieldProblem, isRecord, isWholeNumber, read, refused } from './read.js';
import type { ReadResult } from './read.js';
import { isLinkPort } from './sandboxLink.js';

/**
 * What a session is doing, as its host says it in a `status` line: `waiting` while a runtime
 * request (an approval or a question) waits on the person, `working` while a run is active, and
 * `idle` otherwise. It is not `SessionStatus`, which the runner tells the cell.
 */
export const HOST_SESSION_STATUSES = ['working', 'waiting', 'idle'] as const;
export type HostSessionStatus = (typeof HOST_SESSION_STATUSES)[number];

/**
 * What a host says of its copy of the record in its `record-done` line: `whole` (every event the
 * session stored, printed), `fell-behind` (it could not print the events as fast as the session
 * stored them, and stopped rather than hold up a turn) or `too-large` (the next event would not fit
 * in a line, or the record would pass its size cap, so it stopped there). It is not the record's
 * `cutOff`, which the runner writes from it (`cutOffForHostCopy`).
 */
export const HOST_RECORD_COPY_OUTCOMES = ['whole', 'fell-behind', 'too-large'] as const;
export type HostRecordCopyOutcome = (typeof HOST_RECORD_COPY_OUTCOMES)[number];

/**
 * A host's last word on its copy of the record (its `record-done` line, beside `type`): what it
 * says of it (`copy`) and how many `record-event` and `record-app-document` lines the record
 * holds, so a runner that took fewer (a line too long to read, one the reader refused) or more
 * (lines the agent printed) never seals the record whole (`cutOffForHostCopy`). They are the
 * record's totals: after a print from a point (`RecordCopyPoint`, a runner that took the session
 * over), the point's counts plus the lines that runner received.
 */
export type HostRecordDone = {
  readonly copy: HostRecordCopyOutcome;
  readonly events: number;
  readonly appDocuments: number;
};

/**
 * One line of a session host's stdout, one JSON object on one line. The host prints these and
 * nothing else there (its logs go to stderr): it is how a runner, or a person running the host,
 * learns what the host is doing.
 *
 * - `ready`: the host serves the session at `port` (the one it got, for `--port 0`). It is idle,
 *   and the thread has its first title.
 * - `dev-pass`: with `--dev` only, right after `ready`: a pass for the session.
 * - `title`, `status`: the thread's title or the session's status changed.
 * - `exit`: the host is stopping by itself (`idle`). The process exits 0 once it has stopped.
 * - `agent-run`: for a session started as an agent run, the run's report as it changes
 *   (`AgentRunReport`, its fields beside `type`).
 * - `sandbox-link`: the agent asked, through Consola's `consola_sandbox_link` tool, for a link to
 *   a server on `port` in the sandbox (`sandboxLink.ts`). The runner exposes the port and reports
 *   the link; who may open it is the cloud app's to say, never the line's.
 * - The session's record, which the runner copies out to the cell (`RecordBatch`), in this order:
 *   `record-head` once (`conversationRecordHead`), then `record-event` for each event the session's
 *   own thread stores, what is stored when it starts and each new one after, in order, with none
 *   left out, and `record-app-document` for each MCP app document the session saves, followed
 *   by `record-app-document-chunk` for each piece of its bytes, unless an entry before it named
 *   the same bytes or they would not fit (the cell then leaves the document out, and names it);
 *   then
 *   `record-done` once (`HostRecordDone`), saying whether the copy is whole and how many event
 *   and document lines the record holds, when the session stops or when the copy stops early, with
 *   nothing of the record after it. So a record's events are always the first of its thread's:
 *   once the host leaves one out, it prints no more. A record line is at most
 *   `CONVERSATION_RECORD_LINE_MAX_BYTES` of UTF-8. The host never writes the record's end: the
 *   runner seals it.
 *
 * Anything that runs in the sandbox can print the same lines, the agent included, so a line is
 * what the sandbox said, never proof that the host said it.
 */
export type HostLine =
  | { type: 'ready'; port: number }
  | { type: 'dev-pass'; pass: string; expiresInSeconds: number }
  | { type: 'title'; title: string }
  | { type: 'status'; status: HostSessionStatus }
  | { type: 'exit'; reason: 'idle' }
  | ({ type: 'agent-run' } & AgentRunReport)
  /** The agent asked for a link to `port` (42.49, CON-217). */
  | { type: 'sandbox-link'; port: number }
  | { type: 'record-head'; head: ConversationRecordHead }
  /** One stored event, a JSON value the line never opens. */
  | { type: 'record-event'; event: unknown }
  | { type: 'record-app-document'; document: ConversationRecordAppDocument }
  /** A piece of a document's bytes, which go beside the record, never in it. */
  | { type: 'record-app-document-chunk'; chunk: ConversationRecordAppDocumentChunk }
  | ({ type: 'record-done' } & HostRecordDone);

/** Every `type` a `HostLine` has. A reader refuses any other. */
export const HOST_LINE_TYPES: ReadonlyArray<HostLine['type']> = [
  'ready',
  'dev-pass',
  'title',
  'status',
  'exit',
  'agent-run',
  'sandbox-link',
  'record-head',
  'record-event',
  'record-app-document',
  'record-app-document-chunk',
  'record-done',
];

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

const isPort = isLinkPort;

type Line = Record<string, unknown>;

function readReady(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'port'], 'the `ready` line');
  if (fields !== null) return refused(fields);
  const { port } = line;
  if (!isPort(port)) return refused('`port` is not a port from 1 to 65535');
  return read({ type: 'ready', port });
}

function readSandboxLink(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'port'], 'the `sandbox-link` line');
  if (fields !== null) return refused(fields);
  const { port } = line;
  if (!isLinkPort(port)) return refused('`port` is not a port from 1 to 65535');
  return read({ type: 'sandbox-link', port });
}

function readDevPass(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'pass', 'expiresInSeconds'], 'the `dev-pass` line');
  if (fields !== null) return refused(fields);
  const { pass, expiresInSeconds } = line;
  if (typeof pass !== 'string') return refused('`pass` is not text');
  if (typeof expiresInSeconds !== 'number') return refused('`expiresInSeconds` is not a number');
  return read({ type: 'dev-pass', pass, expiresInSeconds });
}

function readTitle(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'title'], 'the `title` line');
  if (fields !== null) return refused(fields);
  const { title } = line;
  if (typeof title !== 'string') return refused('`title` is not text');
  return read({ type: 'title', title });
}

function readStatus(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'status'], 'the `status` line');
  if (fields !== null) return refused(fields);
  const { status } = line;
  if (!isOneOf(HOST_SESSION_STATUSES, status)) {
    return refused("`status` is not a host's session status");
  }
  return read({ type: 'status', status });
}

function readExit(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'reason'], 'the `exit` line');
  if (fields !== null) return refused(fields);
  if (line.reason !== 'idle') return refused("`reason` is not the host's exit reason");
  return read({ type: 'exit', reason: 'idle' });
}

function readAgentRunLine(line: Line): ReadResult<HostLine> {
  const { type: _type, ...fields } = line;
  const report = readAgentRunReport(fields);
  if (!report.ok) {
    return refused(`the \`agent-run\` line is not an agent run's report: ${report.reason}`);
  }
  return read({ type: 'agent-run', ...report.value });
}

// A record line's own fields are the protocol's, read strictly; what it carries of the record is
// read as the record's reader reads it, leaving out a field it does not name, so a newer host's
// head or document is never refused at the first hop.

function readRecordHead(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'head'], 'the `record-head` line');
  if (fields !== null) return refused(fields);
  const head = readConversationRecordHead(line.head);
  if (!head.ok) return refused(`\`head\` is not a record's head: ${head.reason}`);
  return read({ type: 'record-head', head: head.value });
}

function readRecordEvent(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'event'], 'the `record-event` line');
  if (fields !== null) return refused(fields);
  return read({ type: 'record-event', event: line.event });
}

function readRecordAppDocument(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'document'], 'the `record-app-document` line');
  if (fields !== null) return refused(fields);
  const document = readConversationRecordAppDocument(line.document);
  if (!document.ok) {
    return refused(`\`document\` is not an MCP app document's entry: ${document.reason}`);
  }
  return read({ type: 'record-app-document', document: document.value });
}

function readRecordAppDocumentChunk(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'chunk'], 'the `record-app-document-chunk` line');
  if (fields !== null) return refused(fields);
  const chunk = readConversationRecordAppDocumentChunk(line.chunk);
  if (!chunk.ok) return refused(`\`chunk\` is not a chunk of a document's bytes: ${chunk.reason}`);
  return read({ type: 'record-app-document-chunk', chunk: chunk.value });
}

const isCount = (value: unknown): value is number => isWholeNumber(value) && value >= 0;

function readRecordDone(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(
    line,
    ['type', 'copy', 'events', 'appDocuments'],
    'the `record-done` line',
  );
  if (fields !== null) return refused(fields);
  const { copy, events, appDocuments } = line;
  if (!isOneOf(HOST_RECORD_COPY_OUTCOMES, copy)) {
    return refused("`copy` is not what a host says of its record's copy");
  }
  if (!isCount(events)) return refused('`events` is not a count of lines');
  if (!isCount(appDocuments)) return refused('`appDocuments` is not a count of lines');
  return read({ type: 'record-done', copy, events, appDocuments });
}

/**
 * Reads one line a session's host printed, parsed from JSON, as strictly as the host writes it: a
 * `type` it does not know, a field it does not name and a value out of its range are refused, and
 * a reason names the field, never what it held. What a record line carries of the record (a head,
 * a document) is the exception: it is read as the record's reader reads it, and a `record-event`'s
 * event is never opened. A runner reads a sandbox's stdout with it, where anything else may be
 * printed too.
 */
export function readHostLine(json: unknown): ReadResult<HostLine> {
  if (!isRecord(json)) return refused('the line is not an object');
  switch (json.type) {
    case 'ready':
      return readReady(json);
    case 'dev-pass':
      return readDevPass(json);
    case 'title':
      return readTitle(json);
    case 'status':
      return readStatus(json);
    case 'exit':
      return readExit(json);
    case 'agent-run':
      return readAgentRunLine(json);
    case 'sandbox-link':
      return readSandboxLink(json);
    case 'record-head':
      return readRecordHead(json);
    case 'record-event':
      return readRecordEvent(json);
    case 'record-app-document':
      return readRecordAppDocument(json);
    case 'record-app-document-chunk':
      return readRecordAppDocumentChunk(json);
    case 'record-done':
      return readRecordDone(json);
    default:
      return refused('`type` is not a host line');
  }
}
