/**
 * What the embedding app gives the view to fix a run that failed because its agent is signed out:
 * who is signed out, where the sign-in stands and the person's two moves, signing in and sending
 * the message again. The view opens no connection and runs nothing: the app does, on the person's
 * press. Without it (a cloud session, whose machine the person cannot sign in), the row says what
 * happened and offers no button.
 */

/** Where the sign-in stands, as the app last heard. */
export type ConversationSignInState =
  /** Nothing has been tried since the failure. */
  | { readonly phase: 'signed_out' }
  /** The CLI's own sign-in is running, and waits for the person in their browser. */
  | { readonly phase: 'waiting' }
  /** It went through. `account` is who the CLI now says it is signed in as, when it says. */
  | { readonly phase: 'signed_in'; readonly account?: string | undefined }
  /** It ended without signing in. `words` says why, in a sentence the person can act on. */
  | { readonly phase: 'failed'; readonly words: string };

export interface ConversationSignIn {
  /** The agent's name as the person knows it: "Claude", "Codex". */
  readonly agent: string;
  /** The profile to sign in to, when it has a name of its own besides the agent's ("Personal"). */
  readonly profile?: string | undefined;
  readonly state: ConversationSignInState;
  /** Starts the sign-in. The person's press, never the view's own. */
  readonly start: () => void;
  /** Gives up a sign-in that waits for the browser. */
  readonly cancel: () => void;
}
