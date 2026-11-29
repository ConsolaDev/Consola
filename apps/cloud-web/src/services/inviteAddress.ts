import { inviteTokenOfHash } from '../domain/invites';

/*
 * The invite page's place in the address bar: the hash `#/invite/<token>`, which an invite's
 * link opens, read like the Slack link page's (`slackAddress.ts`).
 */

/** The token of the invite page the address names, or null when it names none. */
export function currentInviteToken(): string | null {
  return inviteTokenOfHash(window.location.hash);
}

/** Hears every change of the address, with the invite token it names now. Returns what stops it. */
export function onInviteChange(listener: (token: string | null) => void): () => void {
  const heard = () => listener(currentInviteToken());
  window.addEventListener('hashchange', heard);
  return () => window.removeEventListener('hashchange', heard);
}

/** Leaves the invite page for the dashboard, in place of it in the history. */
export function leaveInvite(): void {
  window.location.replace('#/');
}
