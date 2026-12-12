/**
 * A worktree setup card's actions (`worktrees.setupAction`, `@consola/conversation/worktrees`):
 * cancel the worktree a first message's run waits on, retry one that failed or was cancelled, or
 * work in the session's own folder instead. The host answers whether the action applied, and why
 * not in words; a host that does not make worktrees answers that it did nothing, in words, never
 * as its defect. An action is sent once, never again after a lost socket: the person presses
 * again, and the host says what the thread is at.
 */
import type { ThreadId } from '@consola/conversation';
import { WORKTREES_WS_METHODS } from '@consola/conversation/worktrees';
import type {
  WorktreeSetupAction,
  WorktreeSetupActionResult,
} from '@consola/conversation/worktrees';
import * as Effect from 'effect/Effect';

import * as EnvironmentSupervisor from '../connection/supervisor.ts';
import { translatableMessage } from '../errors/translatable.ts';
import { msg } from '../i18n.ts';
import { EnvironmentRpcUnavailableError, request } from '../rpc/client.ts';

export type {
  WorktreeSetupAction,
  WorktreeSetupActionResult,
} from '@consola/conversation/worktrees';

// The host answers an action at once (making the worktree goes on behind it), so half a minute
// without an answer is a host that is stuck.
const ACTION_TIMEOUT = '30 seconds';

const isNotOffered = (defect: unknown) =>
  typeof defect === 'object' &&
  defect !== null &&
  '_tag' in defect &&
  defect._tag === 'NotOfferedByHost';

/** Sends `action` for `threadId`'s worktree setup, and answers what the host said of it. */
export const worktreeSetupAction = Effect.fn('EnvironmentCommands.worktreeSetupAction')(function* (
  threadId: ThreadId,
  action: WorktreeSetupAction,
) {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const host = supervisor.target.label;
  return yield* request(WORKTREES_WS_METHODS.setupAction, { threadId, action }).pipe(
    Effect.timeoutOrElse({
      duration: ACTION_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new EnvironmentRpcUnavailableError({
            environmentId: supervisor.target.environmentId,
            ...translatableMessage(msg('{host} did not answer within 30 seconds.', { host })),
          }),
        ),
    }),
    Effect.catchDefect((defect) =>
      isNotOffered(defect)
        ? Effect.succeed<WorktreeSetupActionResult>({
            applied: false,
            reason: msg('{host} does not make worktrees.', { host }),
          })
        : Effect.die(defect),
    ),
  );
});
