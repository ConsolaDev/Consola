import { readAgentRunReport } from './agentRun.js';
import type { AgentRunReport } from './agentRun.js';
import { fieldProblem, isRecord, read, refused } from './read.js';
import type { ReadResult } from './read.js';

/**
 * What a session is doing, as its host says it in a `status` line: `waiting` while a runtime
 * request (an approval or a question) waits on the person, `working` while a run is active, and
 * `idle` otherwise. It is not `SessionStatus`, which the runner tells the cell.
 */
export const HOST_SESSION_STATUSES = ['working', 'waiting', 'idle'] as const;
export type HostSessionStatus = (typeof HOST_SESSION_STATUSES)[number];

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
  | ({ type: 'agent-run' } & AgentRunReport);

/** Every `type` a `HostLine` has. A reader refuses any other. */
export const HOST_LINE_TYPES: ReadonlyArray<HostLine['type']> = [
  'ready',
  'dev-pass',
  'title',
  'status',
  'exit',
  'agent-run',
];

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535;

type Line = Record<string, unknown>;

function readReady(line: Line): ReadResult<HostLine> {
  const fields = fieldProblem(line, ['type', 'port'], 'the `ready` line');
  if (fields !== null) return refused(fields);
  const { port } = line;
  if (!isPort(port)) return refused('`port` is not a port from 1 to 65535');
  return read({ type: 'ready', port });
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

/**
 * Reads one line a session's host printed, parsed from JSON, as strictly as the host writes it: a
 * `type` it does not know, a field it does not name and a value out of its range are refused, and
 * a reason names the field, never what it held. A runner reads a sandbox's stdout with it, where
 * anything else may be printed too.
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
    default:
      return refused('`type` is not a host line');
  }
}
