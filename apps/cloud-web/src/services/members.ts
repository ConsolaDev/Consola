import type {
  InviteOutcome,
  ListedInvitation,
  ListedMember,
  MemberChange,
  MembersState,
  WorkspaceRole,
} from '../domain/members';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import type { Api, ApiOptions } from './api';
import { codeOf, UNAVAILABLE, workspaceCalls } from './workspaceCalls';
import type { Refusal } from './workspaceCalls';

/*
 * A workspace's members and their invites, from the API, for the workspace the page shows
 * (`workspaceCalls.ts`). Every call answers in domain types and never throws. Only a 401 means
 * signed out; anything a call does not expect is `unavailable`.
 */

type Workspace = { id: string };
type Answered = { error?: unknown; response: Response };

export type MembersService = {
  /** The members, their invites (only when the person may invite) and the teams. */
  loadMembers(workspace: Workspace): Promise<MembersState>;
  changeRole(workspace: Workspace, personId: string, role: WorkspaceRole): Promise<MemberChange>;
  remove(workspace: Workspace, personId: string): Promise<MemberChange>;
  leave(workspace: Workspace): Promise<MemberChange>;
  invite(
    workspace: Workspace,
    invite: { email: string; role: WorkspaceRole; teamIds: string[] },
  ): Promise<InviteOutcome>;
  resend(workspace: Workspace, invitationId: string): Promise<InviteOutcome>;
  newLink(workspace: Workspace, invitationId: string): Promise<InviteOutcome>;
  revoke(workspace: Workspace, invitationId: string): Promise<InviteOutcome>;
};

const ok = (answer: Answered) => answer.response.status >= 200 && answer.response.status < 300;

/** What a change's answer comes to, for the statuses the member routes share. */
function memberChangeOf(answer: Answered | Refusal): MemberChange {
  if ('kind' in answer) return answer;
  const { status } = answer.response;
  const code = codeOf(answer.error);
  if (ok(answer)) return { kind: 'changed' };
  if (status === 403 && code === 'not_allowed') return { kind: 'not-allowed' };
  if (status === 404 && code === 'member_not_found') return { kind: 'not-found' };
  if (status === 409 && code === 'last_owner') return { kind: 'last-owner' };
  return UNAVAILABLE;
}

/** The statuses every invite route shares. */
function inviteFailureOf(answer: Answered): InviteOutcome {
  const { status } = answer.response;
  const code = codeOf(answer.error);
  if (status === 400 && code === 'email_invalid') return { kind: 'email-invalid' };
  if (status === 400 && code === 'team_unknown') return { kind: 'unknown-team' };
  if (status === 403 && code === 'not_allowed') return { kind: 'not-allowed' };
  if (status === 404 && code === 'invitation_not_found') return { kind: 'not-found' };
  if (status === 429 && code === 'invite_limit') return { kind: 'limit' };
  if (status === 409) {
    if (code === 'already_member') return { kind: 'already-member' };
    if (code === 'invitation_expired') return { kind: 'expired' };
    const invitation = (answer.error as { invitation?: ListedInvitation } | undefined)?.invitation;
    if (code === 'already_invited' && invitation) return { kind: 'already-invited', invitation };
  }
  return UNAVAILABLE;
}

type Sent = { invitation: ListedInvitation; link: string; email: 'sent' | 'failed' | 'off' };

function sentOf(answer: Answered & { data?: unknown }): InviteOutcome {
  const data = answer.data as Sent | undefined;
  if (ok(answer) && data) {
    return { kind: 'invited', invitation: data.invitation, link: data.link, email: data.email };
  }
  return inviteFailureOf(answer);
}

/** The members service. The page uses `membersService`; a test builds its own. */
export function createMembersService(options: ApiOptions = {}): MembersService {
  const onWorkspace = workspaceCalls(options);

  async function change(
    workspaceId: string,
    call: (api: Api) => Promise<Answered>,
  ): Promise<MemberChange> {
    try {
      return memberChangeOf(await onWorkspace(workspaceId, call));
    } catch {
      return UNAVAILABLE;
    }
  }

  async function outcome(
    workspaceId: string,
    call: (api: Api) => Promise<Answered & { data?: unknown }>,
    read: (answer: Answered & { data?: unknown }) => InviteOutcome,
  ): Promise<InviteOutcome> {
    try {
      const answer = await onWorkspace(workspaceId, call);
      return 'kind' in answer ? answer : read(answer);
    } catch {
      return UNAVAILABLE;
    }
  }

  async function invitationsOf(workspaceId: string): Promise<ListedInvitation[] | Refusal> {
    const answer = await onWorkspace(workspaceId, (api) =>
      api.GET('/api/me/workspace/invitations'),
    );
    if ('kind' in answer) return answer;
    const { data, response } = answer;
    if (response.status === 200 && Array.isArray(data?.invitations)) return data.invitations;
    return UNAVAILABLE;
  }

  async function teamsOf(workspaceId: string): Promise<Team[] | Refusal> {
    const answer = await onWorkspace(workspaceId, (api) => api.GET('/api/teams'));
    if ('kind' in answer) return answer;
    const { data, response } = answer;
    if (response.status === 200 && Array.isArray(data?.teams)) return data.teams;
    return UNAVAILABLE;
  }

  return {
    async loadMembers(workspace) {
      try {
        const [list, teams] = await Promise.all([
          onWorkspace(workspace.id, (api) => api.GET('/api/me/workspace/members')),
          teamsOf(workspace.id),
        ]);
        if ('kind' in list) return list;
        if ('kind' in teams) return teams;
        const { data, response } = list;
        if (response.status !== 200 || !data || !Array.isArray(data.members)) return UNAVAILABLE;
        let invitations: ListedInvitation[] | null = null;
        if (data.canInvite) {
          const read = await invitationsOf(workspace.id);
          if ('kind' in read) return read;
          invitations = read;
        }
        const members: ListedMember[] = data.members;
        return {
          kind: 'listed',
          members,
          canInvite: data.canInvite,
          inviteRoles: data.inviteRoles,
          invitations,
          teams,
        };
      } catch {
        return UNAVAILABLE;
      }
    },

    changeRole(workspace, personId, role) {
      return change(workspace.id, (api) =>
        api.PATCH('/api/me/workspace/members/{personId}', {
          params: { path: { personId } },
          body: { role },
        }),
      );
    },

    remove(workspace, personId) {
      return change(workspace.id, (api) =>
        api.DELETE('/api/me/workspace/members/{personId}', { params: { path: { personId } } }),
      );
    },

    async leave(workspace) {
      try {
        const answer = await onWorkspace(workspace.id, (api) =>
          api.POST('/api/me/workspace/leave'),
        );
        if ('kind' in answer) return answer;
        if (answer.response.status === 200 && answer.data) {
          const next: MyWorkspace | null = answer.data.workspace;
          return { kind: 'left', workspace: next };
        }
        return memberChangeOf(answer);
      } catch {
        return UNAVAILABLE;
      }
    },

    invite(workspace, body) {
      return outcome(
        workspace.id,
        (api) => api.POST('/api/me/workspace/invitations', { body }),
        sentOf,
      );
    },

    resend(workspace, invitationId) {
      return outcome(
        workspace.id,
        (api) =>
          api.POST('/api/me/workspace/invitations/{invitationId}/resend', {
            params: { path: { invitationId } },
          }),
        sentOf,
      );
    },

    newLink(workspace, invitationId) {
      return outcome(
        workspace.id,
        (api) =>
          api.POST('/api/me/workspace/invitations/{invitationId}/link', {
            params: { path: { invitationId } },
          }),
        (answer) => {
          const data = answer.data as { invitation: ListedInvitation; link: string } | undefined;
          if (ok(answer) && data) {
            return { kind: 'linked', invitation: data.invitation, link: data.link };
          }
          return inviteFailureOf(answer);
        },
      );
    },

    revoke(workspace, invitationId) {
      return outcome(
        workspace.id,
        (api) =>
          api.DELETE('/api/me/workspace/invitations/{invitationId}', {
            params: { path: { invitationId } },
          }),
        (answer) => (ok(answer) ? { kind: 'revoked' } : inviteFailureOf(answer)),
      );
    },
  };
}

/** The page's members service. */
export const membersService = createMembersService();
