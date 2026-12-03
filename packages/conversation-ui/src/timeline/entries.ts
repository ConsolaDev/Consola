/**
 * What the timeline's list draws, from its rows: t3's chat's `deriveMessagesTimelineRows` in
 * Consola's own code. An entry is one thing of the list: a message or a card (`item`), the steps
 * between two of them (`work`: one step, a group's summary, or the live line), the line a finished
 * turn folds to, "Working for 4m 12s", and "Thinking". Pure.
 *
 * - **Steps next to each other are one entry**, of one run and one attempt. Never in it: a question
 *   or an approval that waits, an answered question, an error, a notice, a sign-in, a notification,
 *   a to-do list, an MCP app, a sandbox link card. Subagents started together are one entry of
 *   their own. The steps of a run that failed are drawn one by one.
 * - **Keys stay put while a turn streams**: steps keep the key of the first of them whether they
 *   are one step, a group or the live line; "Working for" and "Worked for" share one; a message or
 *   a card keeps its row's.
 * - **Every message is an `item` of its own**, under its row's key, never in a group or a fold, so
 *   the position markers find it. No other kind of entry has an `item`.
 */
import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import {
  isLiveSubagentTurnItem,
  waitingOnSubagentsLabel,
} from '@consola/conversation-client/state/subagent-runtime';
import { deriveLatestThreadRun } from '@consola/conversation-client/state/thread-execution';
import { turnItemOutputImages } from '@consola/conversation-client/work-log/item-detail';
import { workEntryIsVisible } from '@consola/conversation-client/work-log/entry';
import {
  liveThoughtLine,
  workEntriesViewedImages,
  workEntryDisplayIndicatesToolFailure,
  workEntryHiddenByToolCallVisibility,
  workEntryIndicatesToolFailure,
} from '@consola/conversation-client/work-log/presentation';
import type { ToolCallVisibility } from '@consola/conversation-client/work-log/presentation';
import { activeTurnOf } from '@consola/conversation-client/work-log/turn';
import type { ActiveTurn } from '@consola/conversation-client/work-log/turn';

import type { TurnItemImage, TurnItemRef } from '../items/itemSource.ts';
import {
  attemptFolds,
  failedRunIds,
  finalAnswerKeys,
  itemizedRunIds,
  liveSubagentKeys,
  retainedAnswerKeys,
  sameSubagentBatch,
  turnFolds,
} from './folds.ts';
import type { TurnFold } from './folds.ts';
import {
  closedRequestIds,
  isSteer,
  isWaitingRequest,
  startsResponse,
  timelineNodes,
  withoutDelegations,
} from './nodes.ts';
import type { TimelineNode, WorkStep } from './nodes.ts';
import { isMcpSignInNotice } from './rows.ts';
import type { McpSignInNoticeItem, TimelineRow } from './rows.ts';

/** An image a step opened or returned, shown under its entry. */
export interface StepImage {
  readonly key: string;
  readonly source: TurnItemRef;
  readonly image: TurnItemImage;
  readonly name: string;
  /** The step that opens it still runs, so it may not be there yet: its place is held. */
  readonly pending: boolean;
}

/** The step an agent is on: its line, and the thought above it. */
export interface LiveStep {
  /** The step the line names, or null when the last one failed and the agent goes on thinking. */
  readonly step: WorkStep | null;
  /** The last thought of these steps. */
  readonly thought: WorkStep | null;
}

interface EntryBase {
  readonly key: string;
}

export interface ItemEntry extends EntryBase {
  readonly kind: 'item';
  readonly item: OrchestrationV2TurnItem;
  readonly source: TurnItemRef;
  /** It is the last answer of a turn that is over. */
  readonly endsTurn?: true;
}

export interface SignInGroupEntry extends EntryBase {
  readonly kind: 'mcp_sign_in_group';
  readonly items: readonly McpSignInNoticeItem[];
}

export interface WorkEntry extends EntryBase {
  readonly kind: 'work';
  /** The steps, oldest first: at least one. The same list while its steps are the same. */
  readonly steps: readonly WorkStep[];
  /** They are subagents, started together. */
  readonly subagents: boolean;
  /** Set while this is where the agent is. */
  readonly live: LiveStep | null;
  readonly images: readonly StepImage[];
}

export interface WorkingEntry extends EntryBase {
  readonly kind: 'working';
  /** When the turn's work started, in epoch milliseconds. */
  readonly startedAt: number;
}

export interface ThinkingEntry extends EntryBase {
  readonly kind: 'thinking';
  readonly label: string;
}

export interface FoldEntry extends EntryBase {
  readonly kind: 'turn_fold' | 'attempt_fold';
  /** What the person opens (`openFolds`). */
  readonly foldId: string;
  readonly label: string;
  readonly open: boolean;
}

export type TimelineEntry =
  | ItemEntry
  | SignInGroupEntry
  | WorkEntry
  | WorkingEntry
  | ThinkingEntry
  | FoldEntry;

export interface TimelineEntriesInput {
  readonly projection: OrchestrationV2ThreadProjection;
  /** The thread's rows (`timelineRows`). */
  readonly rows: readonly TimelineRow[];
  /** A host runs the thread. A stored record has no turn under way. */
  readonly live: boolean;
  /** Which steps are drawn; every one by default. */
  readonly visibility?: ToolCallVisibility | undefined;
  /** The folds the person opened. */
  readonly openFolds?: ReadonlySet<string> | undefined;
  /** The embedding app draws MCP apps, so a tool with one is a card. */
  readonly drawsApps?: boolean | undefined;
  /** The embedding app draws Consola's sandbox link card. */
  readonly drawsSandboxLinks?: boolean | undefined;
}

/** What the line says while nothing more is known. */
export const THINKING = 'Thinking';

const ACTIVE_RUN = new Set(['preparing', 'starting', 'running', 'waiting']);
const ACTIVE_ITEM = new Set(['pending', 'running', 'waiting']);

function lastBoundaryIndex(nodes: readonly TimelineNode[]): number {
  return nodes.findLastIndex(startsResponse);
}

/** The runs whose work is the turn under way, promptless restarts after its message included. */
function activeRunIds(
  nodes: readonly TimelineNode[],
  turn: ActiveTurn | null,
): ReadonlySet<string> {
  if (turn === null) return new Set();
  const runs = new Set<string>([turn.runId]);
  for (const node of nodes.slice(lastBoundaryIndex(nodes) + 1)) {
    if (node.kind !== 'user' && node.item.runId !== null) runs.add(node.item.runId);
  }
  return runs;
}

/** Answers to a steer that the turn went on after: zen keeps them. */
function steerAnswerKeys(nodes: readonly TimelineNode[]): ReadonlySet<string> {
  const keys = new Set<string>();
  let waiting = false;
  let candidate: string | null = null;
  for (const node of nodes) {
    if (node.item.type === 'reasoning') continue;
    if (candidate !== null && node.kind === 'assistant') keys.add(candidate);
    candidate = null;
    if (isSteer(node)) waiting = true;
    else if (node.kind === 'user') waiting = false;
    else if (node.kind === 'assistant' && waiting) {
      candidate = node.key;
      waiting = false;
    }
  }
  return keys;
}

/** The nodes the person's setting leaves (t3's `toolCallVisibility`). */
function shownNodes(
  nodes: readonly TimelineNode[],
  visibility: ToolCallVisibility,
  turn: ActiveTurn | null,
): readonly TimelineNode[] {
  if (visibility === 'showAll') return nodes;
  if (visibility !== 'zen') {
    // A tool with a card of its own is not a step, so no setting hides it.
    return nodes.filter(
      (node) =>
        node.kind === 'card' || !workEntryHiddenByToolCallVisibility(node.step.entry, visibility),
    );
  }
  const answering = turn !== null && !turn.ended;
  const answeringFrom = answering ? lastBoundaryIndex(nodes) + 1 : nodes.length;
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
function latestWords(nodes: readonly TimelineNode[]): string | null {
  for (let index = nodes.length - 1; index > lastBoundaryIndex(nodes); index -= 1) {
    const item = nodes[index]?.item;
    if (item?.type !== 'assistant_message' && item?.type !== 'reasoning') continue;
    const line = liveThoughtLine(item.text);
    if (line !== '') return line;
  }
  return null;
}

/** How many subagents the run waits on: the ones it started last, with nothing done since. */
function subagentsWaitedOn(nodes: readonly TimelineNode[], runId: string): number {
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

// A list of the same steps is the same list, so a view that reads it draws again only when it moved.
const stepLists = new WeakMap<WorkStep, readonly WorkStep[]>();

function sameList(steps: readonly WorkStep[]): readonly WorkStep[] {
  const [first] = steps;
  if (first === undefined) return steps;
  const kept = stepLists.get(first);
  if (kept?.length === steps.length && kept.every((step, index) => step === steps[index])) {
    return kept;
  }
  stepLists.set(first, steps);
  return steps;
}

const fileName = (path: string): string => path.slice(path.search(/[^\\/]*$/u)) || path;

/** The images of `steps`, once per file, in the order they were opened. */
export function stepImages(steps: readonly WorkStep[]): readonly StepImage[] {
  const images: StepImage[] = [];
  const byPath = new Map<string, number>();
  for (const { key, entry, item, source } of steps) {
    const [viewed] = workEntriesViewedImages([entry]);
    if (viewed !== undefined) {
      const image: StepImage = {
        key: `${key}/viewed`,
        source,
        image: { kind: 'viewed' },
        name: fileName(viewed.path),
        pending: viewed.pending,
      };
      const at = byPath.get(viewed.path);
      if (at === undefined) {
        byPath.set(viewed.path, images.length);
        images.push(image);
      } else if (images[at]?.pending === true && !viewed.pending) {
        images[at] = image;
      }
    }
    for (const { index } of turnItemOutputImages(item)) {
      images.push({
        key: `${key}/output/${index}`,
        source,
        image: { kind: 'output', index },
        name: `Image ${index + 1}`,
        pending: false,
      });
    }
  }
  return images;
}

function succeeded({ entry }: WorkStep): boolean {
  return entry.toolLifecycleStatus === 'completed' && !workEntryIndicatesToolFailure(entry);
}

/** The rows an entry draws, by their keys. */
export function entryRowKeys(entry: TimelineEntry): readonly string[] {
  if (entry.kind === 'work') return entry.steps.map((step) => step.key);
  return [entry.key];
}

const lastThought = (steps: readonly WorkStep[]): WorkStep | null =>
  steps.findLast(({ entry }) => entry.itemType === 'reasoning') ?? null;

export function timelineEntries(input: TimelineEntriesInput): readonly TimelineEntry[] {
  const { projection, rows, live, visibility = 'showAll', openFolds = new Set<string>() } = input;
  const turn = live ? activeTurnOf(projection) : null;
  const everyNode = timelineNodes(projection, rows, {
    drawsApps: input.drawsApps === true,
    drawsSandboxLinks: input.drawsSandboxLinks === true,
  });
  const nodes = withoutDelegations(shownNodes(everyNode, visibility, turn));
  const closed = closedRequestIds(projection);
  const asked = live && nodes.some((node) => isWaitingRequest(node, closed));

  const active = activeRunIds(nodes, turn);
  const failed = failedRunIds(nodes, projection.runs);
  const itemized = itemizedRunIds(nodes, failed);
  const liveSubagents = liveSubagentKeys(nodes);
  const retained = retainedAnswerKeys(nodes);
  const foldsTurns = visibility !== 'zen';
  const turns = foldsTurns
    ? turnFolds({
        nodes,
        runs: projection.runs,
        latestRunId: deriveLatestThreadRun(projection)?.runId ?? null,
        unfolded: new Set([
          ...active,
          ...failed,
          // A record cut off in the middle of a turn: nobody knows how it ended.
          ...projection.runs.flatMap((run) => (ACTIVE_RUN.has(run.status) ? [String(run.id)] : [])),
        ]),
        liveSubagents,
        retained,
      })
    : new Map<string, TurnFold>();
  const attempts = attemptFolds(nodes, failed, liveSubagents, retained);

  const hiddenBy = (folds: ReadonlyMap<string, TurnFold>): ReadonlySet<string> =>
    new Set(
      [...folds.values()].flatMap((fold) => (openFolds.has(fold.id) ? [] : [...fold.hidden])),
    );
  const hiddenByTurn = hiddenBy(turns);
  const hiddenByAttempt = hiddenBy(attempts);
  const hidden = (node: TimelineNode) =>
    hiddenByTurn.has(node.key) || hiddenByAttempt.has(node.key);
  /** Whether a fold's line is drawn right before `node`, so nothing before it joins it. */
  const startsFold = (node: TimelineNode) => turns.has(node.key) || attempts.has(node.key);

  const finals = finalAnswerKeys(nodes);
  const entries: TimelineEntry[] = [];
  const headerIndex = turn === null ? -1 : lastBoundaryIndex(nodes) + 1;
  let activity = false;
  const working = () => {
    if (turn === null) return;
    entries.push({ kind: 'working', key: `turn:${turn.runId}`, startedAt: turn.startedAt });
  };

  const work = (steps: readonly TimelineNode[], atEnd: boolean): void => {
    const [first] = steps;
    if (first === undefined) return;
    const visible = sameList(
      steps.map((node) => node.step).filter((step) => workEntryIsVisible(step.entry)),
    );
    const latest = visible.at(-1);
    if (latest === undefined) return;
    const { runId } = first.item;
    const inTurn = turn !== null && runId !== null && active.has(runId);
    const running = inTurn
      ? visible.findLast(
          ({ entry }) =>
            entry.toolLifecycleStatus === 'inProgress' &&
            // A thought that something came after is over, whatever its item says.
            (entry.itemType !== 'reasoning' || (atEnd && entry === latest.entry)),
        )
      : undefined;
    let liveStep: LiveStep | null = null;
    if (running !== undefined) {
      liveStep = { step: running, thought: atEnd ? lastThought(visible) : null };
    } else if (inTurn && atEnd && !asked && !turn.ended) {
      // Between two steps, the last one stands for the agent; after one that failed, it thinks on.
      if (succeeded(latest)) liveStep = { step: latest, thought: lastThought(visible) };
      else if (
        latest.entry.toolLifecycleStatus !== 'declined' &&
        workEntryDisplayIndicatesToolFailure(latest.entry)
      ) {
        liveStep = { step: null, thought: lastThought(visible) };
      }
    }
    activity ||= liveStep !== null;
    entries.push({
      kind: 'work',
      key: `work:${first.key}`,
      steps: visible,
      subagents: false,
      live: liveStep,
      images: stepImages(visible),
    });
  };

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    if (node === undefined) break;
    if (index === headerIndex) working();
    const turnFold = turns.get(node.key);
    if (turnFold !== undefined) {
      entries.push({
        kind: 'turn_fold',
        key: `turn:${turnFold.id}`,
        foldId: turnFold.id,
        label: turnFold.label,
        open: openFolds.has(turnFold.id),
      });
    }
    if (hiddenByTurn.has(node.key)) continue;
    const attemptFold = attempts.get(node.key);
    if (attemptFold !== undefined) {
      entries.push({
        kind: 'attempt_fold',
        key: attemptFold.id,
        foldId: attemptFold.id,
        label: attemptFold.label,
        open: openFolds.has(attemptFold.id),
      });
    }
    if (hiddenByAttempt.has(node.key)) continue;

    if (node.kind === 'step') {
      const steps = [node];
      const lone = node.item.runId !== null && itemized.has(node.item.runId);
      while (!lone) {
        const next = nodes[index + 1];
        if (
          next?.kind !== 'step' ||
          hidden(next) ||
          startsFold(next) ||
          next.item.runId !== node.item.runId ||
          next.attempt?.id !== node.attempt?.id
        ) {
          break;
        }
        steps.push(next);
        index += 1;
      }
      work(steps, index === nodes.length - 1);
      continue;
    }
    if (node.kind === 'subagent') {
      const steps = [node.step];
      for (;;) {
        const next = nodes[index + 1];
        if (next?.kind !== 'subagent' || hidden(next) || startsFold(next)) break;
        if (!sameSubagentBatch(node, next)) break;
        steps.push(next.step);
        index += 1;
      }
      const runningNow = live
        ? steps.findLast((step) => isLiveSubagentTurnItem(step.item))
        : undefined;
      entries.push({
        kind: 'work',
        key: `work:${node.key}`,
        steps: sameList(steps),
        subagents: true,
        live: runningNow === undefined ? null : { step: runningNow, thought: null },
        images: [],
      });
      continue;
    }
    if (isMcpSignInNotice(node.item)) {
      const notices: McpSignInNoticeItem[] = [node.item];
      for (;;) {
        const next = nodes[index + 1]?.item;
        if (next === undefined || !isMcpSignInNotice(next) || next.runId !== node.item.runId) break;
        notices.push(next);
        index += 1;
      }
      if (notices.length > 1) {
        entries.push({ kind: 'mcp_sign_in_group', key: node.key, items: notices });
        continue;
      }
    }
    entries.push({
      kind: 'item',
      key: node.key,
      item: node.item,
      source: node.step.source,
      ...(finals.has(node.key) && !active.has(node.item.runId ?? '') ? { endsTurn: true } : {}),
    });
  }
  if (headerIndex === nodes.length) working();

  if (turn !== null && !turn.ended && !activity && !asked) {
    const last = nodes.at(-1)?.item;
    const answering = last?.type === 'assistant_message' && last.streaming;
    const compacting = nodes.some(
      ({ kind, item }) =>
        kind === 'compaction' && ACTIVE_ITEM.has(item.status) && active.has(item.runId ?? ''),
    );
    if (!answering && !compacting) {
      const waiting = subagentsWaitedOn(everyNode, turn.runId);
      entries.push({
        kind: 'thinking',
        key: 'thinking',
        label:
          turn.startingLabel ??
          (waiting > 0 ? waitingOnSubagentsLabel(waiting) : null) ??
          (visibility === 'zen' ? latestWords(everyNode) : null) ??
          THINKING,
      });
    }
  }
  return entries;
}
