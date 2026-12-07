/**
 * Whether what waits behind a running turn may join it now: t3's `client-runtime`
 * `state/threadWorkflows.ts` (`threadCanSteer`, `deriveThreadQueueWorkflowState` and what they
 * read), cut to the queue, with one rule of Consola's: nothing joins a turn that waits on the
 * person. t3's composer declines an approval it shows when a message is sent past it; Consola's
 * answers a request only when the person answers it, so a message then queues. The host holds the
 * rule too (its `waitsOnPerson`), and the orchestrator checks the rest; what is offered here only
 * spares the person a refusal.
 */
import { isCompactionCommandMessage, parseGoalCommand } from '@consola/conversation';
import type {
  OrchestrationV2ProviderCapabilities,
  OrchestrationV2ThreadProjection,
  RunId,
} from '@consola/conversation';

import { isSlashCommand } from '../shared/composerTrigger.ts';
import { compactionBlocksSteering } from './composerDispatch.ts';

type Projection = OrchestrationV2ThreadProjection;
type Run = Projection['runs'][number];

const ACTIVE_RUN_STATUSES = new Set<Run['status']>(['preparing', 'starting', 'running', 'waiting']);

/** The run whose turn is under way, or null. */
export function resolveActiveThreadRun(projection: Pick<Projection, 'runs'>): Run | null {
  return projection.runs.findLast((run) => ACTIVE_RUN_STATUSES.has(run.status)) ?? null;
}

function turnCapabilities(
  projection: Projection,
  activeRun: Run | null,
): OrchestrationV2ProviderCapabilities['turns'] | undefined {
  const providerThreadId = activeRun?.providerThreadId ?? projection.thread.activeProviderThreadId;
  const attached =
    projection.providerThreads.find(
      (thread) => providerThreadId !== null && thread.id === providerThreadId,
    ) ??
    projection.providerThreads.find(
      (thread) => thread.appThreadId === projection.thread.id && thread.providerSessionId !== null,
    );
  const sessionId = attached?.providerSessionId ?? null;
  const session =
    sessionId === null
      ? projection.providerSessions.findLast(
          (candidate) => candidate.status !== 'stopped' && candidate.status !== 'error',
        )
      : projection.providerSessions.find((candidate) => candidate.id === sessionId);
  return session?.capabilities.turns;
}

function supportsSteering(turns: OrchestrationV2ProviderCapabilities['turns']): boolean {
  return (
    turns.supportsActiveSteering ||
    (turns.supportsInterrupt && turns.supportsSteeringByInterruptRestart)
  );
}

/** The host rejects a steer into a run that Stop has reached, though the run still reads as running. */
function runStopRequested(projection: Projection, runId: RunId): boolean {
  return projection.turnItems.some(
    (item) =>
      item.runId === runId && item.type === 'run_interrupt_request' && item.status !== 'cancelled',
  );
}

/** What a Send now on one queued message does, or that it is not offered. */
export type QueuedSendNow =
  /** It joins the turn under way. */
  | 'join-turn'
  /** The turn is a compaction: it is stopped, and the message runs next. */
  | 'skip-compaction'
  /** A slash command joins no turn: it moves to the front of the queue. */
  | 'run-next'
  /** Asked for, waiting for the turn to start taking messages. */
  | 'on-its-way'
  | null;

export interface ThreadQueueSteering {
  /** The run a message would join, or null when no turn is under way. */
  readonly activeRunId: RunId | null;
  /** Whether a message being written may join the turn now (t3's `threadCanSteer`). */
  readonly canSteer: boolean;
  /** What Send now does for each queued run. */
  readonly sendNow: ReadonlyMap<RunId, QueuedSendNow>;
}

/**
 * `waitsOnPerson`: the provider holds a request (an approval, a question) open for the person's
 * answer, so nothing joins the turn.
 * `queuedInOrder`: the queued runs, in the order they will run.
 */
export function deriveThreadQueueSteering(
  projection: Projection,
  input: { readonly waitsOnPerson: boolean; readonly queuedInOrder: readonly Run[] },
): ThreadQueueSteering {
  const activeRun = resolveActiveThreadRun(projection);
  if (activeRun === null) return { activeRunId: null, canSteer: false, sendNow: new Map() };
  const capabilities = turnCapabilities(projection, activeRun);
  const activeMessage = projection.messages.find(
    (message) => message.id === activeRun.userMessageId,
  );
  const skipsCompaction = activeMessage !== undefined && isCompactionCommandMessage(activeMessage);
  const stopRequested = runStopRequested(projection, activeRun.id);
  const starting = activeRun.status === 'preparing' || activeRun.status === 'starting';
  const turnRunning =
    activeRun.status === 'running' &&
    activeRun.activeAttemptId !== null &&
    projection.providerTurns.some(
      (turn) => turn.runAttemptId === activeRun.activeAttemptId && turn.status === 'running',
    );
  // A run reads as running some seconds before its CLI has started the turn (Claude's takes about
  // seven). t3 offers nothing then, though its orchestrator keeps a message until the turn starts,
  // as it does one sent while the run still reads as starting; so it is offered here too.
  const awaitingTurn =
    activeRun.status === 'running' &&
    activeRun.activeAttemptId !== null &&
    !projection.providerTurns.some((turn) => turn.runAttemptId === activeRun.activeAttemptId);
  // Before the session attaches, a message can wait for its turn to start.
  const joinable =
    ((starting || awaitingTurn) &&
      (capabilities === undefined || supportsSteering(capabilities))) ||
    (turnRunning && capabilities !== undefined && supportsSteering(capabilities));
  const compactions = projection.turnItems.filter(
    (item) => item.type === 'compaction' && item.runId === activeRun.id,
  );
  const compacting = compactionBlocksSteering({
    compactCommandIsActive:
      skipsCompaction &&
      !compactions.some((item) =>
        ['completed', 'failed', 'interrupted', 'cancelled'].includes(item.status),
      ),
    compactionRunning: compactions.some((item) => item.status === 'running'),
    steersDuringCompaction: capabilities?.activeSteeringDuringCompaction === true,
    run: activeRun,
    messages: projection.messages,
  });
  const canSteer = joinable && !stopRequested && !input.waitsOnPerson && !compacting;

  const sendNowFor = (run: Run, position: number): QueuedSendNow => {
    if (run.steerWhenReadyRunId === activeRun.id) return 'on-its-way';
    const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
    if (message === undefined || input.waitsOnPerson || (!skipsCompaction && !joinable)) {
      return null;
    }
    if (skipsCompaction) return 'skip-compaction';
    // Neither is a part of a turn already under way: the one starts a new context, the other is
    // asked a result of.
    if (run.freshContext === true || run.outputSchema !== undefined) return null;
    if (isSlashCommand(message)) {
      // `/goal` can stop the turn, which is Stop's to do here; the first is already next.
      return position === 0 || parseGoalCommand(message) !== null ? null : 'run-next';
    }
    return stopRequested || compacting ? null : 'join-turn';
  };
  return {
    activeRunId: activeRun.id,
    canSteer,
    sendNow: new Map(
      input.queuedInOrder.map((run, position) => [run.id, sendNowFor(run, position)]),
    ),
  };
}
