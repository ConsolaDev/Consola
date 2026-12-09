import { WORKSPACE_NAME_MAX, WORKSPACE_SLUG_MAX } from './workspace';
import type { CreateWorkspaceAnswer, SwitchWorkspaceAnswer, WorkspaceProblem } from './workspace';
import { messageForRefusal } from './refusal';
import type { CodeRefusal, SendCodeAnswer } from './signIn';
import type { SetIconAnswer } from './workspaceIcons';

const NEEDS_VERIFIED_EMAIL =
  'Consola Cloud needs an account with a verified email address. Verify it there, or use another way to sign in.';
const NOT_ANSWERING = 'Consola Cloud’s service isn’t answering. Try again in a moment.';
const EARLY_ACCESS =
  'Consola Cloud is in early access, open to a few companies for now. If yours is one of them, sign in with your work account.';

/** The sentence for a sign-in or sign-out call that failed, resolved with an error or thrown. */
export function messageForActionFailure(failure: unknown): string {
  const status =
    typeof failure === 'object' && failure !== null && 'status' in failure
      ? failure.status
      : undefined;
  if (status === 429) return 'Too many sign-in attempts. Wait a minute and try again.';
  return NOT_ANSWERING;
}

/**
 * The sentence for the `?error=` code a sign-in with Google or GitHub came back with. The code
 * does not say which it was, so neither does the sentence.
 */
export function messageForSignInError(code: string | null): string | null {
  if (code === null) return null;
  switch (code) {
    case 'access_denied':
      return 'Sign-in was cancelled. Pick a way to sign in when you’re ready.';
    case 'unable_to_create_user':
    case 'email_not_verified':
    case 'email_not_found':
      return NEEDS_VERIFIED_EMAIL;
    case 'early_access_only':
      return EARLY_ACCESS;
    case 'account_not_linked':
      return 'That address already has a Consola Cloud account. Sign in the way you did before, then try again.';
    default:
      return 'Sign-in didn’t finish. Try again.';
  }
}

/** The sentence for an emailed code that was not sent. */
export function messageForSendCodeRefusal(
  reason: Extract<SendCodeAnswer, { kind: 'refused' }>['reason'],
): string {
  switch (reason) {
    case 'invalid-email':
      return 'Enter an email address like name@company.com.';
    case 'early-access-only':
      return EARLY_ACCESS;
    case 'too-many-requests':
      return 'Too many codes asked for. Wait a minute and try again.';
    case 'unavailable':
      return NOT_ANSWERING;
  }
}

/** The sentence for an emailed code that did not sign the person in, and what to do next. */
export function messageForCodeRefusal(reason: CodeRefusal): string {
  switch (reason) {
    case 'wrong':
      return 'That code isn’t right. Check the email and type it again.';
    case 'expired':
      return 'That code has expired. Send a new one.';
    case 'too-many-tries':
      return 'Too many wrong codes. Send a new one.';
    case 'too-many-requests':
      return 'Too many sign-in attempts. Wait a minute and try again.';
    case 'unavailable':
      return NOT_ANSWERING;
  }
}

/** What the create form says, under each of its fields and for the form as a whole. */
export type WorkspaceFormMessages = {
  name?: string;
  slug?: string;
  form?: string;
};

const FOR_PROBLEM: Record<WorkspaceProblem, { field: 'name' | 'slug'; text: string }> = {
  name_missing: { field: 'name', text: 'Give the workspace a name.' },
  name_too_long: {
    field: 'name',
    text: `Keep the name to ${WORKSPACE_NAME_MAX} characters or fewer.`,
  },
  slug_invalid: {
    field: 'slug',
    text: `Use lowercase letters, digits and single dashes, up to ${WORKSPACE_SLUG_MAX} characters.`,
  },
};

/** The sentences for what the page's check, or the server, found wrong with the form. */
export function messagesForWorkspaceProblems(
  problems: readonly WorkspaceProblem[],
): WorkspaceFormMessages {
  const messages: WorkspaceFormMessages = {};
  for (const problem of problems) {
    const { field, text } = FOR_PROBLEM[problem];
    messages[field] ??= text;
  }
  return messages;
}

/** What the form says when the server did not create the workspace. */
export function messagesForCreateRefusal(
  answer: Extract<CreateWorkspaceAnswer, { kind: 'invalid' | 'slug-taken' | 'unavailable' }>,
): WorkspaceFormMessages {
  switch (answer.kind) {
    case 'invalid':
      return answer.problems.length > 0
        ? messagesForWorkspaceProblems(answer.problems)
        : { form: 'Consola Cloud didn’t accept this workspace. Check the details and try again.' };
    case 'slug-taken':
      return { slug: 'Another workspace already has this slug. Pick another.' };
    case 'unavailable':
      return { form: NOT_ANSWERING };
  }
}

/** The sentence for a workspace the server did not open. */
export function messageForSwitchFailure(
  answer: Extract<SwitchWorkspaceAnswer, { kind: 'not-found' | 'unavailable' }>,
): string {
  return answer.kind === 'not-found' ? 'You’re no longer in that workspace.' : NOT_ANSWERING;
}

/** What the switcher says when the person's workspaces could not be listed. */
export const WORKSPACES_UNAVAILABLE = 'Your workspaces couldn’t be loaded.';

/** What the create form says under the slug, before anything is wrong with it. */
export const SLUG_HINT = 'Lowercase letters, digits and dashes. No two workspaces share one.';

/** What the icon picker says when the icon could not be set. */
export function messageForIconFailure(
  answer: Extract<SetIconAnswer, { kind: 'not-allowed' | 'switched' | 'unavailable' }>,
): string {
  if (answer.kind === 'not-allowed') {
    return 'Only the workspace’s owners and admins can change its icon.';
  }
  return answer.kind === 'switched' ? messageForRefusal(answer) : NOT_ANSWERING;
}
