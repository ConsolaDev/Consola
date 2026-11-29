/**
 * A thread's quiet structure and its run summaries: the types of t3's `state/models.ts` that
 * `threadExecution.ts` reads, with `threadRuntimeIsActive`. The rest of that file is t3's sidebar
 * and environment state (an environment's projects, threads and shells, their connection
 * status, archiving), which this client does not hold, with what only it reached (the pull
 * request list, the connection's presentation).
 */
import type {
  MessageId,
  OrchestrationV2RunStatus,
  OrchestrationV2ProviderFailureClass,
  OrchestrationV2ThreadProjection,
  PlanId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from '@consola/conversation';

type ProjectionTurnItem = OrchestrationV2ThreadProjection['turnItems'][number];
type StreamedProjectionTurnItem = Extract<
  ProjectionTurnItem,
  { readonly type: 'assistant_message' | 'reasoning' }
>;

/** A turn item without the fields that move while it streams. */
export type ThreadStructureTurnItem =
  | Exclude<ProjectionTurnItem, StreamedProjectionTurnItem>
  | Omit<Extract<ProjectionTurnItem, { readonly type: 'assistant_message' }>, 'text' | 'updatedAt'>
  | Omit<Extract<ProjectionTurnItem, { readonly type: 'reasoning' }>, 'text' | 'updatedAt'>;

export type ThreadStructureVisibleTurnItem = Omit<
  OrchestrationV2ThreadProjection['visibleTurnItems'][number],
  'item'
> & {
  readonly item: ThreadStructureTurnItem;
};

/**
 * A thread projection without the fields that move while a reply streams, so a
 * reader of the quiet thread cannot depend on them and go stale. A full
 * projection is assignable to it.
 */
export type ThreadStructureThread = Omit<
  OrchestrationV2ThreadProjection['thread'],
  'updatedAt' | 'lastVisitedAt'
>;

export type ThreadStructure = Omit<
  OrchestrationV2ThreadProjection,
  'thread' | 'turnItems' | 'visibleTurnItems' | 'updatedAt'
> & {
  readonly thread: ThreadStructureThread;
  readonly turnItems: ReadonlyArray<ThreadStructureTurnItem>;
  readonly visibleTurnItems: ReadonlyArray<ThreadStructureVisibleTurnItem>;
};

export interface ThreadRunSummary {
  readonly runId: RunId;
  readonly status: OrchestrationV2RunStatus;
  readonly requestedAt: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly assistantMessageId: MessageId | null;
  /**
   * The run is still open, but its provider turn already ended, so nothing is
   * generating while the server settles it.
   */
  readonly turnEnded?: boolean;
  /**
   * Set while the run is open but its provider has not started a turn, so the
   * provider is still launching and nothing is generating. Clients show it
   * instead of "Thinking".
   */
  readonly providerStartingLabel?: string;
  /** `providerStartingLabel` as a `msg()` string; display sites resolve this one. */
  readonly providerStartingLabelMsg?: string;
  /** The starting provider, so clients can show its logo beside the label. */
  readonly providerStarting?: {
    readonly instanceId: ProviderInstanceId;
    readonly driver: ProviderDriverKind;
  };
  readonly sourcePlanRef?: {
    readonly threadId: ThreadId;
    readonly planId: PlanId;
  };
}

export interface ThreadRuntimeSummary {
  readonly status: OrchestrationV2RunStatus | 'idle';
  readonly activeRunId: RunId | null;
  readonly activityStartedAt?: string | null | undefined;
  readonly providerInstanceId: ProviderInstanceId;
  readonly providerName: string | null;
  readonly lastError: string | null;
  readonly lastErrorClass?: OrchestrationV2ProviderFailureClass | null;
  readonly lastErrorCode?: string | null;
  /** The record `lastError` came from, with its change time so a repeated failure differs. */
  readonly lastErrorSource?: string | null;
  readonly usageLimitResetAt?: string | null;
  readonly updatedAt: string;
}

/** The runtime summary a thread's structure determines; see ThreadStructure. */
export type ThreadStructureRuntime = Omit<ThreadRuntimeSummary, 'updatedAt'>;

export function threadRuntimeIsActive(runtime: ThreadStructureRuntime | null | undefined): boolean {
  return runtime !== null && runtime !== undefined && threadRunStatusIsActive(runtime.status);
}

function threadRunStatusIsActive(status: ThreadRuntimeSummary['status']): boolean {
  return (
    status === 'preparing' ||
    status === 'queued' ||
    status === 'starting' ||
    status === 'running' ||
    status === 'waiting'
  );
}
