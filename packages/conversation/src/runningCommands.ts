/**
 * The commands a thread's agent has running, read from the thread itself: the ones it waits on and
 * the ones it left running, its monitors among them. A host that stops one and a view that lists
 * them read the same rule. It does no I/O, and loads anywhere.
 */
import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ThreadProjection,
  OrchestrationV2TurnItem,
} from './orchestrationV2.ts';
import type { ProviderThreadId, ThreadId, TurnItemId } from './baseSchemas.ts';

/** What of a thread says which of its commands run. */
export type RunningCommandsInput = Pick<
  OrchestrationV2ThreadProjection,
  'providerThreads' | 'providerSessions' | 'runs' | 'turnItems'
>;

export interface RunningCommand {
  /** The command among the thread's, for as long as it runs. */
  readonly key: string;
  readonly kind: 'command' | 'monitor';
  /** What a stop names it by (`StopRunningCommandInput`); null for one a stop cannot name. */
  readonly taskId: string | null;
  readonly providerThreadId: ProviderThreadId;
  /** Its item, which its output is followed by: in this thread, or in one of its subagents'. */
  readonly output: { readonly threadId: ThreadId; readonly itemId: TurnItemId } | null;
  /** What the agent says it does; null when it says nothing but the command. */
  readonly description: string | null;
  readonly command: string | null;
  /** The agent left it running, and does not wait on it. */
  readonly background: boolean;
  /** It can be stopped by itself, and nothing else with it. */
  readonly canStop: boolean;
  /** When it started; null for one whose item is not in this thread. */
  readonly startedAt: NonNullable<OrchestrationV2TurnItem['startedAt']> | null;
}

/** A turn is under way: what it started, it waits on. */
const TURN_RUNS: ReadonlySet<string> = new Set(['preparing', 'starting', 'running']);

const textOf = (text: string | null | undefined): string | null => {
  const trimmed = text?.trim() ?? '';
  return trimmed.length === 0 ? null : trimmed;
};

const isCommandTask = (
  task: OrchestrationV2PendingBackgroundTask,
): task is OrchestrationV2PendingBackgroundTask & { readonly kind: 'command' | 'monitor' } =>
  (task.kind === 'command' || task.kind === 'monitor') && task.ended !== true;

/** What a background task's item and the task say the command is, and what it does. */
function wordsOf(
  command: string | null | undefined,
  descriptions: ReadonlyArray<string | null | undefined>,
): Pick<RunningCommand, 'command' | 'description'> {
  const whole = textOf(command);
  const description = descriptions.map(textOf).find((each) => each !== null && each !== whole);
  return { command: whole, description: description ?? null };
}

/** The commands the thread's agent has running now, the one that started first first. */
export function runningCommandsOf(thread: RunningCommandsInput): readonly RunningCommand[] {
  // Most threads run nothing, and this is read with every word they stream.
  const tasked = thread.providerThreads.filter((each) =>
    (each.pendingBackgroundTasks ?? []).some(isCommandTask),
  );
  const items = thread.turnItems.filter(
    (item) => item.type === 'command_execution' && item.status === 'running',
  );
  if (tasked.length === 0 && items.length === 0) return [];

  const runStatus = new Map(thread.runs.map((run) => [String(run.id), run.status]));
  const turnRuns = (item: OrchestrationV2TurnItem) =>
    item.runId !== null && TURN_RUNS.has(runStatus.get(String(item.runId)) ?? '');
  const stops = (providerThreadId: ProviderThreadId) => {
    const sessionId = thread.providerThreads.find(
      (each) => each.id === providerThreadId,
    )?.providerSessionId;
    const session = thread.providerSessions.find((each) => each.id === sessionId);
    return session?.capabilities.tools.supportsBackgroundStop === true;
  };

  const commands: RunningCommand[] = [];
  const listedItems = new Set<OrchestrationV2TurnItem>();
  for (const providerThread of tasked) {
    const seen = new Set<string>();
    for (const task of (providerThread.pendingBackgroundTasks ?? []).filter(isCommandTask)) {
      if (seen.has(task.taskId)) continue;
      seen.add(task.taskId);
      const item = thread.turnItems.find(
        (each) =>
          each.id === task.itemId ||
          (task.nativeItemId !== undefined && each.nativeItemRef?.nativeId === task.nativeItemId),
      );
      if (item !== undefined) listedItems.add(item);
      const background = item === undefined || item.status !== 'running' || !turnRuns(item);
      const output =
        item !== undefined
          ? { threadId: item.threadId, itemId: item.id }
          : task.itemId !== undefined && task.sourceThreadId !== undefined
            ? { threadId: task.sourceThreadId, itemId: task.itemId }
            : null;
      const itemId = item?.id ?? task.itemId;
      const ran = item?.type === 'command_execution' ? item.input : undefined;
      commands.push({
        // Its item's, as before it was left running, so one row is drawn for its whole life.
        key: itemId ?? `${providerThread.id}:${task.taskId}`,
        kind: task.kind,
        taskId: task.taskId,
        providerThreadId: providerThread.id,
        output,
        ...wordsOf(task.command ?? ran, [
          item?.type === 'command_execution' ? item.title : undefined,
          task.description,
        ]),
        background,
        canStop: background && stops(providerThread.id),
        startedAt: item?.startedAt ?? null,
      });
    }
  }
  for (const item of items) {
    if (
      item.type !== 'command_execution' ||
      item.providerThreadId === null ||
      listedItems.has(item) ||
      (item.runId !== null && runStatus.get(String(item.runId)) === 'rolled_back')
    ) {
      continue;
    }
    const taskId = textOf(item.nativeItemRef?.nativeId);
    const background = !turnRuns(item);
    commands.push({
      key: item.id,
      kind: item.monitor === true ? 'monitor' : 'command',
      taskId,
      providerThreadId: item.providerThreadId,
      output: { threadId: item.threadId, itemId: item.id },
      ...wordsOf(item.input, [item.title]),
      background,
      canStop: background && taskId !== null && stops(item.providerThreadId),
      startedAt: item.startedAt,
    });
  }
  return commands.sort(
    (a, b) =>
      (a.startedAt?.epochMilliseconds ?? Number.POSITIVE_INFINITY) -
      (b.startedAt?.epochMilliseconds ?? Number.POSITIVE_INFINITY),
  );
}
