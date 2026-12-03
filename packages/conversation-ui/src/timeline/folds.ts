/**
 * Which rows of a finished turn fold into one line, after t3's chat (`deriveTurnFolds`,
 * `deriveSupersededAttemptFolds`): a turn that is over folds to "Worked for 12m 40s" and its last
 * answer. Pure.
 *
 * What stays open: a turn under way, one that failed, the latest one when it was stopped, and one
 * whose answer still streams. What a fold never hides: a question or an approval that waits, an
 * answered question, an error, a notice, a notification, a subagent still running, an MCP app, a
 * card that can still be answered, and the latest compaction.
 */
import type { OrchestrationV2Run, RunId } from '@consola/conversation';
import { formatDuration } from '@consola/conversation-client/shared/duration';
import { isLiveSubagentTurnItem } from '@consola/conversation-client/state/subagent-runtime';
import { runElapsedMs } from '@consola/conversation-client/work-log/turn';
import { workEntryDisplayIndicatesToolFailure } from '@consola/conversation-client/work-log/presentation';

import { isSteer, startsResponse } from './nodes.ts';
import type { TimelineNode } from './nodes.ts';

/** A line that stands for the rows it hides. */
export interface TurnFold {
  /** What the person opens: its run, or a part of its run after a steer. */
  readonly id: string;
  readonly label: string;
  readonly hidden: ReadonlySet<string>;
}

export interface TurnFolds {
  /** Each fold, by the node its line is drawn before. */
  readonly turns: ReadonlyMap<string, TurnFold>;
  /** The folds of attempts that another took the place of, the same way. */
  readonly attempts: ReadonlyMap<string, TurnFold>;
}

/** The label of an attempt's fold. */
export const SUPERSEDED_ATTEMPT = 'Superseded attempt';

/** The last answer of each turn: the one its fold leaves standing. */
export function finalAnswerKeys(nodes: readonly TimelineNode[]): ReadonlySet<string> {
  const last = new Map<string, string>();
  let prompt = 0;
  for (const node of nodes) {
    if (node.kind === 'user') prompt += 1;
    if (node.kind !== 'assistant') continue;
    last.set(node.item.runId === null ? `prompt:${prompt}` : `run:${node.item.runId}`, node.key);
  }
  return new Set(last.values());
}

/**
 * Subagents that still run, with the ones started beside them: neither folds, so a batch stays
 * whole until the last is done.
 */
export function liveSubagentKeys(nodes: readonly TimelineNode[]): ReadonlySet<string> {
  const live = new Set<string>();
  let batch: TimelineNode[] = [];
  const flush = () => {
    if (batch.some((node) => isLiveSubagentTurnItem(node.item))) {
      for (const node of batch) live.add(node.key);
    }
    batch = [];
  };
  for (const node of nodes) {
    if (node.kind !== 'subagent') {
      flush();
      continue;
    }
    if (!sameSubagentBatch(batch.at(-1), node)) flush();
    batch.push(node);
  }
  flush();
  return live;
}

/** Whether `node` was started beside `previous`: the same turn of the same run. */
export function sameSubagentBatch(previous: TimelineNode | undefined, node: TimelineNode): boolean {
  return (
    previous === undefined ||
    (previous.item.runId === node.item.runId &&
      previous.item.providerTurnId === node.item.providerTurnId)
  );
}

/**
 * Answers that stay when their turn folds: one the agent marked as final, and the last words of an
 * attempt a steer cut short, when they were complete.
 */
export function retainedAnswerKeys(nodes: readonly TimelineNode[]): ReadonlySet<string> {
  const retained = new Set<string>();
  const lastOfAttempt = new Map<string, TimelineNode>();
  for (const node of nodes) {
    const { item, attempt } = node;
    if (item.type === 'assistant_message' && item.phase === 'final_answer') retained.add(node.key);
    if (attempt?.status !== 'superseded') continue;
    if (node.kind !== 'assistant' && node.kind !== 'step' && node.kind !== 'line') continue;
    lastOfAttempt.set(attempt.id, node);
  }
  for (const { item, attempt, key } of lastOfAttempt.values()) {
    if (item.type !== 'assistant_message' || item.streaming || item.phase !== undefined) continue;
    if (item.status !== 'completed' || item.completedAt === null) continue;
    const over = attempt?.completedAt ?? null;
    if (over !== null && item.completedAt.epochMilliseconds < over.epochMilliseconds) {
      retained.add(key);
    }
  }
  return retained;
}

/** The runs that failed: their steps stay open. */
export function failedRunIds(
  nodes: readonly TimelineNode[],
  runs: readonly OrchestrationV2Run[],
): ReadonlySet<string> {
  const failed = new Set<string>();
  for (const run of runs) if (run.status === 'failed') failed.add(run.id);
  for (const { item } of nodes) {
    if (isRootFailure(item) && item.runId !== null) failed.add(item.runId);
  }
  return failed;
}

/**
 * The failed runs whose steps are drawn one by one, so what led to the failure can be read at once.
 * A run stopped on a usage limit keeps its groups: nothing went wrong in it.
 */
export function itemizedRunIds(
  nodes: readonly TimelineNode[],
  failed: ReadonlySet<string>,
): ReadonlySet<string> {
  const limited = new Set<string>();
  const otherwise = new Set<string>();
  for (const { item } of nodes) {
    if (!isRootFailure(item) || item.runId === null) continue;
    (item.failure.class === 'usage_limit' ? limited : otherwise).add(item.runId);
  }
  return new Set([...failed].filter((run) => !limited.has(run) || otherwise.has(run)));
}

function isRootFailure(
  item: TimelineNode['item'],
): item is Extract<TimelineNode['item'], { type: 'error' }> {
  return item.type === 'error' && item.status === 'failed' && item.parentItemId === null;
}

export interface FoldInput {
  readonly nodes: readonly TimelineNode[];
  readonly runs: readonly OrchestrationV2Run[];
  /** The thread's latest run. */
  readonly latestRunId: RunId | null;
  /** Runs that stay open: under way, or failed. */
  readonly unfolded: ReadonlySet<string>;
  readonly liveSubagents: ReadonlySet<string>;
  readonly retained: ReadonlySet<string>;
}

interface Turn {
  readonly nodes: TimelineNode[];
  answer: TimelineNode | null;
  streaming: boolean;
  readonly startedAt: number | null;
  readonly anchor: string;
  /** Where each steer split the turn: what comes after it folds on its own. */
  readonly steers: Array<{ readonly from: number; readonly steer: TimelineNode }>;
}

function turnsOf(nodes: readonly TimelineNode[]): {
  readonly turns: Map<string, Turn>;
  readonly runlessFailed: ReadonlySet<string>;
} {
  const answers = finalAnswerKeys(nodes);
  const promptOf = new Map<string, number>();
  for (const [index, node] of nodes.entries()) {
    const { runId } = node.item;
    if (startsResponse(node) && runId !== null && !promptOf.has(runId)) promptOf.set(runId, index);
  }
  const turns = new Map<string, Turn>();
  const runlessFailed = new Set<string>();
  /** The turn a node with no run of its own belongs to, and the turn of the last prompt. */
  let runless: string | null = null;
  let response: string | null = null;
  let boundary: { readonly startedAt: number; readonly anchor: string } | null = null;
  for (const [index, node] of nodes.entries()) {
    const { runId } = node.item;
    if (startsResponse(node)) {
      const next = nodes[index + 1];
      boundary = next === undefined ? null : { startedAt: node.startedAt, anchor: next.key };
      runless = runId === null ? `prompt:${node.key}` : null;
      response = runId ?? runless;
      continue;
    }
    if (isSteer(node)) {
      const turn = turns.get(runId ?? response ?? '');
      if (turn !== undefined && turn.nodes.length > 0) {
        // Steers sent one after the other split the turn once, after the last of them.
        if (turn.steers.at(-1)?.from === turn.nodes.length) turn.steers.pop();
        turn.steers.push({ from: turn.nodes.length, steer: node });
      }
      continue;
    }
    if (!node.member) continue;
    const own = runId ?? runless;
    if (own === null) continue;
    // A subagent woken by a later turn keeps its place, and folds with the turn it stands in.
    const id = response !== null && (promptOf.get(own) ?? -1) > index ? response : own;
    if (id === runless && isRootFailure(node.item)) runlessFailed.add(id);
    let turn = turns.get(id);
    if (turn === undefined) {
      turn = {
        nodes: [],
        answer: null,
        streaming: false,
        startedAt: boundary?.startedAt ?? null,
        anchor: boundary?.anchor ?? node.key,
        steers: [],
      };
      boundary = null;
      turns.set(id, turn);
    }
    turn.nodes.push(node);
    if (answers.has(node.key)) turn.answer = node;
    if (node.item.type === 'assistant_message' && node.item.streaming) turn.streaming = true;
  }
  return { turns, runlessFailed };
}

const latest = (times: readonly number[]): number => Math.max(...times);

/** How a turn is called once it is over. */
function turnLabel(stopped: boolean, elapsedMs: number): string {
  // Less than a second is not worth a number (or its items hold no times at all).
  if (elapsedMs < 1000) return stopped ? 'You stopped this response' : 'Worked';
  const duration = formatDuration(elapsedMs);
  return stopped ? `You stopped after ${duration}` : `Worked for ${duration}`;
}

export function turnFolds(input: FoldInput): ReadonlyMap<string, TurnFold> {
  const { nodes, latestRunId, unfolded, liveSubagents, retained } = input;
  const runs = new Map(input.runs.map((run) => [String(run.id), run] as const));
  const stopRequested = new Set<string>();
  for (const { item } of nodes) {
    if (item.type !== 'run_interrupt_request' && item.type !== 'run_interrupt_result') continue;
    if (item.runId !== null) stopRequested.add(item.runId);
  }
  const folds = new Map<string, TurnFold>();
  const { turns, runlessFailed } = turnsOf(nodes);
  for (const [id, turn] of turns) {
    const run = runs.get(id);
    const stopped =
      run?.status === 'interrupted' || (stopRequested.has(id) && run?.status !== 'completed');
    // A turn the person stopped stays open until another starts.
    if (stopped && (latestRunId === null || latestRunId === id)) continue;
    if (unfolded.has(id) || runlessFailed.has(id) || turn.streaming) continue;

    const answerAt = turn.answer === null ? turn.nodes.length : turn.nodes.indexOf(turn.answer);
    const lastCompaction = turn.nodes.findLast((node) => node.kind === 'compaction')?.key;
    const hidden = new Set<string>();
    for (const [index, node] of turn.nodes.entries()) {
      if (node === turn.answer || !node.foldable) continue;
      if (node.key === lastCompaction) continue;
      if (liveSubagents.has(node.key) || retained.has(node.key)) continue;
      // After the answer, only steps that went well fold with the turn.
      const trailing =
        (node.kind === 'step' || node.kind === 'line') &&
        node.step.entry.toolLifecycleStatus !== 'inProgress' &&
        !workEntryDisplayIndicatesToolFailure(node.step.entry);
      if (node.kind !== 'compaction' && index > answerAt && !trailing) continue;
      hidden.add(node.key);
    }
    const hidesWork = (part: readonly TimelineNode[]) =>
      part.some((node) => hidden.has(node.key) && node.kind !== 'compaction');
    if (!hidesWork(turn.nodes)) continue;

    // A subagent after the answer was started by work that went on once the turn was over.
    const counted = turn.nodes.filter(
      (node, index) => !(index > answerAt && node.kind === 'subagent'),
    );
    const [first] = turn.nodes;
    if (first === undefined) continue;
    const elapsed =
      (run === undefined ? null : runElapsedMs(run)) ??
      Math.max(
        0,
        latest([
          (counted.at(-1) ?? first).endedAt,
          ...(turn.answer === null ? [] : [turn.answer.endedAt]),
        ]) - (turn.startedAt ?? first.startedAt),
      );
    const partOf = (part: readonly TimelineNode[]) =>
      new Set(part.flatMap((node) => (hidden.has(node.key) ? [node.key] : [])));
    folds.set(turn.anchor, {
      id,
      label: turnLabel(stopped, elapsed),
      hidden: partOf(turn.nodes.slice(0, turn.steers[0]?.from)),
    });
    for (const [index, { from, steer }] of turn.steers.entries()) {
      const part = turn.nodes.slice(from, turn.steers[index + 1]?.from);
      const anchor = part[0];
      if (anchor === undefined || !hidesWork(part)) continue;
      const ends = part.filter((node) => counted.includes(node)).map((node) => node.endedAt);
      const spent = ends.length === 0 ? 0 : Math.max(0, latest(ends) - steer.startedAt);
      folds.set(anchor.key, {
        id: `${id}:steer:${steer.key}`,
        label: `Continued for ${formatDuration(spent)}`,
        hidden: partOf(part),
      });
    }
  }
  return folds;
}

/**
 * The folds of attempts another took the place of (a turn restarted by a steer, or tried again): what
 * such an attempt left behind is one line, opened on a press.
 */
export function attemptFolds(
  nodes: readonly TimelineNode[],
  failed: ReadonlySet<string>,
  liveSubagents: ReadonlySet<string>,
  retained: ReadonlySet<string>,
): ReadonlyMap<string, TurnFold> {
  const kept = new Set(
    nodes.flatMap((node) =>
      node.attempt !== undefined && retained.has(node.key) ? [String(node.attempt.id)] : [],
    ),
  );
  const byAttempt = new Map<string, TimelineNode[]>();
  for (const node of nodes) {
    const { attempt } = node;
    if (attempt?.status !== 'superseded' || kept.has(attempt.id)) continue;
    if (failed.has(attempt.runId) || liveSubagents.has(node.key)) continue;
    // A plan that another took the place of folds with what it came from; every other card stays.
    if (!node.foldable && node.item.type !== 'proposed_plan') continue;
    const held = byAttempt.get(attempt.id) ?? [];
    held.push(node);
    byAttempt.set(attempt.id, held);
  }
  const folds = new Map<string, TurnFold>();
  for (const [id, held] of byAttempt) {
    const [first] = held;
    if (first === undefined) continue;
    folds.set(first.key, {
      id: `attempt:${id}`,
      label: SUPERSEDED_ATTEMPT,
      hidden: new Set(held.map((node) => node.key)),
    });
  }
  return folds;
}
