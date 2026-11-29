import { describe, expect, it } from 'vitest';
import { createMembersService } from './members';

const ACME = { id: 'ws-acme' };
const actions = { roles: [], remove: false, leave: false };
const ada = {
  id: 'p-ada',
  name: 'Ada',
  email: 'ada@acme.test',
  image: null,
  role: 'owner',
  actions,
};
const general = {
  id: 't-1',
  name: 'General',
  first: true,
  memberIds: ['p-ada'],
  invitationIds: [],
};
const invitation = {
  id: 'i-1',
  email: 'new@acme.test',
  role: 'member',
  state: 'pending',
  senderName: 'Ada',
  expiresAt: '2026-12-05T10:00:00.000Z',
  emailStatus: 'sent',
  canManage: true,
};

type Answer = { status: number; body?: unknown };
type Seen = { method: string; path: string; workspace: string | null; body: string };

const json = ({ status, body }: Answer) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });

function harness(routes: Record<string, Answer> = {}, fail = false) {
  const seen: Seen[] = [];
  const service = createMembersService({
    baseUrl: 'http://web.test',
    fetch: async (request) => {
      if (fail) throw new Error('offline');
      const entry = {
        method: request.method,
        path: new URL(request.url).pathname,
        workspace: request.headers.get('x-consola-workspace'),
        body: await request.text(),
      };
      seen.push(entry);
      const answer =
        routes[`${entry.method} ${entry.path}`] ??
        (entry.path === '/api/teams'
          ? { status: 200, body: { teams: [general], canManage: true } }
          : undefined);
      return json(answer ?? { status: 404, body: { error: 'not_found' } });
    },
  });
  return { service, seen };
}

const members = (canInvite: boolean) => ({
  status: 200,
  body: { members: [ada], canInvite, inviteRoles: canInvite ? ['member'] : [] },
});

describe('loadMembers', () => {
  it('reads members, invites and teams for the workspace the page shows', async () => {
    const { service, seen } = harness({
      'GET /api/me/workspace/members': members(true),
      'GET /api/me/workspace/invitations': { status: 200, body: { invitations: [invitation] } },
    });
    expect(await service.loadMembers(ACME)).toEqual({
      kind: 'listed',
      members: [ada],
      canInvite: true,
      inviteRoles: ['member'],
      invitations: [invitation],
      teams: [general],
    });
    expect(seen.every((entry) => entry.workspace === 'ws-acme')).toBe(true);
  });

  it('does not ask a member for invites', async () => {
    const { service, seen } = harness({ 'GET /api/me/workspace/members': members(false) });
    const state = await service.loadMembers(ACME);
    expect(state).toMatchObject({ kind: 'listed', invitations: null });
    expect(seen.some((entry) => entry.path.endsWith('/invitations'))).toBe(false);
  });

  it('is switched, signed out or unavailable', async () => {
    expect(
      await harness({
        'GET /api/me/workspace/members': { status: 409, body: { error: 'workspace_switched' } },
      }).service.loadMembers(ACME),
    ).toEqual({ kind: 'switched' });
    expect(
      await harness({
        'GET /api/me/workspace/members': { status: 401, body: { error: 'signed_out' } },
      }).service.loadMembers(ACME),
    ).toEqual({ kind: 'signed-out' });
    expect(await harness({}, true).service.loadMembers(ACME)).toEqual({ kind: 'unavailable' });
  });
});

describe('changes to a member', () => {
  it('changes a role and removes, naming the workspace', async () => {
    const { service, seen } = harness({
      'PATCH /api/me/workspace/members/p-ada': members(true),
      'DELETE /api/me/workspace/members/p-ada': members(true),
    });
    expect(await service.changeRole(ACME, 'p-ada', 'admin')).toEqual({ kind: 'changed' });
    expect(await service.remove(ACME, 'p-ada')).toEqual({ kind: 'changed' });
    expect(seen[0]).toMatchObject({ method: 'PATCH', workspace: 'ws-acme' });
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual({ role: 'admin' });
  });

  it('maps each refusal', async () => {
    const answer = (status: number, error: string) =>
      harness({
        'DELETE /api/me/workspace/members/p-ada': { status, body: { error } },
      }).service.remove(ACME, 'p-ada');
    expect(await answer(409, 'last_owner')).toEqual({ kind: 'last-owner' });
    expect(await answer(403, 'not_allowed')).toEqual({ kind: 'not-allowed' });
    expect(await answer(404, 'member_not_found')).toEqual({ kind: 'not-found' });
    expect(await answer(409, 'workspace_switched')).toEqual({ kind: 'switched' });
  });

  it('leaves, answering the workspace the session opens now', async () => {
    const next = { id: 'ws-2', name: 'Two', slug: 'two', region: 'eu', role: 'member', icon: null };
    const { service } = harness({
      'POST /api/me/workspace/leave': { status: 200, body: { workspace: next } },
    });
    expect(await service.leave(ACME)).toMatchObject({ kind: 'left', workspace: { id: 'ws-2' } });
    expect(
      await harness({
        'POST /api/me/workspace/leave': { status: 409, body: { error: 'last_owner' } },
      }).service.leave(ACME),
    ).toEqual({ kind: 'last-owner' });
  });

  it('is unavailable when the fetch throws', async () => {
    expect(await harness({}, true).service.remove(ACME, 'p-ada')).toEqual({ kind: 'unavailable' });
  });
});

describe('invites', () => {
  const body = { email: 'new@acme.test', role: 'member' as const, teamIds: ['t-1'] };
  const post = (answer: Answer) =>
    harness({ 'POST /api/me/workspace/invitations': answer }).service.invite(ACME, body);

  it('invites, sending the body and the workspace', async () => {
    const { service, seen } = harness({
      'POST /api/me/workspace/invitations': {
        status: 201,
        body: { invitation, link: 'http://x/accept#t', email: 'failed' },
      },
    });
    expect(await service.invite(ACME, body)).toEqual({
      kind: 'invited',
      invitation,
      link: 'http://x/accept#t',
      email: 'failed',
    });
    expect(seen[0]).toMatchObject({ workspace: 'ws-acme' });
    expect(JSON.parse(seen[0]?.body ?? '')).toEqual(body);
  });

  it('maps each refusal', async () => {
    expect(await post({ status: 409, body: { error: 'already_invited', invitation } })).toEqual({
      kind: 'already-invited',
      invitation,
    });
    expect(await post({ status: 409, body: { error: 'already_member' } })).toEqual({
      kind: 'already-member',
    });
    expect(await post({ status: 429, body: { error: 'invite_limit' } })).toEqual({ kind: 'limit' });
    expect(await post({ status: 400, body: { error: 'email_invalid' } })).toEqual({
      kind: 'email-invalid',
    });
    expect(await post({ status: 400, body: { error: 'team_unknown' } })).toEqual({
      kind: 'unknown-team',
    });
    expect(await post({ status: 403, body: { error: 'not_allowed' } })).toEqual({
      kind: 'not-allowed',
    });
    expect(await post({ status: 409, body: { error: 'workspace_switched' } })).toEqual({
      kind: 'switched',
    });
  });

  it('resends, makes a new link and revokes', async () => {
    const path = '/api/me/workspace/invitations/i-1';
    const { service } = harness({
      [`POST ${path}/resend`]: { status: 200, body: { invitation, link: 'L1', email: 'sent' } },
      [`POST ${path}/link`]: { status: 200, body: { invitation, link: 'L2' } },
      [`DELETE ${path}`]: { status: 204 },
    });
    expect(await service.resend(ACME, 'i-1')).toMatchObject({ kind: 'invited', link: 'L1' });
    expect(await service.newLink(ACME, 'i-1')).toEqual({ kind: 'linked', invitation, link: 'L2' });
    expect(await service.revoke(ACME, 'i-1')).toEqual({ kind: 'revoked' });
  });

  it('maps a new link on an expired invite, a missing invite and a limit', async () => {
    const path = '/api/me/workspace/invitations/i-1';
    const { service } = harness({
      [`POST ${path}/link`]: { status: 409, body: { error: 'invitation_expired' } },
      [`POST ${path}/resend`]: { status: 429, body: { error: 'invite_limit' } },
      [`DELETE ${path}`]: { status: 404, body: { error: 'invitation_not_found' } },
    });
    expect(await service.newLink(ACME, 'i-1')).toEqual({ kind: 'expired' });
    expect(await service.resend(ACME, 'i-1')).toEqual({ kind: 'limit' });
    expect(await service.revoke(ACME, 'i-1')).toEqual({ kind: 'not-found' });
  });

  it('is unavailable when the fetch throws', async () => {
    expect(await harness({}, true).service.invite(ACME, body)).toEqual({ kind: 'unavailable' });
  });
});
