import { describe, expect, it } from 'vitest';
import {
  CLOSED_INVITATION_STATES,
  EMAIL_MAX,
  INVITATION_LIFETIME_MS,
  INVITATION_STATES,
  INVITE_LIMITS,
  INVITE_TOKEN_BYTES,
  invitationState,
  isInvitedPerson,
  judgeAcceptance,
  judgeDecline,
  maskEmail,
  normaliseEmail,
  sendLimitReached,
} from './invitation.js';

const now = new Date('2026-12-01T10:00:00Z');
const later = new Date('2026-12-05T10:00:00Z');

describe('values', () => {
  it('holds the spec numbers', () => {
    expect(INVITATION_LIFETIME_MS).toBe(7 * 24 * 60 * 60 * 1000);
    expect(INVITE_TOKEN_BYTES).toBe(32);
    expect(EMAIL_MAX).toBe(254);
    expect(INVITE_LIMITS).toEqual({
      perSender: 50,
      perWorkspace: 50,
      perInvitation: 3,
      pendingPerWorkspace: 200,
      windowMs: 24 * 60 * 60 * 1000,
    });
  });
});

describe('normaliseEmail', () => {
  it('trims and lowercases', () => {
    expect(normaliseEmail('  Cleo@Acme.Example ')).toEqual({
      ok: true,
      email: 'cleo@acme.example',
    });
  });
  it('refuses what is not an address', () => {
    for (const bad of ['', 'cleo', 'cleo@acme', 'a b@acme.example', '@acme.example', 42, null]) {
      expect(normaliseEmail(bad)).toEqual({ ok: false });
    }
  });
  it('refuses more than 254 characters', () => {
    const local = 'a'.repeat(EMAIL_MAX - '@acme.example'.length + 1);
    expect(normaliseEmail(`${local}@acme.example`)).toEqual({ ok: false });
    expect(normaliseEmail(`${local.slice(1)}@acme.example`).ok).toBe(true);
  });
});

describe('maskEmail', () => {
  it('keeps the first character and the domain', () => {
    expect(maskEmail('cleo@acme.example')).toBe('c…@acme.example');
  });
});

describe('invitationState', () => {
  const base = { expiresAt: later, role: 'admin' as const, senderRole: 'owner' as const };
  it('reads the stored status first', () => {
    expect(invitationState({ ...base, status: 'accepted' }, new Date('2027-01-01'))).toBe(
      'accepted',
    );
    expect(invitationState({ ...base, status: 'rejected' }, now)).toBe('declined');
    expect(invitationState({ ...base, status: 'canceled' }, now)).toBe('revoked');
  });
  it('is expired at and after its time', () => {
    expect(invitationState({ ...base, status: 'pending' }, later)).toBe('expired');
    expect(invitationState({ ...base, status: 'pending' }, new Date('2027-01-01'))).toBe('expired');
  });
  it('is pending before it', () => {
    expect(invitationState({ ...base, status: 'pending' }, now)).toBe('pending');
  });
  it('cannot be granted by a sender who is gone or demoted', () => {
    expect(invitationState({ ...base, status: 'pending', senderRole: null }, now)).toBe(
      'sender_cannot_grant',
    );
    expect(invitationState({ ...base, status: 'pending', senderRole: 'member' }, now)).toBe(
      'sender_cannot_grant',
    );
    expect(
      invitationState({ ...base, role: 'owner', status: 'pending', senderRole: 'admin' }, now),
    ).toBe('sender_cannot_grant');
  });
});

describe('judgeAcceptance', () => {
  const facts = {
    state: 'pending' as const,
    invitedEmail: 'cleo@acme.example',
    person: { email: 'Cleo@Acme.Example', emailVerified: true },
    alreadyMember: false,
  };
  it('joins', () => {
    expect(judgeAcceptance(facts)).toEqual({ kind: 'join' });
  });
  it('refuses another or unverified email first', () => {
    expect(
      judgeAcceptance({ ...facts, person: { email: 'x@acme.example', emailVerified: true } }),
    ).toEqual({ kind: 'for-another-email' });
    expect(
      judgeAcceptance({ ...facts, person: { ...facts.person, emailVerified: false } }),
    ).toEqual({ kind: 'for-another-email' });
    expect(
      judgeAcceptance({
        ...facts,
        state: 'revoked',
        alreadyMember: true,
        person: { email: 'x@acme.example', emailVerified: true },
      }),
    ).toEqual({ kind: 'for-another-email' });
  });
  it('knows a member of the workspace when pending or accepted', () => {
    expect(judgeAcceptance({ ...facts, alreadyMember: true })).toEqual({ kind: 'already-member' });
    expect(judgeAcceptance({ ...facts, alreadyMember: true, state: 'accepted' })).toEqual({
      kind: 'already-member',
    });
  });
  it('closes every other state', () => {
    for (const state of [
      'accepted',
      'declined',
      'revoked',
      'expired',
      'sender_cannot_grant',
    ] as const) {
      expect(judgeAcceptance({ ...facts, state })).toEqual({ kind: 'closed', state });
    }
    expect(judgeAcceptance({ ...facts, alreadyMember: true, state: 'revoked' })).toEqual({
      kind: 'closed',
      state: 'revoked',
    });
  });
});

describe('the states', () => {
  it('are pending, then every closed one', () => {
    expect(CLOSED_INVITATION_STATES).toEqual([
      'accepted',
      'declined',
      'revoked',
      'expired',
      'sender_cannot_grant',
    ]);
    expect(INVITATION_STATES).toEqual(['pending', ...CLOSED_INVITATION_STATES]);
  });
});

describe('isInvitedPerson', () => {
  const invitedEmail = 'cleo@acme.example';
  it('is the invited address, whatever its case, once verified', () => {
    expect(
      isInvitedPerson({
        invitedEmail,
        person: { email: 'Cleo@Acme.Example', emailVerified: true },
      }),
    ).toBe(true);
    expect(
      isInvitedPerson({
        invitedEmail,
        person: { email: 'Cleo@Acme.Example', emailVerified: false },
      }),
    ).toBe(false);
    expect(
      isInvitedPerson({
        invitedEmail,
        person: { email: 'cleo@acme.example.org', emailVerified: true },
      }),
    ).toBe(false);
  });
});

describe('judgeDecline', () => {
  const facts = {
    state: 'pending' as const,
    invitedEmail: 'cleo@acme.example',
    person: { email: 'Cleo@Acme.Example', emailVerified: true },
  };
  it('declines a pending invitation for the person', () => {
    expect(judgeDecline(facts)).toEqual({ kind: 'decline' });
  });
  it('refuses another or unverified email first', () => {
    expect(
      judgeDecline({
        ...facts,
        state: 'revoked',
        person: { email: 'x@acme.example', emailVerified: true },
      }),
    ).toEqual({ kind: 'for-another-email' });
    expect(judgeDecline({ ...facts, person: { ...facts.person, emailVerified: false } })).toEqual({
      kind: 'for-another-email',
    });
  });
  it('closes every other state', () => {
    for (const state of CLOSED_INVITATION_STATES) {
      expect(judgeDecline({ ...facts, state })).toEqual({ kind: 'closed', state });
    }
  });
});

describe('sendLimitReached', () => {
  const ok = { bySender: 49, byWorkspace: 49, byAddress: 2 };
  it('is open under every limit', () => {
    expect(sendLimitReached(ok)).toBe(false);
  });
  it('is reached by any one count', () => {
    expect(sendLimitReached({ ...ok, bySender: 50 })).toBe(true);
    expect(sendLimitReached({ ...ok, byWorkspace: 50 })).toBe(true);
    expect(sendLimitReached({ ...ok, byAddress: 3 })).toBe(true);
  });
});
