/**
 * The rules t3's web app reads a thread's turns by (`MessagesTimeline.logic.ts` and
 * `session-logic.ts`, at t3's 0b309b12), as pure functions over a thread's items: where a turn
 * starts, which answer ends it, what a finished one folds away, which attempt another took the place
 * of, and what stands for a turn under way. Edited: they read `LogNode`s rather than t3's timeline
 * entries, every run's status and times rather than the latest one's alone, and what never folds is
 * the node's own to say (`member`, `foldable`). A view draws its own rows from what they answer.
 */
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2TurnItem,
  RunId,
} from '@consola/conversation';
import { resolveConsolaMcpToolDefinition } from '@consola/harness-core/shared/consolaMcpToolPresentation';
import { compactDynamicToolOutput } from '@consola/harness-core/shared/toolOutput';
import * as DateTime from 'effect/DateTime';

import { formatDuration } from '../shared/orchestrationTimingCopy.ts';
import { isLiveSubagentTurnItem } from '../state/subagentRuntime.ts';
import type { WorkLogEntry } from './entry.ts';
import {
  liveThoughtLine,
  workEntryDisplayIndicatesToolFailure,
  workEntryHiddenByToolCallVisibility,
} from './presentation.ts';
import type { ToolCallVisibility } from './presentation.ts';
import type { ActiveTurn } from './turn.ts';
import { runElapsedMs } from './turn.ts';

/** What an item is to the log of its turn. */
export type LogNodeKind =
  /** A message someone sent. */
  | 'user'
  | 'assistant'
  /** Something the agent did, which joins its neighbours in a group. */
  | 'step'
  /** A line of the log that never joins a group: a to-do list. */
  | 'line'
  | 'subagent'
  | 'compaction'
  /** An item with a view of its own, which never joins a group and no setting hides. */
  | 'card';

/** One item of a thread, as the rules read it. Its times are epoch milliseconds. */
export interface LogNode {
  readonly kind: LogNodeKind;
  readonly key: string;
  readonly item: OrchestrationV2TurnItem;
  readonly entry: WorkLogEntry;
  readonly startedAt: number;
  /** When it was over, as far as its item says. */
  readonly endedAt: number;
  readonly attempt: OrchestrationV2RunAttempt | undefined;
  /** It belongs to its turn's fold, hidden by it or not. */
  readonly member: boolean;
  /** Whether a finished turn's fold may hide it. */
  readonly foldable: boolean;
}

/** A message sent into a turn under way, which is not where a turn starts. */
export function isSteerItem(item: OrchestrationV2TurnItem): boolean {
  return (
    item.type === 'user_message' &&
    (item.inputIntent === 'steer' || item.inputIntent === 'promoted_queued_to_steer')
  );
}

/** Where a turn starts: a message that is no steer, or a notification that woke the agent. */
export function itemStartsResponse(item: OrchestrationV2TurnItem): boolean {
  return item.type === 'notification' || (item.type === 'user_message' && !isSteerItem(item));
}

const startsResponse = (node: LogNode): boolean => itemStartsResponse(node.item);

/** Where the latest turn starts, or -1. */
export const lastResponseIndex = (nodes: readonly LogNode[]): number =>
  nodes.findLastIndex(startsResponse);

/** Reads the attempt an item belongs to, by the execution node it hangs from. */
export function attemptReader(
  attempts: readonly OrchestrationV2RunAttempt[],
  executionNodes: ReadonlyMap<string, OrchestrationV2ExecutionNode>,
): (item: OrchestrationV2TurnItem) => OrchestrationV2RunAttempt | undefined {
  if (attempts.length === 0) return () => undefined;
  const byRoot = new Map(attempts.map((attempt) => [String(attempt.rootNodeId), attempt] as const));
  return (item) => {
    if (item.nodeId === null || item.runId === null) return undefined;
    const seen = new Set<string>();
    let id: string | null = item.nodeId;
    while (id !== null && !seen.has(id)) {
      seen.add(id);
      const own = byRoot.get(id);
      if (own?.runId === item.runId) return own;
      const node = executionNodes.get(id);
      if (node === undefined) return undefined;
      const root = byRoot.get(node.rootNodeId);
      if (root?.runId === item.runId) return root;
      id = node.parentNodeId;
    }
    return undefined;
  };
}

/** The last answer of each turn: the one its fold leaves standing. */
export function finalAnswerKeys(nodes: readonly LogNode[]): ReadonlySet<string> {
  const last = new Map<string, string>();
  let prompt = 0;
  for (const node of nodes) {
    if (node.kind === 'user') prompt += 1;
    if (node.kind !== 'assistant') continue;
    last.set(node.item.runId === null ? `prompt:${prompt}` : `run:${node.item.runId}`, node.key);
  }
  return new Set(last.values());
}

/** Whether `node` was started beside `previous`: the same turn of the same run. */
export function sameSubagentBatch(previous: LogNode | undefined, node: LogNode): boolean {
  return (
    previous === undefined ||
    (previous.item.runId === node.item.runId &&
      previous.item.providerTurnId === node.item.providerTurnId)
  );
}

/**
 * Subagents that still run, with the ones started beside them: neither folds, so a batch stays
 * whole until the last is done.
 */
export function liveSubagentKeys(nodes: readonly LogNode[]): ReadonlySet<string> {
  const live = new Set<string>();
  let batch: LogNode[] = [];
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

/**
 * Answers that stay when their turn folds: one the agent marked as final, and the last words of an
 * attempt a steer cut short, when they were complete.
 */
export function retainedAnswerKeys(nodes: readonly LogNode[]): ReadonlySet<string> {
  const retained = new Set<string>();
  const lastOfAttempt = new Map<string, LogNode>();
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
    if (over !== null && DateTime.isLessThan(item.completedAt, over)) retained.add(key);
  }
  return retained;
}

function isRootFailure(
  item: OrchestrationV2TurnItem,
): item is Extract<OrchestrationV2TurnItem, { type: 'error' }> {
  return item.type === 'error' && item.status === 'failed' && item.parentItemId === null;
}

/** The runs that failed: their steps stay open. */
export function failedRunIds(
  nodes: readonly LogNode[],
  runs: Iterable<Pick<OrchestrationV2Run, 'id' | 'status'>>,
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
 * A run stopped on a usage limit keeps its groups: nothing went wrong in it. `limits` are the runs
 * whose limit is said elsewhere, so no node says it (the composer's strip).
 */
export function itemizedRunIds(
  nodes: readonly LogNode[],
  failed: ReadonlySet<string>,
  limits: ReadonlySet<string> = new Set(),
): ReadonlySet<string> {
  const limited = new Set(limits);
  const otherwise = new Set<string>();
  for (const { item } of nodes) {
    if (!isRootFailure(item) || item.runId === null) continue;
    (item.failure.class === 'usage_limit' ? limited : otherwise).add(item.runId);
  }
  return new Set([...failed].filter((run) => !limited.has(run) || otherwise.has(run)));
}

/** A line that stands for the rows it hides. */
export interface TurnFold {
  /** What the person opens: its run, or a part of its run after a steer. */
  readonly id: string;
  readonly label: string;
  readonly hidden: ReadonlySet<string>;
}

export interface TurnFoldInput {
  readonly nodes: readonly LogNode[];
  readonly runs: ReadonlyMap<string, OrchestrationV2Run>;
  /** The thread's latest run. */
  readonly latestRunId: RunId | null;
  /** Runs that stay open: under way, or failed. */
  readonly unfolded: ReadonlySet<string>;
  readonly liveSubagents: ReadonlySet<string>;
  readonly retained: ReadonlySet<string>;
}

interface Turn {
  readonly nodes: LogNode[];
  answer: LogNode | null;
  streaming: boolean;
  readonly startedAt: number | null;
  readonly anchor: string;
  /** Where each steer split the turn: what comes after it folds on its own. */
  readonly steers: Array<{ readonly from: number; readonly steer: LogNode }>;
}

function turnsOf(nodes: readonly LogNode[]): {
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
    if (isSteerItem(node.item)) {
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

const latest = (times: readonly number[]): number =>
  times.reduce((most, time) => Math.max(most, time), Number.NEGATIVE_INFINITY);

/** `words` and how long it took. Less than a second is not worth a number. */
const during = (words: string, unknown: string, elapsedMs: number): string =>
  elapsedMs < 1000 ? unknown : `${words} ${formatDuration(elapsedMs)}`;

/** How a turn is called once it is over. */
const turnLabel = (stopped: boolean, elapsedMs: number): string =>
  stopped
    ? during('You stopped after', 'You stopped this response', elapsedMs)
    : during('Worked for', 'Worked', elapsedMs);

/** The lines finished turns fold to, each by the node it is drawn before. */
export function turnFolds(input: TurnFoldInput): ReadonlyMap<string, TurnFold> {
  const { nodes, runs, latestRunId, unfolded, liveSubagents, retained } = input;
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
        node.entry.toolLifecycleStatus !== 'inProgress' &&
        !workEntryDisplayIndicatesToolFailure(node.entry);
      if (node.kind !== 'compaction' && index > answerAt && !trailing) continue;
      hidden.add(node.key);
    }
    const hidesWork = (part: readonly LogNode[]) =>
      part.some((node) => hidden.has(node.key) && node.kind !== 'compaction');
    const [first] = turn.nodes;
    if (first === undefined || !hidesWork(turn.nodes)) continue;

    // A subagent after the answer was started by work that went on once the turn was over.
    const late = new Set(
      turn.nodes.filter((node, index) => index > answerAt && node.kind === 'subagent'),
    );
    const lastCounted = turn.nodes.findLast((node) => !late.has(node)) ?? first;
    const elapsed =
      (run === undefined ? null : runElapsedMs(run)) ??
      Math.max(
        0,
        latest([lastCounted.endedAt, ...(turn.answer === null ? [] : [turn.answer.endedAt])]) -
          (turn.startedAt ?? first.startedAt),
      );
    const partOf = (part: readonly LogNode[]) =>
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
      const ended = latest(part.flatMap((node) => (late.has(node) ? [] : [node.endedAt])));
      folds.set(anchor.key, {
        id: `${id}:steer:${steer.key}`,
        label: during('Continued for', 'Continued', ended - steer.startedAt),
        hidden: partOf(part),
      });
    }
  }
  return folds;
}

/** The label of an attempt's fold. */
export const SUPERSEDED_ATTEMPT = 'Superseded attempt';

/**
 * The folds of attempts another took the place of (a turn restarted by a steer, or tried again):
 * what such an attempt left behind is one line, opened on a press.
 */
export function attemptFolds(
  nodes: readonly LogNode[],
  failed: ReadonlySet<string>,
  liveSubagents: ReadonlySet<string>,
  retained: ReadonlySet<string>,
): ReadonlyMap<string, TurnFold> {
  const kept = new Set(
    nodes.flatMap((node) =>
      node.attempt !== undefined && retained.has(node.key) ? [String(node.attempt.id)] : [],
    ),
  );
  const byAttempt = new Map<string, LogNode[]>();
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

/** The runs whose work is the turn under way, promptless restarts after its message included. */
export function activeRunIds(
  nodes: readonly LogNode[],
  turn: ActiveTurn | null,
): ReadonlySet<string> {
  if (turn === null) return new Set();
  const runs = new Set<string>([turn.runId]);
  for (const node of nodes.slice(lastResponseIndex(nodes) + 1)) {
    if (node.kind !== 'user' && node.item.runId !== null) runs.add(node.item.runId);
  }
  return runs;
}

/** Answers to a steer that the turn went on after: zen keeps them. */
function steerAnswerKeys(nodes: readonly LogNode[]): ReadonlySet<string> {
  const keys = new Set<string>();
  let waiting = false;
  let candidate: string | null = null;
  for (const node of nodes) {
    if (node.item.type === 'reasoning') continue;
    if (candidate !== null && node.kind === 'assistant') keys.add(candidate);
    candidate = null;
    if (isSteerItem(node.item)) waiting = true;
    else if (node.kind === 'user') waiting = false;
    else if (node.kind === 'assistant' && waiting) {
      candidate = node.key;
      waiting = false;
    }
  }
  return keys;
}

/** The nodes the person's setting leaves. A card is not a step, so no setting hides one. */
export function shownNodes<N extends LogNode>(
  nodes: readonly N[],
  visibility: ToolCallVisibility,
  turn: ActiveTurn | null,
): readonly N[] {
  if (visibility === 'showAll') return nodes;
  if (visibility !== 'zen') {
    return nodes.filter(
      (node) =>
        node.kind === 'card' || !workEntryHiddenByToolCallVisibility(node.entry, visibility),
    );
  }
  const answering = turn !== null && !turn.ended;
  const answeringFrom = answering ? lastResponseIndex(nodes) + 1 : nodes.length;
  const finals = finalAnswerKeys(nodes);
  const steerAnswers = steerAnswerKeys(nodes);
  const retained = retainedAnswerKeys(nodes);
  return nodes.filter((node, index) => {
    if (node.kind === 'step' || node.kind === 'line' || node.kind === 'subagent') return false;
    if (node.kind !== 'assistant') return true;
    if (steerAnswers.has(node.key) || retained.has(node.key)) return true;
    return (
      finals.has(node.key) &&
      index < answeringFrom &&
      (!answering || node.item.runId !== turn.runId)
    );
  });
}

/** The last words of the turn under way, for the line that stands for it in zen. */
export function latestWords(nodes: readonly LogNode[]): string | null {
  const boundary = lastResponseIndex(nodes);
  for (let index = nodes.length - 1; index > boundary; index -= 1) {
    const item = nodes[index]?.item;
    if (item?.type !== 'assistant_message' && item?.type !== 'reasoning') continue;
    const line = liveThoughtLine(item.text);
    if (line !== '') return line;
  }
  return null;
}

/** How many subagents the run waits on: the ones it started last, with nothing done since. */
export function subagentsWaitedOn(nodes: readonly LogNode[], runId: string): number {
  let running = 0;
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    const item = nodes[index]?.item;
    if (item === undefined) break;
    // Its own finished words are the agent saying that it waits.
    if (item.type === 'assistant_message' && !item.streaming && item.runId === runId) continue;
    if (item.type !== 'subagent' || item.runId !== runId) break;
    if (isLiveSubagentTurnItem(item)) running += 1;
  }
  return running;
}

/**
 * Without the calls that only started a subagent, where that subagent has a row of its own (its id
 * is in the call's answer). A failed call keeps its row.
 */
export function withoutDelegations<N extends LogNode>(nodes: readonly N[]): readonly N[] {
  const children = new Map<string, Set<string>>();
  for (const { item } of nodes) {
    if (item.type !== 'subagent' || item.origin !== 'app_owned' || item.runId === null) continue;
    const ids = children.get(item.runId) ?? new Set<string>();
    ids.add(item.subagentId);
    children.set(item.runId, ids);
  }
  if (children.size === 0) return nodes;
  return nodes.filter(({ item, entry }) => {
    if (item.type !== 'dynamic_tool' || item.runId === null) return true;
    if (item.status !== 'running' && item.status !== 'completed') return true;
    if (resolveConsolaMcpToolDefinition(item.toolName)?.summaryAction !== 'delegate') return true;
    if (workEntryDisplayIndicatesToolFailure(entry)) return true;
    const output = compactDynamicToolOutput(item.output);
    return (
      output === undefined ||
      output.isError === true ||
      output.taskId === undefined ||
      children.get(item.runId)?.has(output.taskId) !== true
    );
  });
}
