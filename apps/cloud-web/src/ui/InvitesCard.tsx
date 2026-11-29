import { DECLINE, INVITES_HEADING, inviteRowWords, JOIN } from '../domain/inviteMessages';
import type { MyInvitation } from '../domain/invites';
import { useInviteAnswers } from './useInviteAnswers';
import { WorkspaceIcon } from './WorkspaceIcon';

/**
 * The invites the person may accept now, each with Join and Decline, above the create form on
 * the narrow page; it shows even when the person is in no workspace. Nothing shows without one.
 */
export function InvitesCard({
  invites,
  reload,
}: {
  invites: MyInvitation[] | null;
  reload: () => Promise<void>;
}) {
  const { answer, pendingId, failure } = useInviteAnswers(reload);
  if (!invites || invites.length === 0) return null;

  return (
    <section className="card invites-card" aria-labelledby="invites-title">
      <h1 id="invites-title" className="heading">
        {INVITES_HEADING}
      </h1>
      <ul className="invites-list">
        {invites.map((invite) => (
          <li key={invite.id} className="invites-row">
            <span className="icon-slot">
              <WorkspaceIcon icon={invite.workspace.icon} name={invite.workspace.name} size={20} />
            </span>
            <span className="invites-text">
              <strong>{invite.workspace.name}</strong>
              <span className="muted">{inviteRowWords(invite.senderName, invite.role)}</span>
            </span>
            <span className="actions">
              <button
                type="button"
                className="button primary"
                disabled={pendingId !== null}
                onClick={() => void answer(invite, 'join')}
              >
                {JOIN}
              </button>
              <button
                type="button"
                className="button"
                disabled={pendingId !== null}
                onClick={() => void answer(invite, 'decline')}
              >
                {DECLINE}
              </button>
            </span>
          </li>
        ))}
      </ul>
      {failure && (
        <p className="error" role="alert">
          {failure}
        </p>
      )}
    </section>
  );
}
