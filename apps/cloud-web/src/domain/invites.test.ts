import { describe, expect, it } from 'vitest';
import { closedWords, inviteDetail, inviteTitle, otherAccountWords } from './inviteMessages';
import { hashOfInvite, inviteTokenOfHash, invitePageView } from './invites';
import type { InvitationPreview } from './invites';
import type { MeState } from './me';

const preview: InvitationPreview = {
  state: 'pending',
  workspace: { name: 'Sprocket', icon: null },
  senderName: 'Ada',
  role: 'member',
  invitedEmail: 'j…@sprocket.example',
  forYou: null,
};
const signedIn = (email: string): MeState => ({
  kind: 'signed-in',
  me: { user: { id: 'u', name: 'J', email, image: null }, workspace: null },
});

describe('inviteTokenOfHash', () => {
  it('reads the token', () => {
    expect(inviteTokenOfHash('#/invite/abc')).toBe('abc');
    expect(inviteTokenOfHash('#/invite/abc?x=1')).toBe('abc');
    expect(inviteTokenOfHash('#/invite/a%2Bb')).toBe('a+b');
  });
  it('is null for another hash or a bad escape', () => {
    expect(inviteTokenOfHash('#/overview')).toBeNull();
    expect(inviteTokenOfHash('#/invite/')).toBeNull();
    expect(inviteTokenOfHash('#/invite/%E0%A4%A')).toBeNull();
  });
  it('round-trips through hashOfInvite', () => {
    expect(inviteTokenOfHash(hashOfInvite('a/b+c'))).toBe('a/b+c');
  });
});

describe('invitePageView', () => {
  it('is loading until both are read', () => {
    expect(invitePageView({ me: null, preview })).toEqual({ kind: 'loading' });
    expect(invitePageView({ me: { kind: 'signed-out' }, preview: null })).toEqual({
      kind: 'loading',
    });
  });
  it('says not found and unavailable whoever is signed in', () => {
    expect(invitePageView({ me: null, preview: 'not-found' })).toEqual({ kind: 'not-found' });
    expect(invitePageView({ me: null, preview: 'unavailable' })).toEqual({ kind: 'unavailable' });
  });
  it('closes an invite that is not pending, for anyone', () => {
    expect(
      invitePageView({
        me: { kind: 'signed-out' },
        preview: { ...preview, state: 'revoked' },
      }),
    ).toEqual({ kind: 'closed', state: 'revoked', senderName: 'Ada', workspaceName: 'Sprocket' });
  });
  it('asks a signed-out person to sign in', () => {
    expect(invitePageView({ me: { kind: 'signed-out' }, preview })).toEqual({
      kind: 'sign-in',
      preview,
    });
  });
  it('offers Join to the person it is for', () => {
    const mine = { ...preview, forYou: true };
    expect(invitePageView({ me: signedIn('j@sprocket.example'), preview: mine })).toEqual({
      kind: 'join',
      preview: mine,
    });
  });
  it('names the other account when it is not for them', () => {
    const other = { ...preview, forYou: false };
    expect(invitePageView({ me: signedIn('x@y.example'), preview: other })).toEqual({
      kind: 'other-account',
      preview: other,
      signedInAs: 'x@y.example',
    });
  });
});

describe('the words', () => {
  it('names the sender, the role and the address', () => {
    expect(inviteTitle('Ada', 'Sprocket')).toBe('Ada invited you to Sprocket');
    expect(inviteTitle(null, 'Sprocket')).toBe('Someone invited you to Sprocket');
    expect(inviteDetail('admin', 'j…@x.example')).toBe('as an admin · for j…@x.example');
    expect(otherAccountWords('j…@x.example', 'a@b.example')).toBe(
      'This invite is for j…@x.example, and you’re signed in as a@b.example.',
    );
  });
  it('says who to ask for a new invite', () => {
    expect(closedWords('expired', 'Ada', 'Sprocket')).toBe(
      'This invite has expired. Ask Ada for a new one.',
    );
    expect(closedWords('accepted', 'Ada', 'Sprocket')).toBe(
      'This invite was already used. Ask Ada for a new one.',
    );
    expect(closedWords('sender_cannot_grant', 'Ada', 'Sprocket')).toContain(
      'Ask an admin of Sprocket for a new one.',
    );
    expect(closedWords('declined', null, 'Sprocket')).toBe(
      'This invite was declined. Ask an admin of Sprocket for a new one.',
    );
  });
});
