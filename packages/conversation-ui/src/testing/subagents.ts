/**
 * Subagents of a made-up session, for their tests and dev page: their items, the thread's records
 * of them, and the thread of one. Names are the fictional `sprocket` / `catalog-portal`.
 */
import { NodeId, ProviderDriverKind, ProviderInstanceId, ThreadId } from '@consola/conversation';
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2Subagent,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from '@consola/conversation';
import * as DateTime from 'effect/DateTime';

import type { ItemOf } from '../items/messages.tsx';
import { FIXTURE_AT, FIXTURE_THREAD } from './items.ts';
import { prompt, subagent, threadOf } from './turns.ts';

type Status = OrchestrationV2Subagent['status'];

export interface AgentOptions {
  readonly title?: string | undefined;
  readonly status?: Status | undefined;
  readonly progress?: string | undefined;
  readonly result?: string | undefined;
  /** When it started and ended, in epoch milliseconds. */
  readonly from?: number | null | undefined;
  readonly to?: number | null | undefined;
  readonly driver?: string | undefined;
  readonly model?: string | undefined;
  /** It has a thread of its own (`threadIdOf`). */
  readonly opens?: boolean | undefined;
}

export const threadIdOf = (id: string): ThreadId => ThreadId.make(`thread-${id}`);

const ENDED = new Set<Status>(['completed', 'failed', 'cancelled', 'interrupted']);
const moment = (at: number | null | undefined) => (at == null ? null : DateTime.makeUnsafe(at));

/** A subagent's item in its parent's thread. */
export function agentItem(id: string, options: AgentOptions = {}): ItemOf<'subagent'> {
  const { status = 'running', opens = true } = options;
  const item = subagent(id, options.title ?? 'Find the tests that sleep', {
    status,
    ...(options.progress === undefined ? {} : { progress: options.progress }),
    ...(options.result === undefined ? {} : { result: options.result }),
  });
  return {
    ...item,
    driver: ProviderDriverKind.make(options.driver ?? 'claudeAgent'),
    childThreadId: opens ? threadIdOf(id) : null,
    startedAt: options.from === null ? null : (moment(options.from) ?? FIXTURE_AT),
    completedAt: ENDED.has(status) ? (moment(options.to) ?? FIXTURE_AT) : null,
  };
}

/** The parent thread's own record of a subagent. */
export function agentRecord(
  item: ItemOf<'subagent'>,
  options: AgentOptions = {},
): OrchestrationV2Subagent {
  const status = options.status ?? item.status;
  return {
    id: item.subagentId,
    threadId: item.threadId,
    runId: item.runId,
    parentNodeId: NodeId.make('node-sprocket-root'),
    origin: item.origin,
    createdBy: 'agent',
    driver: item.driver,
    providerInstanceId: item.providerInstanceId,
    providerThreadId: null,
    childThreadId: item.childThreadId,
    nativeTaskRef: null,
    prompt: item.prompt,
    title: options.title ?? item.title,
    model: options.model ?? null,
    status,
    ...((options.progress ?? item.progress) === undefined
      ? {}
      : { progress: options.progress ?? item.progress }),
    result: options.result ?? item.result,
    startedAt: options.from === undefined ? item.startedAt : moment(options.from),
    completedAt: ENDED.has(status) ? (moment(options.to) ?? item.completedAt) : null,
    updatedAt: FIXTURE_AT,
  };
}

/** `projection` with its own records of its subagents. */
export const withRecords = (
  projection: OrchestrationV2ThreadProjection,
  records: readonly OrchestrationV2Subagent[],
): OrchestrationV2ThreadProjection => ({ ...projection, subagents: [...records] });

/** What a subagent's thread is asked first. */
export const TASK =
  'Look at the project setup in `catalog-portal`:\n\n1. Its scripts and its dependencies.\n2. What runs the tests, and where they wait.\n\nAnswer with a short list.';

/** A subagent's own thread: no runs, and one root turn that stands as `status`. */
export function agentThread(
  id: string,
  items: readonly OrchestrationV2TurnItem[],
  {
    status = 'running',
    from,
    to = null,
  }: {
    readonly status?: OrchestrationV2ExecutionNode['status'];
    readonly from: number;
    readonly to?: number | null;
  },
): OrchestrationV2ThreadProjection {
  const threadId = threadIdOf(id);
  const rootId = NodeId.make(`root-${id}`);
  const projection = threadOf(
    [prompt(`task-${id}`, TASK), ...items].map((item) => ({ ...item, threadId, runId: null })),
  );
  return {
    ...projection,
    thread: {
      ...projection.thread,
      id: threadId,
      title: 'Explore the project',
      createdBy: 'agent',
      creationSource: 'provider',
      providerInstanceId: ProviderInstanceId.make('claude'),
      lineage: {
        rootThreadId: FIXTURE_THREAD,
        parentThreadId: FIXTURE_THREAD,
        relationshipToParent: 'subagent',
      },
    },
    providerSessions: [],
    nodes: [
      {
        id: rootId,
        threadId,
        runId: null,
        parentNodeId: null,
        rootNodeId: rootId,
        kind: 'root_turn',
        status,
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: moment(from),
        completedAt: moment(to),
      },
    ],
  };
}
