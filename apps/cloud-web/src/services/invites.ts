import type {
  AcceptAnswer,
  ClosedState,
  DeclineAnswer,
  InvitationPreview,
  InviteBy,
  MyInvitation,
} from '../domain/invites';
import { createApi } from './api';
import type { Api } from './api';

/*
 * Invites, by their link and from the person's own list. None of these calls is about the
 * workspace the page shows (the person is not in the invite's workspace yet), so the client names
 * none. As in `api.ts`, only a 401 means signed out, and anything the call does not expect is
 * `unavailable`.
 */

const api = createApi();
const UNAVAILABLE = { kind: 'unavailable' } as const;
const CLOSED_STATES = new Set([
  'accepted',
  'declined',
  'revoked',
  'expired',
  'sender_cannot_grant',
]);

/** The invite a link names, as it stands; the session's person, if any, shapes `forYou`. */
export async function previewInvitation(
  token: string,
  client: Api = api,
): Promise<InvitationPreview | 'not-found' | 'unavailable'> {
  try {
    const { data, error, response } = await client.GET('/api/invitations/{token}', {
      params: { path: { token } },
    });
    if (response.status === 200 && data) return data;
    if (response.status === 404 && error?.error === 'invitation_not_found') return 'not-found';
    return 'unavailable';
  } catch {
    return 'unavailable';
  }
}

/** What a refused answer to an invite says, shared by Join and Decline. */
function refusal(
  status: number,
  error: { error?: string; invitedEmail?: string; state?: string } | undefined,
): Exclude<AcceptAnswer, { kind: 'joined' }> {
  if (status === 401) return { kind: 'signed-out' };
  if (status === 403 && error?.error === 'invitation_for_another_email') {
    return { kind: 'for-another-email', invitedEmail: String(error.invitedEmail) };
  }
  if (status === 404 && error?.error === 'invitation_not_found') return { kind: 'not-found' };
  if (
    status === 410 &&
    error?.error === 'invitation_closed' &&
    typeof error.state === 'string' &&
    CLOSED_STATES.has(error.state)
  ) {
    return { kind: 'closed', state: error.state as ClosedState };
  }
  return UNAVAILABLE;
}

/** Joins the workspace of an invite, which becomes the session's active one. */
export async function acceptInvitation(by: InviteBy, client: Api = api): Promise<AcceptAnswer> {
  try {
    const { data, error, response } =
      'token' in by
        ? await client.POST('/api/invitations/{token}/accept', {
            params: { path: { token: by.token } },
          })
        : await client.POST('/api/me/invitations/{invitationId}/accept', {
            params: { path: { invitationId: by.invitationId } },
          });
    if (response.status === 200 && data?.workspace) {
      return { kind: 'joined', workspace: data.workspace };
    }
    return refusal(response.status, error);
  } catch {
    return UNAVAILABLE;
  }
}

/** Declines an invite. */
export async function declineInvitation(by: InviteBy, client: Api = api): Promise<DeclineAnswer> {
  try {
    const { error, response } =
      'token' in by
        ? await client.POST('/api/invitations/{token}/decline', {
            params: { path: { token: by.token } },
          })
        : await client.POST('/api/me/invitations/{invitationId}/decline', {
            params: { path: { invitationId: by.invitationId } },
          });
    if (response.status === 204) return { kind: 'declined' };
    return refusal(response.status, error);
  } catch {
    return UNAVAILABLE;
  }
}

/** The invites the person may accept now, or null when they could not be read. */
export async function loadMyInvitations(client: Api = api): Promise<MyInvitation[] | null> {
  try {
    const { data, response } = await client.GET('/api/me/invitations');
    if (response.status !== 200 || !Array.isArray(data?.invitations)) return null;
    return data.invitations;
  } catch {
    return null;
  }
}
