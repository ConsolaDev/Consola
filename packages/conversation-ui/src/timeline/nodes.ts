/**
 * What each of a timeline's rows is to the work log (`entries.ts`): a message, a step an agent
 * took, a subagent, or a card of its own. Pure, and read once per item, since every row is read
 * again on each change of a thread.
 */
import type {
  OrchestrationV2Run,
  OrchestrationV2RunAttempt,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import { sandboxLinkPortOf } from '@consola/conversation/sandboxLink';
import { turnItemTimes, workLogEntryOf } from '@consola/conversation-client/work-log/entry';
import type { WorkLogEntry } from '@consola/conversation-client/work-log/entry';
import type { LogNode, LogNodeKind } from '@consola/conversation-client/work-log/turn-folds';
import { mcpAppFromToolItem } from '@consola/harness-core/shared/toolOutput';

import type { TurnItemRef } from '../items/itemSource.ts';
import { isWorktreePreparation } from '../items/worktreePreparation.ts';
import type { TimelineRow } from './rows.ts';

/** One step of the work log: what its row draws, the same object while its item is unchanged. */
export interface WorkStep {
  readonly key: string;
  readonly item: OrchestrationV2TurnItem;
  readonly source: TurnItemRef;
  readonly entry: WorkLogEntry;
  /** How a request to the person ended, for a step that is one. */
  readonly answer?: RequestAnswer | undefined;
  /** What the person was asked about this step, and what they answered. */
  readonly request?: StepRequest | undefined;
}

/** The requests about one step, as far as its own line says them. */
export interface StepRequest {
  /**
   * `waiting` is for the person. `allowed` and `refused` are their recorded decision, the last one
   * where they were asked more than once. `over` is an end with no decision this build knows.
   */
  readonly state: 'waiting' | 'allowed' | 'refused' | 'over';
  /** What it waits for. */
  readonly asks: 'approval' | 'answer';
  /** When the last of them was answered, in epoch milliseconds: the step started to run then. */
  readonly answeredAt: number | null;
  /** The person allowed it at least once, so it may have done something even if later refused. */
  readonly ran: boolean;
}

/**
 * How a request ended. Approved and Declined are the person's own recorded decision, never read
 * from how the item ended: some harnesses end a refused request as completed too. Answered is an
 * answer with no decision kept beside it, and Closed is none at all.
 */
export type RequestAnswer = 'Approved' | 'Declined' | 'Answered' | 'Closed';

/** One row, as the rules of a timeline read it (`work-log/turn-folds`), with the step it draws. */
export interface TimelineNode extends LogNode {
  readonly step: WorkStep;
  /** It is the card of a request that waits, about a step of this timeline. */
  readonly about?: true | undefined;
}

interface ItemFacts {
  readonly step: WorkStep;
  readonly startedAt: number;
  readonly endedAt: number;
  /** Its output names an MCP app. */
  readonly app: boolean;
  /** It is Consola's sandbox link tool, and a link was made. */
  readonly link: boolean;
  /** What a request about it names it by, where that is certain (`nativeKey`). */
  readonly native: string | null;
}

const factsByItem = new WeakMap<OrchestrationV2TurnItem, ItemFacts>();

type Request = OrchestrationV2RuntimeRequest;
/** The thread's requests, by their ids. */
export type Requests = ReadonlyMap<string, Request>;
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

/**
 * The item of the harness's own that `item` is, within its thread and run. A request and the step
 * it is about name the same one. Null where the harness is not certain, or no run is known.
 */
function nativeKey({
  threadId,
  runId,
  nativeItemRef: ref,
}: OrchestrationV2TurnItem): string | null {
  if (ref?.strength !== 'strong' || ref.nativeId === null || runId === null) return null;
  return JSON.stringify([threadId, runId, ref.driver, ref.nativeId]);
}

const isRequestItem = ({ type }: OrchestrationV2TurnItem): boolean =>
  type === 'approval_request' || type === 'user_input_request';

/** What one request says of its step. */
function requestOf(item: OrchestrationV2TurnItem, requests: Requests): StepRequest {
  const asks = item.type === 'approval_request' ? 'approval' : 'answer';
  if (asksThePerson(item, requests)) {
    return { state: 'waiting', asks, answeredAt: null, ran: false };
  }
  const answer = answerOf(item, requests);
  const answered =
    item.type === 'approval_request' || item.type === 'user_input_request'
      ? requests.get(item.requestId)?.resolvedAt
      : undefined;
  const { completedAt, updatedAt } = turnItemTimes(item);
  return {
    state: answer === 'Approved' ? 'allowed' : answer === 'Declined' ? 'refused' : 'over',
    asks,
    answeredAt: answered?.epochMilliseconds ?? completedAt ?? updatedAt,
    ran: answer === 'Approved',
  };
}

/** Two requests about one step, the later one second. */
function bothRequests(one: StepRequest, other: StepRequest): StepRequest {
  const waits = one.state === 'waiting' ? one : other.state === 'waiting' ? other : null;
  const last = other.state === 'over' ? one : other;
  return {
    state: (waits ?? last).state,
    asks: (waits ?? last).asks,
    answeredAt:
      one.answeredAt === null || other.answeredAt === null
        ? (one.answeredAt ?? other.answeredAt)
        : Math.max(one.answeredAt, other.answeredAt),
    ran: one.ran || other.ran,
  };
}

const sameRequest = (one: StepRequest | undefined, other: StepRequest | undefined): boolean =>
  one === other ||
  (one !== undefined &&
    other !== undefined &&
    one.state === other.state &&
    one.asks === other.asks &&
    one.answeredAt === other.answeredAt &&
    one.ran === other.ran);

function factsOf(
  row: TimelineRow,
  requests: Requests = NO_REQUESTS,
  request?: StepRequest,
): ItemFacts {
  const { item } = row;
  const answer = answerOf(item, requests);
  const kept = factsByItem.get(item);
  if (
    kept !== undefined &&
    kept.step.key === row.key &&
    kept.step.answer === answer &&
    sameRequest(kept.step.request, request)
  ) {
    return kept;
  }
  const times = turnItemTimes(item);
  const entry = workLogEntryOf(item);
  const tool = item.type === 'dynamic_tool' ? item : undefined;
  const facts: ItemFacts = {
    step: {
      key: row.key,
      item,
      source: row.source,
      // What the person refused is declined, however its harness ended it.
      entry: request?.state === 'refused' ? { ...entry, toolLifecycleStatus: 'declined' } : entry,
      ...(answer === undefined ? {} : { answer }),
      ...(request === undefined ? {} : { request }),
    },
    startedAt: times.startedAt,
    endedAt: times.updatedAt,
    app: tool !== undefined && mcpAppFromToolItem(tool) !== undefined,
    link: tool !== undefined && tool.status !== 'failed' && sandboxLinkPortOf(tool) !== null,
    native: nativeKey(item),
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
function asksThePerson(item: OrchestrationV2TurnItem, requests: Requests): boolean {
  if (item.type !== 'approval_request' && item.type !== 'user_input_request') return false;
  if (!WAITING.has(item.status)) return false;
  // One the thread does not list yet is the agent's live one.
  const request = requests.get(item.requestId);
  if (request !== undefined && request.status !== 'pending') return false;
  return item.type === 'approval_request' || item.questionAnswer === undefined;
}

/** What the timeline draws with a view of its own, so never as a step. */
export interface NodeOptions {
  /** The embedding app draws MCP apps. */
  readonly drawsApps: boolean;
  /** The embedding app draws Consola's sandbox link card. */
  readonly drawsSandboxLinks: boolean;
}

interface Classified {
  readonly kind: LogNodeKind;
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
  requests: Requests,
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
      // The host's wait for a worktree is recorded as a command, though none ran: its own quiet
      // line (`items/worktreePreparation.ts`), never a step of the log.
      return isWorktreePreparation(item) ? CARD : STEP;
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
      return asksThePerson(item, requests) ? KEPT : STEP;
    case 'user_input_request':
      return item.questionAnswer !== undefined || asksThePerson(item, requests) ? KEPT : STEP;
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

/** The steps a request can be about: those drawn as steps, by the harness's own name for them. */
function stepKeys(
  rows: readonly TimelineRow[],
  requests: Requests,
  options: NodeOptions,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const row of rows) {
    if (isRequestItem(row.item) || row.item.type === 'reasoning') continue;
    // What is asked about a step does not change what the step is drawn as.
    const facts = factsByItem.get(row.item) ?? factsOf(row, requests);
    if (facts.native === null) continue;
    const { kind } = classify(row, facts, requests, options);
    if (kind === 'step' || kind === 'subagent') keys.add(facts.native);
  }
  return keys;
}

interface JoinedRequests {
  /** What was asked about each step, by the harness's own name for it. */
  readonly byStep: ReadonlyMap<string, StepRequest>;
  /** The requests those are, by the keys of their rows. */
  readonly rows: ReadonlySet<string>;
}

const NONE_JOINED: JoinedRequests = { byStep: new Map(), rows: new Set() };

/**
 * Which requests are about a step of `rows`: those that name the same item of the harness's own.
 * Never by their words, which two steps can share.
 */
function joinedRequests(
  rows: readonly TimelineRow[],
  requests: Requests,
  options: NodeOptions,
): JoinedRequests {
  const asked = rows.flatMap((row) => {
    if (!isRequestItem(row.item)) return [];
    const key = nativeKey(row.item);
    return key === null ? [] : [{ row, key }];
  });
  if (asked.length === 0) return NONE_JOINED;
  const steps = stepKeys(rows, requests, options);
  const byStep = new Map<string, StepRequest>();
  const joined = new Set<string>();
  for (const { row, key } of asked) {
    if (!steps.has(key)) continue;
    joined.add(row.key);
    const request = requestOf(row.item, requests);
    const before = byStep.get(key);
    byStep.set(key, before === undefined ? request : bothRequests(before, request));
  }
  return { byStep, rows: joined };
}

const ENDED_RUN = new Set(['completed', 'interrupted', 'failed', 'cancelled', 'rolled_back']);

/** What the nodes of some rows are read from, beside the rows. */
export interface NodeSource extends NodeOptions {
  readonly runs: Iterable<Pick<OrchestrationV2Run, 'id' | 'status'>>;
  readonly requests: Requests;
  readonly attemptOf: (item: OrchestrationV2TurnItem) => OrchestrationV2RunAttempt | undefined;
}

export function timelineNodes(
  rows: readonly TimelineRow[],
  source: NodeSource,
): readonly TimelineNode[] {
  const { requests, attemptOf } = source;
  const stopped = new Set<string>();
  for (const run of source.runs) if (ENDED_RUN.has(run.status)) stopped.add(run.id);
  for (const { item } of rows) {
    if (item.type === 'run_interrupt_result' && item.runId !== null) stopped.add(item.runId);
  }
  const joined = joinedRequests(rows, requests, source);
  const nodes: TimelineNode[] = [];
  for (const row of rows) {
    if (drawsNothing(row, stopped)) continue;
    const own = factsByItem.get(row.item)?.native ?? nativeKey(row.item);
    const request = own === null || isRequestItem(row.item) ? undefined : joined.byStep.get(own);
    const facts = factsOf(row, requests, request);
    const { kind, member, foldable } = classify(row, facts, requests, source);
    const about = joined.rows.has(row.key);
    // An approval that was answered is said by its step.
    if (about && kind === 'step' && row.item.type === 'approval_request') continue;
    nodes.push({
      kind,
      key: row.key,
      item: row.item,
      step: facts.step,
      entry: facts.step.entry,
      startedAt: facts.startedAt,
      endedAt: facts.endedAt,
      attempt: attemptOf(row.item),
      member,
      foldable,
      ...(about && kind === 'card' && asksThePerson(row.item, requests) ? { about: true } : {}),
    });
  }
  return nodes;
}

/** Whether a node still asks the person for something. */
export const isWaitingRequest = (node: TimelineNode, requests: Requests): boolean =>
  asksThePerson(node.item, requests);

/** Whether a step waits for the person rather than run. */
export const stepWaits = ({ entry, request }: WorkStep): boolean =>
  request?.state === 'waiting' && entry.toolLifecycleStatus === 'inProgress';

/** Since when a step runs, in epoch milliseconds: since the person's answer, where it waited. */
export const stepRunsSince = ({ item, request }: WorkStep): number =>
  Math.max(turnItemTimes(item).startedAt, request?.answeredAt ?? 0);
