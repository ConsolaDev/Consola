/**
 * A subagent its harness runs has no runs of its own: its thread's work is a root turn with none.
 * The timeline draws turns by their runs, so each of its turns (a task, and what follows it) is
 * given one to draw by, under way until its root turn ends. Nothing but the timeline reads them.
 */
import {
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  MessageId,
  RunId,
  TurnItemId,
} from '@consola/conversation';
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';

import type { TimelineRow } from '../timeline/rows.ts';
import type { SubagentTiming } from './status.ts';

type RootTurn = OrchestrationV2ExecutionNode;

/** The root turn of a subagent its harness runs: the last, when it was asked again. */
function rootTurnOf(projection: OrchestrationV2ThreadProjection): RootTurn | null {
  if (!isProviderNativeSubagentThread(projection.thread)) return null;
  return (
    projection.nodes.findLast((node) => node.kind === 'root_turn' && node.runId === null) ?? null
  );
}

function runStatus(status: RootTurn['status']): OrchestrationV2Run['status'] {
  // Not `running`, which would ask its provider's session whether it has started.
  if (isOrchestrationV2WorkActive(status)) return 'waiting';
  switch (status) {
    case 'failed':
    case 'interrupted':
    case 'cancelled':
      return status;
    default:
      return 'completed';
  }
}

const inRun = new WeakMap<OrchestrationV2TurnItem, OrchestrationV2TurnItem>();

/** `item` in `runId`: the same object each time, so its row is drawn again only when it changes. */
function placed(item: OrchestrationV2TurnItem, runId: RunId): OrchestrationV2TurnItem {
  const kept = inRun.get(item);
  if (kept?.runId === runId) return kept;
  const made = { ...item, runId };
  inRun.set(item, made);
  return made;
}

/** Whether a thread's last word is an answer that is whole. */
export function endsInAnswer(rows: readonly TimelineRow[]): boolean {
  const last = rows.findLast(({ item }) => item.type !== 'reasoning')?.item;
  return last?.type === 'assistant_message' && !last.streaming;
}

/** When the subagent whose thread this is was done, or null while it is not. */
export function doneAtOf(projection: OrchestrationV2ThreadProjection | null): number | null {
  const root = projection === null ? null : rootTurnOf(projection);
  return root?.status === 'completed' ? (root.completedAt?.epochMilliseconds ?? null) : null;
}

const tasks = new WeakMap<OrchestrationV2ThreadProjection['thread'], TimelineRow>();

/** The task of a thread that holds none of its own, as its first message. */
function taskRow(thread: OrchestrationV2ThreadProjection['thread'], text: string): TimelineRow {
  const kept = tasks.get(thread);
  if (kept?.item.type === 'user_message' && kept.item.text === text) return kept;
  const id = TurnItemId.make(`subagent-task:${thread.id}`);
  const row: TimelineRow = {
    key: `${thread.id}/${id}`,
    source: { threadId: thread.id, itemId: id },
    item: {
      id,
      threadId: thread.id,
      runId: null,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 0,
      status: 'completed',
      title: null,
      startedAt: thread.createdAt,
      completedAt: thread.createdAt,
      updatedAt: thread.createdAt,
      type: 'user_message',
      createdBy: 'agent',
      creationSource: 'provider',
      messageId: MessageId.make(id),
      inputIntent: 'turn_start',
      text,
      attachments: [],
    },
  };
  tasks.set(thread, row);
  return row;
}

export interface DrawnThreadOptions {
  /** What the subagent was asked, for a thread that holds no message of it. */
  readonly task?: string | undefined;
  /** It is done, and its answer is on its way: it is drawn as still at work. */
  readonly landing?: boolean | undefined;
}

export interface DrawnThread {
  readonly projection: OrchestrationV2ThreadProjection | null;
  readonly rows: readonly TimelineRow[];
}

/** The thread as the timeline draws it: `rows` and `projection` as they are for any other. */
export function withSubagentTurns(
  projection: OrchestrationV2ThreadProjection | null,
  ownRows: readonly TimelineRow[],
  { task = '', landing = false }: DrawnThreadOptions = {},
): DrawnThread {
  const asks = task.trim() !== '' && !ownRows.some(({ item }) => item.type === 'user_message');
  const rows =
    projection !== null && asks ? [taskRow(projection.thread, task), ...ownRows] : ownRows;
  const root = projection === null ? null : rootTurnOf(projection);
  if (projection === null || root === null) return { projection, rows };
  const runs: OrchestrationV2Run[] = [];
  const drawn: TimelineRow[] = [];
  let runId = RunId.make(`subagent:${projection.thread.id}`);
  let startedAt = root.startedAt ?? projection.thread.createdAt;
  let endedAt = startedAt;
  let first = true;
  const close = (status: OrchestrationV2Run['status']) => {
    const last = status === 'waiting' ? null : endedAt;
    runs.push({
      id: runId,
      threadId: projection.thread.id,
      ordinal: projection.runs.length + runs.length + 1,
      providerInstanceId: projection.thread.providerInstanceId,
      modelSelection: projection.thread.modelSelection,
      providerThreadId: null,
      userMessageId: MessageId.make(runId),
      rootNodeId: null,
      activeAttemptId: null,
      status,
      requestedAt: startedAt,
      startedAt,
      completedAt: last,
      checkpointId: null,
      contextHandoffId: null,
    });
  };
  for (const row of rows) {
    const { item } = row;
    if (item.runId !== null) {
      drawn.push(row);
      continue;
    }
    if (item.type === 'user_message') {
      if (!first) close('completed');
      runId = RunId.make(`subagent:${row.key}`);
      startedAt = item.startedAt ?? item.updatedAt;
      endedAt = startedAt;
    }
    first = false;
    const ended = item.completedAt ?? item.updatedAt;
    if (ended.epochMilliseconds > endedAt.epochMilliseconds) endedAt = ended;
    drawn.push({ ...row, item: placed(item, runId) });
  }
  // The last turn is the root turn's own: it stands as that does, and starts when it did.
  if (runs.length === 0 && root.startedAt !== null) startedAt = root.startedAt;
  if (root.completedAt !== null) endedAt = root.completedAt;
  close(landing ? 'waiting' : runStatus(root.status));
  return { projection: { ...projection, runs: [...projection.runs, ...runs] }, rows: drawn };
}

/**
 * How the subagent whose thread `projection` is stands: its root turn, or for one Consola runs its
 * last run. Null until it has started. What `SubagentView`'s bar says.
 */
export function subagentTimingOf(
  projection: OrchestrationV2ThreadProjection | null,
): SubagentTiming | null {
  if (projection === null) return null;
  const root = rootTurnOf(projection);
  if (root !== null) {
    return {
      status: root.status === 'rolled_back' ? 'cancelled' : root.status,
      startedAt: root.startedAt,
      completedAt: root.completedAt,
    };
  }
  const run = projection.runs.at(-1);
  if (run === undefined) return null;
  return {
    status: runStanding(run.status),
    startedAt: run.startedAt,
    completedAt: run.completedAt,
  };
}

function runStanding(status: OrchestrationV2Run['status']): SubagentTiming['status'] {
  switch (status) {
    case 'completed':
    case 'failed':
    case 'interrupted':
    case 'cancelled':
    case 'waiting':
      return status;
    case 'rolled_back':
      return 'cancelled';
    case 'running':
      return 'running';
    default:
      return 'pending';
  }
}
