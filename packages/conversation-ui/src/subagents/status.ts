/**
 * How a subagent stands: the few states the view draws, the word for each, and how long it ran.
 * Pure. The words are the ones a group's line counts with ("2 working · 1 done").
 */
import type { OrchestrationV2Subagent } from '@consola/conversation';
import { isOrchestrationV2WorkActive } from '@consola/conversation';
import { formatDuration } from '@consola/conversation-client/shared/duration';

export type SubagentStatus = OrchestrationV2Subagent['status'];

/** How a subagent is drawn: its ring, and its word. */
export type SubagentState =
  | 'queued'
  | 'working'
  | 'waiting'
  | 'idle'
  | 'done'
  | 'failed'
  | 'stopped'
  /** A record that was cut off while it worked: nobody knows how it ended. */
  | 'unfinished';

const STATES: Readonly<Record<SubagentStatus, SubagentState>> = {
  pending: 'queued',
  running: 'working',
  waiting: 'waiting',
  idle: 'idle',
  completed: 'done',
  failed: 'failed',
  cancelled: 'stopped',
  interrupted: 'stopped',
};

const WORDS: Readonly<Record<SubagentState, string>> = {
  queued: 'Queued',
  working: 'Working',
  waiting: 'Waiting',
  idle: 'Idle',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
  unfinished: 'Not finished',
};

/** Whether a subagent still has work under way. */
export const isSubagentActive = (status: SubagentStatus): boolean =>
  isOrchestrationV2WorkActive(status);

/** How `status` is drawn. With `live` false no host runs it, so nothing in it is under way. */
export function subagentState(status: SubagentStatus, live = true): SubagentState {
  return !live && isSubagentActive(status) ? 'unfinished' : STATES[status];
}

/** The word for `status` ("Working"). */
export const subagentStatusWord = (status: SubagentStatus, live = true): string =>
  WORDS[subagentState(status, live)];

/** A moment, as the wire's times are. */
export interface SubagentMoment {
  readonly epochMilliseconds: number;
}

/** A subagent's status and times: a thread's record of it (`projection.subagents`) is one. */
export interface SubagentTiming {
  readonly status: SubagentStatus;
  readonly startedAt: SubagentMoment | null;
  readonly completedAt: SubagentMoment | null;
}

/** How long a subagent has run, in milliseconds, as of `now`; null when its times do not say. */
export function subagentElapsedMs(
  { status, startedAt, completedAt }: SubagentTiming,
  now: number,
  live = true,
): number | null {
  if (startedAt === null) return null;
  const end = live && isSubagentActive(status) ? now : completedAt?.epochMilliseconds;
  return end === undefined ? null : Math.max(0, end - startedAt.epochMilliseconds);
}

const twoDigits = (value: number): string => String(value).padStart(2, '0');

/** A time as a column of them reads: `16s`, `1m 05s`, `1h 05m`. */
export function elapsedWords(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes === 0) return `${seconds}s`;
  const hours = Math.floor(minutes / 60);
  return hours === 0
    ? `${minutes}m ${twoDigits(seconds % 60)}s`
    : `${hours}h ${twoDigits(minutes % 60)}m`;
}

/** A time in a sentence, as "Working for 1m 5s" says it. */
export function workedWords(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return seconds < 60 ? `${seconds}s` : formatDuration(seconds * 1000);
}

/** One count of a group's line. */
export interface SubagentCount {
  readonly words: string;
  readonly failed: boolean;
}

const COUNTED: ReadonlyArray<readonly [string, ReadonlySet<SubagentState>]> = [
  ['working', new Set<SubagentState>(['queued', 'working', 'waiting'])],
  ['done', new Set<SubagentState>(['done'])],
  ['failed', new Set<SubagentState>(['failed'])],
  ['stopped', new Set<SubagentState>(['stopped'])],
  ['idle', new Set<SubagentState>(['idle'])],
  ['not finished', new Set<SubagentState>(['unfinished'])],
];

/** How a group's subagents stand, in order: "2 working", "1 done". */
export function subagentCounts(states: readonly SubagentState[]): readonly SubagentCount[] {
  return COUNTED.flatMap(([word, counted]) => {
    const total = states.filter((state) => counted.has(state)).length;
    return total === 0 ? [] : [{ words: `${total} ${word}`, failed: word === 'failed' }];
  });
}

/** A group's time: from its first start, to its last end once every one has ended. */
export function groupTiming(agents: readonly SubagentTiming[]): SubagentTiming {
  let startedAt: SubagentMoment | null = null;
  let completedAt: SubagentMoment | null = null;
  let endsKnown = true;
  for (const agent of agents) {
    const { startedAt: from, completedAt: to } = agent;
    if (from !== null && from.epochMilliseconds < (startedAt?.epochMilliseconds ?? Infinity)) {
      startedAt = from;
    }
    if (to === null) endsKnown = false;
    else if (to.epochMilliseconds > (completedAt?.epochMilliseconds ?? -Infinity)) completedAt = to;
  }
  return {
    status: agents.some(({ status }) => isSubagentActive(status)) ? 'running' : 'completed',
    startedAt,
    completedAt: endsKnown ? completedAt : null,
  };
}
