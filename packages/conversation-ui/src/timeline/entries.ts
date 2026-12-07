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
  OrchestrationV2ExecutionNode,
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
  RunId,
} from '@consola/conversation';
import {
  isLiveSubagentTurnItem,
  waitingOnSubagentsLabel,
} from '@consola/conversation-client/state/subagent-runtime';
import { deriveLatestThreadRun } from '@consola/conversation-client/state/thread-execution';
import { workEntryIsVisible } from '@consola/conversation-client/work-log/entry';
import { turnItemOutputImages } from '@consola/conversation-client/work-log/item-detail';
import {
  workEntriesViewedImages,
  workEntryDisplayIndicatesToolFailure,
  workEntryIndicatesToolFailure,
} from '@consola/conversation-client/work-log/presentation';
import type { ToolCallVisibility } from '@consola/conversation-client/work-log/presentation';
import { activeTurnOf } from '@consola/conversation-client/work-log/turn';
import type { ActiveTurn } from '@consola/conversation-client/work-log/turn';
import {
  activeRunIds,
  attemptFolds,
  attemptReader,
  failedRunIds,
  finalAnswerKeys,
  itemizedRunIds,
  itemStartsResponse,
  lastResponseIndex,
  latestWords,
  liveSubagentKeys,
  retainedAnswerKeys,
  sameSubagentBatch,
  shownNodes,
  subagentsWaitedOn,
  turnFolds,
  withoutDelegations,
} from '@consola/conversation-client/work-log/turn-folds';
import type { TurnFold } from '@consola/conversation-client/work-log/turn-folds';

import type { TurnItemImage, TurnItemRef } from '../items/itemSource.ts';
import { isWaitingRequest, stepRunsSince, stepWaits, timelineNodes } from './nodes.ts';
import type { Requests, TimelineNode, WorkStep } from './nodes.ts';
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

/** What an agent is doing among some steps, as their line says it. */
export interface LiveStep {
  /**
   * `running`: a step runs. `waiting`: none runs, and one waits for the person. `thinking`: none
   * does either, and the agent is between two steps.
   */
  readonly doing: 'running' | 'waiting' | 'thinking';
  /**
   * The step the line names: the latest that runs, or waits. While the agent thinks, the last one
   * there is, or null when that one failed.
   */
  readonly step: WorkStep | null;
  /** The last thought of these steps. */
  readonly thought: WorkStep | null;
  /** The steps that run now, oldest first, a thought that still comes among them. */
  readonly running: readonly WorkStep[];
  /** Since when the agent thinks, in epoch milliseconds. */
  readonly since: number | null;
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
  /** The rows it is kept open for (`keptOpen`). */
  readonly kept: readonly string[];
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
  /** Rows the person opened while their turn ran: what folds it stays open around them. */
  readonly keptOpen?: ReadonlySet<string> | undefined;
  /** The embedding app draws MCP apps, so a tool with one is a card. */
  readonly drawsApps?: boolean | undefined;
  /** The embedding app draws Consola's sandbox link card. */
  readonly drawsSandboxLinks?: boolean | undefined;
  /**
   * The composer's worktree setup card shows (`hideWorktreeSetup`): a first message's run that
   * waits on its worktree, not started yet, draws no "Working for" or "Thinking" of its own, since
   * nothing runs and the card says what is happening.
   */
  readonly hideWorktreeSetup?: boolean | undefined;
}

/** What the line says while nothing more is known. */
export const THINKING = 'Thinking';

/** A run that is not over. */
export const ACTIVE_RUN: ReadonlySet<string> = new Set([
  'preparing',
  'starting',
  'running',
  'waiting',
]);
const ACTIVE_ITEM = new Set(['pending', 'running', 'waiting']);
const NO_FOLDS: ReadonlySet<string> = new Set();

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

// The images of one list of steps are one list too.
const imageLists = new WeakMap<readonly WorkStep[], readonly StepImage[]>();

/** The images of `steps`, once per file, in the order they were opened. */
export function stepImages(steps: readonly WorkStep[]): readonly StepImage[] {
  const kept = imageLists.get(steps);
  if (kept !== undefined) return kept;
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
  imageLists.set(steps, images);
  return images;
}

function succeeded({ entry }: WorkStep): boolean {
  return entry.toolLifecycleStatus === 'completed' && !workEntryIndicatesToolFailure(entry);
}

/** The items an entry draws. */
export function entryItems(entry: TimelineEntry): readonly OrchestrationV2TurnItem[] {
  switch (entry.kind) {
    case 'work':
      return entry.steps.map((step) => step.item);
    case 'item':
      return [entry.item];
    case 'mcp_sign_in_group':
      return entry.items;
    default:
      return [];
  }
}

const isThought = ({ entry }: WorkStep): boolean => entry.itemType === 'reasoning';

const lastThought = (steps: readonly WorkStep[]): WorkStep | null =>
  steps.findLast(isThought) ?? null;

/** What the agent is doing among some steps, where it is there at all. */
function liveStepOf(
  nodes: readonly TimelineNode[],
  steps: readonly WorkStep[],
  /** They are the last of their turn. */
  atEnd: boolean,
  /** Between two steps, the agent thinks. */
  thinks: boolean,
): LiveStep | null {
  const latest = steps.at(-1);
  if (latest === undefined) return null;
  const thought = atEnd ? lastThought(steps) : null;
  const unfinished = steps.filter(
    (step) =>
      step.entry.toolLifecycleStatus === 'inProgress' &&
      // A thought that something came after is over, whatever its item says.
      (!isThought(step) || (atEnd && step === latest)),
  );
  const running = unfinished.filter((step) => !stepWaits(step));
  const runs = running.findLast((step) => !isThought(step));
  if (runs !== undefined) return { doing: 'running', step: runs, thought, running, since: null };
  const waits = unfinished.findLast(stepWaits);
  if (waits !== undefined) return { doing: 'waiting', step: waits, thought, running, since: null };
  const live = { doing: 'thinking', thought, running } as const;
  const thinking = running.at(-1);
  if (thinking !== undefined) {
    return { ...live, step: thinking, since: stepRunsSince(thinking) };
  }
  if (!thinks) return null;
  const since = nodes.reduce((last, node) => Math.max(last, node.endedAt), 0);
  if (succeeded(latest)) return { ...live, step: latest, since };
  return latest.entry.toolLifecycleStatus !== 'declined' &&
    workEntryDisplayIndicatesToolFailure(latest.entry)
    ? { ...live, step: null, since }
    : null;
}

/** What a part of a thread is drawn from, beside its rows. */
interface PartInput {
  readonly rows: readonly TimelineRow[];
  readonly live: boolean;
  readonly visibility: ToolCallVisibility;
  readonly openFolds: ReadonlySet<string>;
  readonly keptOpen: ReadonlySet<string>;
  readonly drawsApps: boolean;
  readonly drawsSandboxLinks: boolean;
  readonly latestRunId: RunId | null;
  /** The turn under way, for the part it is in. */
  readonly turn: ActiveTurn | null;
  readonly runs: ReadonlyMap<string, OrchestrationV2Run>;
  readonly attempts: readonly OrchestrationV2RunAttempt[];
  readonly executionNodes: ReadonlyMap<string, OrchestrationV2ExecutionNode>;
  readonly requests: Requests;
  /** The runs a usage limit stopped, whether or not a row says so. */
  readonly limitedRuns: ReadonlySet<string>;
}

/** The entries of one part of a thread, which shares no run with any other. */
function partEntries(input: PartInput): readonly TimelineEntry[] {
  const { live, visibility, openFolds, keptOpen, turn, runs, requests } = input;
  const everyNode = timelineNodes(input.rows, {
    drawsApps: input.drawsApps,
    drawsSandboxLinks: input.drawsSandboxLinks,
    runs: runs.values(),
    requests,
    attemptOf: attemptReader(input.attempts, input.executionNodes),
  });
  const nodes = withoutDelegations(shownNodes(everyNode, visibility, turn));

  const active = activeRunIds(nodes, turn);
  // Something the turn under way waits on the person for; an older turn's holds up nothing.
  const asked = nodes.some(
    (node) =>
      (node.item.runId === null || active.has(node.item.runId)) && isWaitingRequest(node, requests),
  );
  const failed = failedRunIds(nodes, runs.values());
  const itemized = itemizedRunIds(nodes, failed, input.limitedRuns);
  const liveSubagents = liveSubagentKeys(nodes);
  const retained = retainedAnswerKeys(nodes);
  const foldsTurns = visibility !== 'zen';
  const turns = foldsTurns
    ? turnFolds({
        nodes,
        runs,
        latestRunId: input.latestRunId,
        unfolded: new Set([
          ...active,
          ...failed,
          // A record cut off in the middle of a turn: nobody knows how it ended.
          ...[...runs.values()].flatMap((run) =>
            ACTIVE_RUN.has(run.status) ? [String(run.id)] : [],
          ),
        ]),
        liveSubagents,
        retained,
      })
    : new Map<string, TurnFold>();
  const attempts = attemptFolds(nodes, failed, liveSubagents, retained);

  const keptIn = (fold: TurnFold) => [...keptOpen].filter((row) => fold.hidden.has(row));
  const opened = (fold: TurnFold) => openFolds.has(fold.id) || keptIn(fold).length > 0;
  const hiddenBy = (folds: ReadonlyMap<string, TurnFold>): ReadonlySet<string> =>
    new Set([...folds.values()].flatMap((fold) => (opened(fold) ? [] : [...fold.hidden])));
  const hiddenByTurn = hiddenBy(turns);
  const hiddenByAttempt = hiddenBy(attempts);
  const hidden = (node: TimelineNode) =>
    hiddenByTurn.has(node.key) || hiddenByAttempt.has(node.key);
  /** Whether a fold's line is drawn right before `node`, so nothing before it joins it. */
  const startsFold = (node: TimelineNode) => turns.has(node.key) || attempts.has(node.key);

  const finals = finalAnswerKeys(nodes);
  const entries: TimelineEntry[] = [];
  const headerIndex = turn === null ? -1 : lastResponseIndex(nodes) + 1;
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
    if (visible.length === 0) return;
    const { runId } = first.item;
    const inTurn = turn !== null && runId !== null && active.has(runId);
    const liveStep = inTurn
      ? liveStepOf(steps, visible, atEnd, atEnd && !asked && !turn.ended)
      : null;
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

  const itemEntry = (node: TimelineNode): ItemEntry => ({
    kind: 'item',
    key: node.key,
    item: node.item,
    source: node.step.source,
    ...(finals.has(node.key) && !active.has(node.item.runId ?? '') ? { endsTurn: true } : {}),
  });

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
        open: opened(turnFold),
        kept: keptIn(turnFold),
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
        open: opened(attemptFold),
        kept: keptIn(attemptFold),
      });
    }
    if (hiddenByAttempt.has(node.key)) continue;

    if (node.kind === 'step') {
      const steps = [node];
      /** The cards of requests that stand between these steps: drawn after them. */
      const cards: TimelineNode[] = [];
      let passed: TimelineNode[] = [];
      const lone = node.item.runId !== null && itemized.has(node.item.runId);
      const goesWith = (next: TimelineNode) =>
        !hidden(next) &&
        !startsFold(next) &&
        next.item.runId === node.item.runId &&
        next.attempt?.id === node.attempt?.id;
      while (!lone) {
        const next = nodes[index + passed.length + 1];
        if (next === undefined || !goesWith(next)) break;
        if (next.kind === 'step') {
          steps.push(next);
          cards.push(...passed);
          index += passed.length + 1;
          passed = [];
        } else if (next.about === true) {
          passed.push(next);
        } else {
          break;
        }
      }
      work(steps, index + passed.length === nodes.length - 1);
      for (const card of cards) entries.push(itemEntry(card));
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
      const alive = live ? steps.filter((step) => isLiveSubagentTurnItem(step.item)) : [];
      const running = alive.filter((step) => !stepWaits(step));
      const last = running.at(-1) ?? alive.at(-1);
      entries.push({
        kind: 'work',
        key: `work:${node.key}`,
        steps: sameList(steps),
        subagents: true,
        live:
          last === undefined
            ? null
            : {
                doing: running.length === 0 ? 'waiting' : 'running',
                step: last,
                thought: null,
                running,
                since: null,
              },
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
    entries.push(itemEntry(node));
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

/** A stretch of rows from where a turn starts to where the next does. */
interface Block {
  readonly rows: readonly TimelineRow[];
  readonly runs: ReadonlySet<string>;
  /** The requests it holds, by their ids. */
  readonly requests: readonly string[];
}

/** Blocks that share their runs, with what was drawn of them. */
interface Part {
  readonly blocks: readonly Block[];
  /** All it was drawn from: what it is drawn from again is compared with it, one by one. */
  readonly facts: readonly unknown[];
  readonly entries: readonly TimelineEntry[];
}

function makeBlock(rows: readonly TimelineRow[]): Block {
  const runs = new Set<string>();
  const requests: string[] = [];
  for (const { item } of rows) {
    if (item.runId !== null) runs.add(item.runId);
    if (item.type === 'approval_request' || item.type === 'user_input_request') {
      requests.push(item.requestId);
    }
  }
  return { rows, runs, requests };
}

/** The blocks of `rows`, each the same object as before while its items are the same. */
function blocksOf(
  rows: readonly TimelineRow[],
  before: ReadonlyMap<string, Block>,
): readonly Block[] {
  const blocks: Block[] = [];
  let start = 0;
  const close = (end: number) => {
    const kept = before.get(rows[start]?.key ?? '');
    let same = kept !== undefined && kept.rows.length === end - start;
    for (let index = start; same && index < end; index += 1) {
      same = kept?.rows[index - start]?.item === rows[index]?.item;
    }
    blocks.push(same && kept !== undefined ? kept : makeBlock(rows.slice(start, end)));
    start = end;
  };
  for (let index = 1; index < rows.length; index += 1) {
    const item = rows[index]?.item;
    if (item !== undefined && itemStartsResponse(item)) close(index);
  }
  if (rows.length > 0) close(rows.length);
  return blocks;
}

/**
 * The blocks in parts that share no run, so each can be drawn by itself: a run whose items stand on
 * both sides of a later message joins the blocks between, and the turn under way joins all from
 * where it starts to the end.
 */
function partsOf(
  blocks: readonly Block[],
  turn: ActiveTurn | null,
): ReadonlyArray<readonly Block[]> {
  const last = new Map<string, number>();
  for (const [index, block] of blocks.entries()) for (const run of block.runs) last.set(run, index);
  if (turn !== null && last.has(turn.runId)) last.set(turn.runId, blocks.length - 1);
  const parts: Block[][] = [];
  let until = -1;
  for (const [index, block] of blocks.entries()) {
    if (index > until) parts.push([]);
    parts.at(-1)?.push(block);
    for (const run of block.runs) until = Math.max(until, last.get(run) ?? index);
    until = Math.max(until, index);
  }
  return parts.length === 0 ? [[]] : parts;
}

const sameAll = (one: readonly unknown[], other: readonly unknown[]): boolean =>
  one.length === other.length && one.every((each, index) => Object.is(each, other[index]));

const sameStep = (one: LiveStep | null, other: LiveStep | null): boolean =>
  one === other ||
  (one !== null &&
    other !== null &&
    one.doing === other.doing &&
    one.step === other.step &&
    one.thought === other.thought &&
    one.since === other.since &&
    sameAll(one.running, other.running));

/** Whether two entries of one key draw the same. */
function sameEntry(one: TimelineEntry, other: TimelineEntry): boolean {
  switch (one.kind) {
    case 'item':
      return other.kind === 'item' && one.item === other.item && one.endsTurn === other.endsTurn;
    case 'work':
      return (
        other.kind === 'work' &&
        one.steps === other.steps &&
        one.images === other.images &&
        sameStep(one.live, other.live)
      );
    case 'mcp_sign_in_group':
      return other.kind === one.kind && sameAll(one.items, other.items);
    case 'working':
      return other.kind === 'working' && one.startedAt === other.startedAt;
    case 'thinking':
      return other.kind === 'thinking' && one.label === other.label;
    default:
      return (
        other.kind === one.kind &&
        one.label === other.label &&
        one.open === other.open &&
        sameAll(one.kept, other.kept)
      );
  }
}

const executionNodeMaps = new WeakMap<
  readonly OrchestrationV2ExecutionNode[],
  ReadonlyMap<string, OrchestrationV2ExecutionNode>
>();

function executionNodesOf(
  nodes: readonly OrchestrationV2ExecutionNode[],
): ReadonlyMap<string, OrchestrationV2ExecutionNode> {
  const kept = executionNodeMaps.get(nodes);
  if (kept !== undefined) return kept;
  const made = new Map(nodes.map((node) => [String(node.id), node] as const));
  executionNodeMaps.set(nodes, made);
  return made;
}

/**
 * Reads a thread's entries again and again as it changes: what it drew of a part of the thread is
 * kept while nothing in it changed (a finished turn, mostly), and an entry that draws what it drew
 * is the same object, so its view is not drawn again.
 */
/**
 * The turn under way, if any: none while its run waits on a worktree the setup card says, which
 * has not started.
 */
function turnUnderWay(
  projection: OrchestrationV2ThreadProjection,
  hideWorktreeSetup: boolean,
): ActiveTurn | null {
  const turn = activeTurnOf(projection);
  if (turn === null || !hideWorktreeSetup) return turn;
  const run = projection.runs.find((candidate) => candidate.id === turn.runId);
  return run?.status === 'preparing' && run.startedAt === null ? null : turn;
}

export function makeTimelineEntries(): (input: TimelineEntriesInput) => readonly TimelineEntry[] {
  let blocks: ReadonlyMap<string, Block> = new Map();
  let parts: readonly Part[] = [];
  let entries: readonly TimelineEntry[] = [];

  return (input) => {
    const {
      projection,
      rows,
      live,
      visibility = 'showAll',
      openFolds = NO_FOLDS,
      keptOpen = NO_FOLDS,
      drawsApps = false,
      drawsSandboxLinks = false,
      hideWorktreeSetup = false,
    } = input;
    const turn = live ? turnUnderWay(projection, hideWorktreeSetup) : null;
    const latestRunId = deriveLatestThreadRun(projection)?.runId ?? null;
    const runs = new Map(projection.runs.map((run) => [String(run.id), run] as const));
    const requests = new Map<string, OrchestrationV2RuntimeRequest>(
      projection.runtimeRequests.map((request) => [String(request.id), request]),
    );
    const attempts = new Map<string, OrchestrationV2RunAttempt[]>();
    for (const attempt of projection.attempts) {
      const own = attempts.get(attempt.runId);
      if (own === undefined) attempts.set(attempt.runId, [attempt]);
      else own.push(attempt);
    }

    // Read from the thread: while the composer's strip says it, no row does.
    const limitedRuns = new Set(
      projection.visibleTurnItems.flatMap(({ item }) =>
        item.type === 'error' && item.failure.class === 'usage_limit' && item.runId !== null
          ? [String(item.runId)]
          : [],
      ),
    );

    const cut = blocksOf(rows, blocks);
    blocks = new Map(cut.map((block) => [block.rows[0]?.key ?? '', block] as const));
    const before = new Map(
      parts.map((part) => [part.blocks[0]?.rows[0]?.key ?? '', part] as const),
    );
    const groups = partsOf(cut, turn);
    let drawnBefore: ReadonlyMap<string, TimelineEntry> | null = null;
    const drawn = groups.map((own, index): Part => {
      const kept = before.get(own[0]?.rows[0]?.key ?? '');
      const ownRuns = [...new Set(own.flatMap((block) => [...block.runs]))];
      const under = index === groups.length - 1 ? turn : null;
      const facts: readonly unknown[] = [
        live,
        visibility,
        openFolds,
        keptOpen,
        drawsApps,
        drawsSandboxLinks,
        // Which run is the latest matters to the part that holds it.
        latestRunId === null || ownRuns.includes(latestRunId) ? latestRunId : 'another',
        ownRuns.filter((run) => limitedRuns.has(run)).join(' '),
        under?.runId,
        under?.startedAt,
        under?.ended,
        under?.startingLabel,
        // While a turn runs, what its items hang from may come after them.
        under === null ? null : projection.nodes,
        ...ownRuns.map((run) => runs.get(run)),
        ...ownRuns.flatMap((run) => attempts.get(run) ?? []),
        ...own.flatMap((block) => block.requests.map((request) => requests.get(request))),
      ];
      if (kept !== undefined && sameAll(kept.blocks, own) && sameAll(kept.facts, facts)) {
        return kept;
      }
      const ids = new Set<string>(ownRuns);
      if (under !== null) ids.add(under.runId);
      const partRuns = new Map<string, OrchestrationV2Run>();
      for (const id of ids) {
        const run = runs.get(id);
        if (run !== undefined) partRuns.set(id, run);
      }
      const made = partEntries({
        rows: own.length === 1 && own[0] !== undefined ? own[0].rows : own.flatMap((b) => b.rows),
        live,
        visibility,
        openFolds,
        keptOpen,
        drawsApps,
        drawsSandboxLinks,
        latestRunId,
        turn: under,
        runs: partRuns,
        attempts: [...ids].flatMap((id) => attempts.get(id) ?? []),
        executionNodes: executionNodesOf(projection.nodes),
        requests,
        limitedRuns,
      });
      drawnBefore ??= new Map(entries.map((entry) => [entry.key, entry] as const));
      const seen = drawnBefore;
      return {
        blocks: own,
        facts,
        entries: made.map((entry) => {
          const was = seen.get(entry.key);
          return was !== undefined && sameEntry(was, entry) ? was : entry;
        }),
      };
    });
    const unchanged = drawn.length === parts.length && sameAll(drawn, parts);
    parts = drawn;
    if (unchanged) return entries;
    const next = drawn.flatMap((part) => part.entries);
    if (!sameAll(next, entries)) entries = next;
    return entries;
  };
}

/** A thread's entries, read once. */
export const timelineEntries = (input: TimelineEntriesInput): readonly TimelineEntry[] =>
  makeTimelineEntries()(input);
