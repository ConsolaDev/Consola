/**
 * Signing a harness in from a conversation whose run failed because its agent
 * is signed out: main starts the CLI's own sign-in, and every window with a
 * conversation on that harness hears where it stands. No credential, sign-in
 * link or output of the CLI crosses here: only which failed runs it was asked
 * for, how it ended, and the account's email once it went through.
 */

/**
 * Where a harness's sign-in stands. `runIds` are the failed runs it was asked
 * for: it fixes those failures and no other, so a run that fails signed out
 * after it reads as signed out again (`signInStateForRun`).
 */
export type HarnessSignInState =
  | { phase: 'signed_out' }
  | { phase: 'waiting'; runIds: string[] }
  | { phase: 'signed_in'; runIds: string[]; account?: string }
  | { phase: 'failed'; runIds: string[]; words: string };

/** Main's answer to a press: the sign-in runs, or why it does not, in words. */
export type ConversationSignInAnswer =
  | { status: 'started' }
  | { status: 'refused'; reason: string };

/** Main's push: the sessions of the window's workspace it is about, and where it stands now. */
export interface ConversationSignInChange {
  sessionIds: string[];
  state: HarnessSignInState;
}

export const SIGNED_OUT: HarnessSignInState = { phase: 'signed_out' };

/** The state as one failed run reads it: a sign-in asked for by another run is not its own. */
export function signInStateForRun(
  state: HarnessSignInState,
  runId: string | null,
): HarnessSignInState {
  if (state.phase === 'signed_out' || runId === null) return SIGNED_OUT;
  return state.runIds.includes(runId) ? state : SIGNED_OUT;
}
