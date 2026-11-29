import { describe, expect, it } from 'vitest';
import {
  EMAIL_NOT_SENT,
  LAST_OWNER,
  invitationStateLabel,
  messageForInviteOutcome,
  messageForMemberChange,
  senderCannotGrant,
} from './memberMessages';
import type { ListedInvitation } from './members';

const invite = (over: Partial<ListedInvitation> = {}): ListedInvitation => ({
  id: 'i-1',
  email: 'ada@acme.test',
  role: 'member',
  state: 'pending',
  senderName: 'Grace',
  expiresAt: '2026-12-05T10:00:00.000Z',
  emailStatus: 'sent',
  canManage: true,
  ...over,
});
const NOW = new Date('2026-11-29T10:00:00.000Z');

describe('copy', () => {
  it('has the fixed sentences', () => {
    expect(EMAIL_NOT_SENT).toBe('Email not sent. Copy this link and send it yourself.');
    expect(LAST_OWNER).toBe('A workspace needs an owner. Make someone else an owner first.');
    expect(senderCannotGrant('owner')).toBe(
      'Sent by someone who can no longer invite as an owner. Resend it to keep it.',
    );
    expect(senderCannotGrant('admin')).toContain('as an admin.');
    expect(senderCannotGrant('member')).toContain('as a member.');
  });

  it('says nothing for what went through, and something for the rest', () => {
    expect(messageForMemberChange({ kind: 'changed' })).toBeNull();
    expect(messageForMemberChange({ kind: 'left', workspace: null })).toBeNull();
    expect(messageForMemberChange({ kind: 'last-owner' })).toBe(LAST_OWNER);
    expect(messageForMemberChange({ kind: 'not-found' })).toMatch(/isn’t a member/);
    expect(messageForMemberChange({ kind: 'switched' })).toMatch(/another workspace/);
    expect(messageForInviteOutcome({ kind: 'revoked' })).toBeNull();
    expect(messageForInviteOutcome({ kind: 'limit' })).toMatch(/Too many/);
    expect(messageForInviteOutcome({ kind: 'expired' })).toMatch(/Resend/);
    expect(messageForInviteOutcome({ kind: 'already-invited', invitation: invite() })).toContain(
      'ada@acme.test',
    );
    expect(messageForInviteOutcome({ kind: 'unavailable' })).toMatch(/isn’t answering/);
  });
});

describe('invitationStateLabel', () => {
  it('says when a pending invite expires, or that it has', () => {
    expect(invitationStateLabel(invite(), NOW)).toBe('Expires 5 Dec');
    expect(invitationStateLabel(invite({ state: 'expired' }), NOW)).toBe('Expired');
    expect(invitationStateLabel(invite({ expiresAt: '2026-11-01T00:00:00.000Z' }), NOW)).toBe(
      'Expired',
    );
  });

  it('says when the email did not go', () => {
    expect(invitationStateLabel(invite({ emailStatus: 'failed' }), NOW)).toBe('Email not sent');
    expect(invitationStateLabel(invite({ emailStatus: 'off' }), NOW)).toBe('Expires 5 Dec');
  });

  it('names the other states', () => {
    expect(invitationStateLabel(invite({ state: 'sender_cannot_grant' }), NOW)).toBe(
      'Needs a resend',
    );
    expect(invitationStateLabel(invite({ state: 'revoked' }), NOW)).toBe('Revoked');
  });
});
