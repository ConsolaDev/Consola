import { describe, expect, it } from 'vitest';
import { createApi } from './api';
import {
  acceptInvitation,
  declineInvitation,
  loadMyInvitations,
  previewInvitation,
} from './invites';

const ORIGIN = 'http://cloud.test';

function reply(status: number, body: unknown) {
  const calls: Array<{ method: string; url: string; workspace: string | null }> = [];
  const client = createApi({
    baseUrl: ORIGIN,
    fetch: async (request) => {
      calls.push({
        method: request.method,
        url: request.url,
        workspace: request.headers.get('x-consola-workspace'),
      });
      return new Response(status === 204 ? null : JSON.stringify(body), { status });
    },
  });
  return Object.assign(client, { calls });
}

const down = createApi({
  baseUrl: ORIGIN,
  fetch: async () => {
    throw new TypeError('network');
  },
});

const workspace = {
  id: 'w1',
  name: 'Sprocket',
  slug: 'sprocket',
  region: 'eu',
  role: 'member',
  icon: null,
  canManage: false,
};
const preview = {
  state: 'pending',
  workspace: { name: 'Sprocket', icon: null },
  senderName: 'Ada',
  role: 'member',
  invitedEmail: 'j…@x.example',
  forYou: null,
};

describe('previewInvitation', () => {
  it('reads the invite, naming no workspace', async () => {
    const client = reply(200, preview);
    expect(await previewInvitation('t k', client)).toEqual(preview);
    expect(client.calls[0]).toMatchObject({
      method: 'GET',
      url: `${ORIGIN}/api/invitations/t%20k`,
      workspace: null,
    });
  });
  it('maps 404 and failures', async () => {
    expect(await previewInvitation('t', reply(404, { error: 'invitation_not_found' }))).toBe(
      'not-found',
    );
    expect(await previewInvitation('t', reply(500, {}))).toBe('unavailable');
    expect(await previewInvitation('t', down)).toBe('unavailable');
  });
});

describe('acceptInvitation', () => {
  it('joins by token or by id', async () => {
    const byToken = reply(200, { workspace });
    expect(await acceptInvitation({ token: 'abc' }, byToken)).toEqual({
      kind: 'joined',
      workspace,
    });
    expect(byToken.calls[0]).toMatchObject({
      method: 'POST',
      url: `${ORIGIN}/api/invitations/abc/accept`,
    });
    const byId = reply(200, { workspace });
    await acceptInvitation({ invitationId: 'i1' }, byId);
    expect(byId.calls[0]?.url).toBe(`${ORIGIN}/api/me/invitations/i1/accept`);
  });
  it('maps each refusal', async () => {
    expect(await acceptInvitation({ token: 'a' }, reply(401, { error: 'signed_out' }))).toEqual({
      kind: 'signed-out',
    });
    expect(
      await acceptInvitation(
        { token: 'a' },
        reply(403, { error: 'invitation_for_another_email', invitedEmail: 'j…@x.example' }),
      ),
    ).toEqual({ kind: 'for-another-email', invitedEmail: 'j…@x.example' });
    expect(
      await acceptInvitation(
        { token: 'a' },
        reply(410, { error: 'invitation_closed', state: 'expired' }),
      ),
    ).toEqual({ kind: 'closed', state: 'expired' });
    expect(
      await acceptInvitation({ token: 'a' }, reply(404, { error: 'invitation_not_found' })),
    ).toEqual({ kind: 'not-found' });
    expect(await acceptInvitation({ token: 'a' }, reply(403, { error: 'bad_origin' }))).toEqual({
      kind: 'unavailable',
    });
    expect(await acceptInvitation({ token: 'a' }, down)).toEqual({ kind: 'unavailable' });
  });
});

describe('declineInvitation', () => {
  it('declines, and maps the same refusals', async () => {
    const client = reply(204, null);
    expect(await declineInvitation({ token: 'abc' }, client)).toEqual({ kind: 'declined' });
    expect(client.calls[0]?.url).toBe(`${ORIGIN}/api/invitations/abc/decline`);
    expect(
      await declineInvitation(
        { invitationId: 'i1' },
        reply(410, { error: 'invitation_closed', state: 'revoked' }),
      ),
    ).toEqual({ kind: 'closed', state: 'revoked' });
    expect(await declineInvitation({ token: 'a' }, down)).toEqual({ kind: 'unavailable' });
  });
});

describe('loadMyInvitations', () => {
  it('lists, or is null', async () => {
    const mine = [
      {
        id: 'i1',
        workspace: { name: 'S', icon: null },
        senderName: null,
        role: 'member',
        expiresAt: '2026-12-01T00:00:00Z',
      },
    ];
    expect(await loadMyInvitations(reply(200, { invitations: mine }))).toEqual(mine);
    expect(await loadMyInvitations(reply(401, { error: 'signed_out' }))).toBeNull();
    expect(await loadMyInvitations(down)).toBeNull();
  });
});
