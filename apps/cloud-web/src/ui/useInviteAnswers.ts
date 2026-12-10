import { useState } from 'react';
import { inviteListFailure } from '../domain/inviteMessages';
import type { MyInvitation } from '../domain/invites';
import { acceptInvitation, declineInvitation } from '../services/invites';
import { markInvitedWorkspace } from '../services/onboardingStore';

/**
 * Join and Decline for the invites in a person's own list (the workspace menu and the empty
 * page). Either one loads the page again (`reload`): after Join the server has made the
 * workspace the session's active one, so the dashboard opens on it; after Decline, or an invite
 * that is no longer open, the list is read again. `failure` says why an answer did not go through,
 * until the next answer or `dismiss`.
 */
export function useInviteAnswers(reload: () => Promise<void>) {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  async function answer(invite: MyInvitation, choice: 'join' | 'decline') {
    setPendingId(invite.id);
    setFailure(null);
    const by = { invitationId: invite.id };
    const result = await (choice === 'join' ? acceptInvitation(by) : declineInvitation(by));
    if (result.kind === 'unavailable') {
      setFailure(inviteListFailure('other'));
    } else {
      if (result.kind === 'joined') {
        markInvitedWorkspace(result.workspace.id);
      }
      if (
        result.kind === 'closed' ||
        result.kind === 'not-found' ||
        result.kind === 'for-another-email'
      ) {
        setFailure(inviteListFailure('closed'));
      }
      // Joined or declined, closed, gone or signed out: what the page shows has changed.
      await reload();
    }
    setPendingId(null);
  }

  return { answer, pendingId, failure, dismiss: () => setFailure(null) };
}
