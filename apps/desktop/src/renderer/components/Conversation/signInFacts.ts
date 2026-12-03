import type { ConversationSignIn, ConversationSignInState } from '@consola/conversation-ui';
import { getDriverDescriptor } from '../../../shared/constants';
import type { Harness } from '../../../shared/harness';
import { signInStateForRun } from '../../../shared/harnessSignIn';
import type { HarnessSignInState } from '../../../shared/harnessSignIn';

/**
 * The sign-in a conversation's failed row offers (conversation-ui's `ConversationSignIn`), from
 * the harness record the session runs on and main's one answer for it (`harnessSignIn/`). Main's
 * state counts only for the run it was asked for: a run that failed signed out after that reads
 * as signed out again. `refusal` is why main did not start the last one the person asked for here.
 * Null for a harness whose CLI has no sign-in Consola can start.
 */
export function conversationSignInOf({
  harness,
  state,
  runId,
  refusal,
  start,
  cancel,
}: {
  readonly harness: Pick<Harness, 'driverId' | 'name' | 'isBuiltIn'> | undefined;
  readonly state: HarnessSignInState;
  /** The run whose failure is the thread's current one, or null for none. */
  readonly runId: string | null;
  readonly refusal: { readonly runId: string; readonly words: string } | null;
  readonly start: () => void;
  readonly cancel: () => void;
}): ConversationSignIn | null {
  if (harness === undefined) return null;
  const driver = getDriverDescriptor(harness.driverId);
  if (!driver.supportsSignIn) return null;
  const named =
    !harness.isBuiltIn && harness.name !== driver.agentName && harness.name !== driver.label;
  return {
    agent: driver.agentName,
    ...(named ? { profile: harness.name } : {}),
    state: viewStateOf(signInStateForRun(state, runId), runId, refusal),
    start,
    cancel,
  };
}

function viewStateOf(
  state: HarnessSignInState,
  runId: string | null,
  refusal: { readonly runId: string; readonly words: string } | null,
): ConversationSignInState {
  switch (state.phase) {
    case 'waiting':
      return { phase: 'waiting' };
    case 'signed_in':
      return state.account === undefined
        ? { phase: 'signed_in' }
        : { phase: 'signed_in', account: state.account };
    case 'failed':
      return { phase: 'failed', words: refusalOf(runId, refusal) ?? state.words };
    case 'signed_out': {
      const words = refusalOf(runId, refusal);
      return words === null ? { phase: 'signed_out' } : { phase: 'failed', words };
    }
  }
}

const refusalOf = (
  runId: string | null,
  refusal: { readonly runId: string; readonly words: string } | null,
): string | null => (refusal !== null && refusal.runId === runId ? refusal.words : null);
