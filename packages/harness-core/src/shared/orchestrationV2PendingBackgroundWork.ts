import type { OrchestrationV2PendingBackgroundTask } from '@consola/conversation';

export type PendingBackgroundWorkTask = OrchestrationV2PendingBackgroundTask;

export function backgroundWorkHoldsCompletion(
  tasks: ReadonlyArray<Pick<PendingBackgroundWorkTask, 'kind' | 'awaited'>>,
): boolean {
  return tasks.some(
    (task) => task.awaited === true || backgroundWorkKindHoldsCompletion(task.kind),
  );
}

// Commands and monitors are as often a dev server or its watchdog as a wait, so they hold
// only when the agent marks them awaited.
function backgroundWorkKindHoldsCompletion(kind: PendingBackgroundWorkTask['kind']): boolean {
  switch (kind) {
    case 'command':
    case 'monitor':
      return false;
    case 'subagent':
    case 'background_task':
      return true;
  }
}
