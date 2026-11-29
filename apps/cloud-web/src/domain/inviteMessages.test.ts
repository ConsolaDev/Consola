import { describe, expect, it } from 'vitest';
import { inviteListFailure, inviteRowWords, INVITES_LABEL, JOIN } from './inviteMessages';

describe('the invites list', () => {
  it('says who invited the person and as what', () => {
    expect(inviteRowWords('Ana', 'admin')).toBe('Ana invited you as an admin');
    expect(inviteRowWords(null, 'member')).toBe('Someone invited you as a member');
  });
  it('has its labels', () => {
    expect(INVITES_LABEL).toBe('Invites');
    expect(JOIN).toBe('Join');
  });
  it('says why an answer failed', () => {
    expect(inviteListFailure('closed')).toBe('This invite isn’t open any more.');
    expect(inviteListFailure('other')).toContain('isn’t answering');
  });
});
