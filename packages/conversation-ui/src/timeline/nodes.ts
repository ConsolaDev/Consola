/**
 * What each of a timeline's rows is to the work log (`entries.ts`): a message, a step an agent
 * took, a subagent, or a card of its own. Pure, and read once per item, since every row is read
 * again on each change of a thread.
 */
import type {
  OrchestrationV2RunAttempt,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import { sandboxLinkPortOf } from '@consola/conversation/sandboxLink';
import { turnItemTimes, workLogEntryOf } from '@consola/conversation-client/work-log/entry';
import type { WorkLogEntry } from '@consola/conversation-client/work-log/entry';
import { workEntryDisplayIndicatesToolFailure } from '@consola/conversation-client/work-log/presentation';
import { resolveConsolaMcpToolDefinition } from '@consola/harness-core/shared/consolaMcpToolPresentation';
import {
  compactDynamicToolOutput,
  mcpAppFromToolItem,
} from '@consola/harness-core/shared/toolOutput';

import type { TurnItemRef } from '../items/itemSource.ts';
import type { TimelineRow } from './rows.ts';

/** One step of the work log: what its row draws, the same object while its item is unchanged. */
export interface WorkStep {
  readonly key: string;
  readonly item: OrchestrationV2TurnItem;
  readonly source: TurnItemRef;
  readonly entry: WorkLogEntry;
  /** How a request to the person ended, for a step that is one. */
  readonly answer?: RequestAnswer | undefined;
}

/**
 * How a request ended. Approved and Declined are the person's own recorded decision, never read
 * from how the item ended: some harnesses end a refused request as completed too. Answered is an
 * answer with no decision kept beside it, and Closed is none at all.
 */
export type RequestAnswer = 'Approved' | 'Declined' | 'Answered' | 'Closed';

export type TimelineNodeKind =
  /** A message someone sent. */
  | 'user'
  | 'assistant'
  /** Something the agent did, which joins its neighbours in a group. */
  | 'step'
  /** A line of the work log that never joins a group: a to-do list. */
  | 'line'
  | 'subagent'
  | 'compaction'
  /** An item with a view of its own, which never joins a group. */
  | 'card';

export interface TimelineNode {
  readonly kind: TimelineNodeKind;
  readonly key: string;
  readonly item: OrchestrationV2TurnItem;
  readonly step: WorkStep;
  readonly startedAt: number;
  /** When it was over, as far as its item says. */
  readonly endedAt: number;
  readonly attempt: OrchestrationV2RunAttempt | undefined;
  /** It belongs to its turn's fold, hidden by it or not. */
  readonly member: boolean;
  /** Whether a finished turn's fold may hide it. */
  readonly foldable: boolean;
}

interface ItemFacts {
  readonly step: WorkStep;
  readonly startedAt: number;
  readonly endedAt: number;
  /** Its output names an MCP app. */
  readonly app: boolean;
  /** It is Consola's sandbox link tool, and a link was made. */
  readonly link: boolean;
}

const factsByItem = new WeakMap<OrchestrationV2TurnItem, ItemFacts>();

type Request = OrchestrationV2RuntimeRequest;
type Requests = ReadonlyMap<string, Request>;
const NO_REQUESTS: Requests = new Map();

const ALLOWS: ReadonlySet<string> = new Set(['accept', 'acceptForSession', 'acceptAlways']);
const REFUSES: ReadonlySet<string> = new Set(['decline', 'cancel']);

/** How `item` ended, when it is a request: by the decision kept of it, else by its own status. */
function answerOf(item: OrchestrationV2TurnItem, requests: Requests): RequestAnswer | undefined {
  if (item.type !== 'approval_request' && item.type !== 'user_input_request') return undefined;
  const decision = requests.get(item.requestId)?.decision;
  if (item.type === 'approval_request' && decision !== undefined) {
    if (REFUSES.has(decision)) return 'Declined';
    // A decision this build does not know may allow or refuse: it is only an answer.
    return ALLOWS.has(decision) ? 'Approved' : 'Answered';
  }
  return item.status === 'completed' ? 'Answered' : 'Closed';
}

function factsOf(row: TimelineRow, requests: Requests = NO_REQUESTS): ItemFacts {
  const { item } = row;
  const answer = answerOf(item, requests);
  const kept = factsByItem.get(item);
  if (kept !== undefined && kept.step.key === row.key && kept.step.answer === answer) return kept;
  const times = turnItemTimes(item);
  const tool = item.type === 'dynamic_tool' ? item : undefined;
  const facts: ItemFacts = {
    step: {
      key: row.key,
      item,
      source: row.source,
      entry: workLogEntryOf(item),
      ...(answer === undefined ? {} : { answer }),
    },
    startedAt: times.startedAt,
    endedAt: times.updatedAt,
    app: tool !== undefined && mcpAppFromToolItem(tool) !== undefined,
    link: tool !== undefined && tool.status !== 'failed' && sandboxLinkPortOf(tool) !== null,
  };
  factsByItem.set(item, facts);
  return facts;
}

/** A step of `item` alone, for a view that draws it outside a timeline. */
export function stepOf(item: OrchestrationV2TurnItem): WorkStep {
  const source: TurnItemRef = { threadId: item.threadId, itemId: item.id };
  return factsOf({ key: `${item.threadId}/${item.id}`, item, source }).step;
}

const WAITING = new Set<OrchestrationV2TurnItem['status']>(['pending', 'waiting', 'running']);

/** Whether an item asks the person for something they have not answered yet. */
function asksThePerson(item: OrchestrationV2TurnItem, closed: ReadonlySet<string>): boolean {
  if (item.type !== 'approval_request' && item.type !== 'user_input_request') return false;
  if (!WAITING.has(item.status) || closed.has(item.requestId)) return false;
  return item.type === 'approval_request' || item.questionAnswer === undefined;
}

/** The thread's requests, by their ids. */
const requestsOf = (projection: OrchestrationV2ThreadProjection): Requests =>
  new Map(projection.runtimeRequests.map((request) => [String(request.id), request] as const));

/** Requests that were answered, or that nobody waits on any more. */
export function closedRequestIds(projection: OrchestrationV2ThreadProjection): ReadonlySet<string> {
  return new Set(
    projection.runtimeRequests.flatMap((request) =>
      request.status === 'pending' ? [] : [String(request.id)],
    ),
  );
}

/** The items an attempt made, by the node each hangs from. */
function attemptReader(projection: OrchestrationV2ThreadProjection) {
  if (projection.attempts.length === 0) return () => undefined;
  const byRoot = new Map(
    projection.attempts.map((attempt) => [String(attempt.rootNodeId), attempt] as const),
  );
  const nodes = new Map(projection.nodes.map((node) => [String(node.id), node] as const));
  return (item: OrchestrationV2TurnItem): OrchestrationV2RunAttempt | undefined => {
    if (item.nodeId === null || item.runId === null) return undefined;
    const seen = new Set<string>();
    let id: string | null = item.nodeId;
    while (id !== null && !seen.has(id)) {
      seen.add(id);
      const own = byRoot.get(id);
      if (own?.runId === item.runId) return own;
      const node = nodes.get(id);
      if (node === undefined) return undefined;
      const root = byRoot.get(node.rootNodeId);
      if (root?.runId === item.runId) return root;
      id = node.parentNodeId;
    }
    return undefined;
  };
}

/** What the timeline draws with a view of its own, so never as a step. */
export interface NodeOptions {
  /** The embedding app draws MCP apps. */
  readonly drawsApps: boolean;
  /** The embedding app draws Consola's sandbox link card. */
  readonly drawsSandboxLinks: boolean;
}

interface Classified {
  readonly kind: TimelineNodeKind;
  /** It counts towards its turn's fold. */
  readonly member: boolean;
  readonly foldable: boolean;
}

const CARD: Classified = { kind: 'card', member: false, foldable: false };
/** A card that stays when its turn folds, and is counted in how long the turn took. */
const KEPT: Classified = { kind: 'card', member: true, foldable: false };
const STEP: Classified = { kind: 'step', member: true, foldable: true };

function classify(
  row: TimelineRow,
  facts: ItemFacts,
  closed: ReadonlySet<string>,
  options: NodeOptions,
): Classified {
  const { item } = row;
  switch (item.type) {
    case 'user_message':
      return { kind: 'user', member: false, foldable: false };
    case 'assistant_message':
      return { kind: 'assistant', member: true, foldable: true };
    case 'subagent':
      return { kind: 'subagent', member: true, foldable: true };
    case 'compaction':
      return { kind: 'compaction', member: true, foldable: true };
    case 'todo_list':
      return { kind: 'line', member: true, foldable: true };
    case 'command_execution':
    case 'file_change':
    case 'file_search':
    case 'web_search':
    case 'reasoning':
      return STEP;
    case 'dynamic_tool':
      return (facts.app && options.drawsApps) || (facts.link && options.drawsSandboxLinks)
        ? CARD
        : STEP;
    case 'approval_request':
      return asksThePerson(item, closed) ? KEPT : STEP;
    case 'user_input_request':
      return item.questionAnswer !== undefined || asksThePerson(item, closed) ? KEPT : STEP;
    case 'error':
    case 'notification':
    case 'fork':
    case 'thread_created':
    case 'secret_request':
    case 'link_request':
    case 'feedback_request':
      return KEPT;
    default:
      // A plan, a notice, a handoff, a checkpoint, a stop, or a kind this build does not know.
      return CARD;
  }
}

/**
 * Rows the list draws nothing of: a stop that was asked for, once the turn says it stopped (or
 * ended), and a checkpoint of no files.
 */
function drawsNothing(row: TimelineRow, stopped: ReadonlySet<string>): boolean {
  const { item } = row;
  if (item.type === 'run_interrupt_request') {
    return item.runId !== null && stopped.has(item.runId);
  }
  return (
    item.type === 'checkpoint' &&
    item.files.length === 0 &&
    (item.filesTotal?.count ?? 0) === 0 &&
    item.filesOmitted !== true
  );
}

const ENDED_RUN = new Set(['completed', 'interrupted', 'failed', 'cancelled', 'rolled_back']);

export function timelineNodes(
  projection: OrchestrationV2ThreadProjection,
  rows: readonly TimelineRow[],
  options: NodeOptions,
): readonly TimelineNode[] {
  const closed = closedRequestIds(projection);
  const requests = requestsOf(projection);
  const attemptOf = attemptReader(projection);
  const stopped = new Set<string>(
    projection.runs.flatMap((run) => (ENDED_RUN.has(run.status) ? [String(run.id)] : [])),
  );
  for (const { item } of rows) {
    if (item.type === 'run_interrupt_result' && item.runId !== null) stopped.add(item.runId);
  }
  const nodes: TimelineNode[] = [];
  for (const row of rows) {
    if (drawsNothing(row, stopped)) continue;
    const facts = factsOf(row, requests);
    const { kind, member, foldable } = classify(row, facts, closed, options);
    nodes.push({
      kind,
      key: row.key,
      item: row.item,
      step: facts.step,
      startedAt: facts.startedAt,
      endedAt: facts.endedAt,
      attempt: attemptOf(row.item),
      member,
      foldable,
    });
  }
  return nodes;
}

/** Whether a node still asks the person for something. */
export const isWaitingRequest = (node: TimelineNode, closed: ReadonlySet<string>): boolean =>
  asksThePerson(node.item, closed);

/** A message sent into a turn under way, which is not where a turn starts. */
export function isSteer(node: TimelineNode): boolean {
  return (
    node.item.type === 'user_message' &&
    (node.item.inputIntent === 'steer' || node.item.inputIntent === 'promoted_queued_to_steer')
  );
}

/** Where a turn starts: a message that is no steer, or a notification that woke the agent. */
export function startsResponse(node: TimelineNode): boolean {
  return (node.kind === 'user' && !isSteer(node)) || node.item.type === 'notification';
}

/**
 * Without the calls that only started a subagent, where that subagent has a row of its own (its id
 * is in the call's answer). A failed call keeps its row.
 */
export function withoutDelegations(nodes: readonly TimelineNode[]): readonly TimelineNode[] {
  const children = new Map<string, Set<string>>();
  for (const { item } of nodes) {
    if (item.type !== 'subagent' || item.origin !== 'app_owned' || item.runId === null) continue;
    const ids = children.get(item.runId) ?? new Set<string>();
    ids.add(item.subagentId);
    children.set(item.runId, ids);
  }
  if (children.size === 0) return nodes;
  return nodes.filter(({ item, step }) => {
    if (item.type !== 'dynamic_tool' || item.runId === null) return true;
    if (item.status !== 'running' && item.status !== 'completed') return true;
    if (resolveConsolaMcpToolDefinition(item.toolName)?.summaryAction !== 'delegate') return true;
    if (workEntryDisplayIndicatesToolFailure(step.entry)) return true;
    const output = compactDynamicToolOutput(item.output);
    return (
      output === undefined ||
      output.isError === true ||
      output.taskId === undefined ||
      children.get(item.runId)?.has(output.taskId) !== true
    );
  });
}
