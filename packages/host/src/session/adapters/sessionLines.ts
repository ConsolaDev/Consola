/**
 * What has been said of the session on the host's output, for a reader that takes it over
 * (`followServer.ts`): the port `ready` named, the last `status` and `title`, the last `agent-run`
 * report and every port a `sandbox-link` asked for. A new reader is told these first
 * (`linesForNewReader`), so it knows where the session stands without the lines before it.
 *
 * Every such line is said through one speaker (`makeSessionSpeaker`), which keeps what was said
 * and writes the line as one step, under a lock that a takeover holds while it moves the output
 * and tells the new reader where the session stands: no line said meanwhile reaches the new reader
 * before what it is told first, none is lost, and none is said to it twice.
 */
import type { AgentRunReport, HostLine, HostSessionStatus } from '@consola/runner-protocol';
import * as Effect from 'effect/Effect';
import * as Semaphore from 'effect/Semaphore';
import type { HostOutput } from './hostOutput.ts';
import { encodeHostLine } from './stdoutEvents.ts';
import type { SaidOfSession } from './stdoutEvents.ts';

/** What a new reader is told first, in this order (`linesForNewReader`). */
export type SessionLines = {
  /** The port `ready` named, or null before it. */
  readonly port: number | null;
  /** The last `status` said (`ready` says idle). */
  readonly status: HostSessionStatus;
  /** The last `title` said (`ready` says the thread's first). */
  readonly title: string;
  /** The last `agent-run` report, for an agent run. */
  readonly agentRun: AgentRunReport | null;
  /** Each port a `sandbox-link` asked for, in the order asked, each once. */
  readonly linksAsked: readonly number[];
};

/** Nothing said yet. */
export const NOTHING_SAID: SessionLines = {
  port: null,
  status: 'idle',
  title: '',
  agentRun: null,
  linksAsked: [],
};

/** `lines` once `line` is said: only `ready`, `status`, `title`, `agent-run` and `sandbox-link` count. */
export function sessionLinesAfter(lines: SessionLines, line: HostLine): SessionLines {
  switch (line.type) {
    case 'ready':
      return { ...lines, port: line.port };
    case 'status':
      return { ...lines, status: line.status };
    case 'title':
      return { ...lines, title: line.title };
    case 'agent-run': {
      const { type: _type, ...report } = line;
      return { ...lines, agentRun: report };
    }
    case 'sandbox-link':
      return lines.linksAsked.includes(line.port)
        ? lines
        : { ...lines, linksAsked: [...lines.linksAsked, line.port] };
    default:
      return lines;
  }
}

/**
 * What a new reader is told first, in order: `ready` with the port (once known), `status`, `title`,
 * the last `agent-run` report if any, and a `sandbox-link` for each port asked, so a runner that
 * takes the session over exposes them again.
 */
export function linesForNewReader(lines: SessionLines): HostLine[] {
  const told: HostLine[] = [];
  if (lines.port !== null) told.push({ type: 'ready', port: lines.port });
  told.push({ type: 'status', status: lines.status }, { type: 'title', title: lines.title });
  if (lines.agentRun !== null) told.push({ type: 'agent-run', ...lines.agentRun });
  for (const port of lines.linksAsked) told.push({ type: 'sandbox-link', port });
  return told;
}

/** Says the session's lines on the host's output and keeps what was said, for a new reader. */
export type SessionSpeaker = {
  /** What has been said so far. */
  readonly lines: () => SessionLines;
  /**
   * Keeps `line` as said (`sessionLinesAfter`) and writes it, as one step: no takeover comes
   * between the two. Resumes as `HostOutput.write` does.
   */
  readonly say: (line: HostLine) => Effect.Effect<void>;
  /** Says `ready` with `port`, which says the session is `said`: idle, with its first title. */
  readonly sayReady: (port: number, said: SaidOfSession) => Effect.Effect<void>;
  /**
   * Runs `effect` with no line said meanwhile: a takeover's switch and what the new reader is told
   * first. Let the reader go first (`HostOutput.letGo`), or a line in hand to a reader that takes
   * nothing holds this up.
   */
  readonly holdingLines: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
};

/** A speaker over `output`, with nothing said yet. */
export const makeSessionSpeaker = (
  output: Pick<HostOutput, 'write'>,
): Effect.Effect<SessionSpeaker> =>
  Effect.gen(function* () {
    const lock = yield* Semaphore.make(1);
    let said = NOTHING_SAID;
    const sayAs = (line: HostLine, after: (before: SessionLines) => SessionLines) =>
      lock.withPermit(
        Effect.suspend(() => {
          said = after(said);
          return output.write(encodeHostLine(line));
        }),
      );
    const speaker: SessionSpeaker = {
      lines: () => said,
      say: (line) => sayAs(line, (before) => sessionLinesAfter(before, line)),
      sayReady: (port, ready) =>
        sayAs({ type: 'ready', port }, (before) => ({
          ...before,
          port,
          status: ready.status,
          title: ready.title,
        })),
      holdingLines: (effect) => lock.withPermit(effect),
    };
    return speaker;
  });
