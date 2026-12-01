import type { ComposerUsageLimit } from '@consola/conversation-ui';
import { sessionLabel } from '../../../shared/sessionLabel';
import { useSessionAttention, useSessionSnooze } from '../../stores/attentionStore';
import { usageLimitsBridge } from '../../services/usageLimitsBridge';
import { useSessionUsageLimit } from '../../stores/usageLimitsStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { snoozeWithUndo, wakeWithUndo } from '../../utils/snoozeActions';
import { composerUsageLimitOf } from './usageLimitFacts';
import type { UsageLimitActions } from './usageLimitFacts';

/** The strip's facts for a session's conversation, as the window holds main's answers now. */
export function useComposerUsageLimit(sessionId: string): ComposerUsageLimit | null {
  const limit = useSessionUsageLimit(sessionId);
  const attention = useSessionAttention(sessionId);
  const snooze = useSessionSnooze(sessionId);
  const workspaceId = useWorkspaceStore(
    (state) =>
      state.workspaces.find((workspace) =>
        workspace.sessions.some((session) => session.id === sessionId),
      )?.id,
  );
  const session = useWorkspaceStore((state) =>
    state.workspaces
      .find((workspace) => workspace.id === workspaceId)
      ?.sessions.find((candidate) => candidate.id === sessionId),
  );
  const actions: UsageLimitActions | null =
    workspaceId === undefined || session === undefined
      ? null
      : {
          snoozeUntilReset: () =>
            snoozeWithUndo(
              workspaceId,
              [sessionId],
              { untilLimitResets: true },
              { [sessionId]: sessionLabel(session) },
            ),
          wake: () =>
            wakeWithUndo(workspaceId, [sessionId], { [sessionId]: sessionLabel(session) }),
          resumeAtReset: async (on) => {
            const answer = await usageLimitsBridge.resumeAtReset(workspaceId, sessionId, on);
            if (!answer.ok) throw new Error(answer.reason);
          },
        };
  return composerUsageLimitOf({ limit, attention, snooze, actions });
}
