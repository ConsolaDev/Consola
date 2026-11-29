import type { components } from './apiContract';
import type { MeState } from './me';
import type { MyWorkspace } from './workspace';

/*
 * An invite to a workspace, as the page a link opens sees it (`#/invite/<token>`, whoever is
 * signed in) and as the person's own list of invites does. The API decides everything: whether
 * the invite still stands, whether it is for the person signed in, and who may answer it. The
 * page shows what it answers.
 */

type Schemas = components['schemas'];

/** An invite as its link shows it, with the address masked. */
export type InvitationPreview = Schemas['InvitationPreview'];
/** An invite the person may accept now, from their own list. */
export type MyInvitation = Schemas['MyInvitation'];
/** Where an invite stands once it is not pending. */
export type ClosedState = Exclude<InvitationPreview['state'], 'pending'>;

const INVITE_HASH = /^#\/invite\/([^/?]+)(?:[/?].*)?$/s;

/** The token an invite page's hash names, or null for any other hash or one that cannot decode. */
export function inviteTokenOfHash(hash: string): string | null {
  const match = INVITE_HASH.exec(hash);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
}

/** The hash of the invite page for `token`. */
export function hashOfInvite(token: string): string {
  return `#/invite/${encodeURIComponent(token)}`;
}

/** What the invite page shows. */
export type InvitePageView =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  | { kind: 'not-found' }
  | { kind: 'closed'; state: ClosedState; senderName: string | null; workspaceName: string }
  | { kind: 'sign-in'; preview: InvitationPreview }
  | { kind: 'join'; preview: InvitationPreview }
  | { kind: 'other-account'; preview: InvitationPreview; signedInAs: string };

/**
 * The page's view from what it knows. `me` and `preview` are null while unread. An invite that
 * is not pending is closed for everyone; a pending one asks a signed-out person to sign in, and
 * offers Join to a signed-in one it is for (`forYou`), or the other-account notice if it is not.
 */
export function invitePageView(facts: {
  me: MeState | null;
  preview: InvitationPreview | 'not-found' | 'unavailable' | null;
}): InvitePageView {
  const { me, preview } = facts;
  if (preview === 'not-found') return { kind: 'not-found' };
  if (preview === 'unavailable') return { kind: 'unavailable' };
  if (preview === null || me === null) return { kind: 'loading' };
  if (preview.state !== 'pending') {
    return {
      kind: 'closed',
      state: preview.state,
      senderName: preview.senderName,
      workspaceName: preview.workspace.name,
    };
  }
  if (me.kind === 'unavailable') return { kind: 'unavailable' };
  if (me.kind === 'signed-out') return { kind: 'sign-in', preview };
  if (preview.forYou === false) {
    return { kind: 'other-account', preview, signedInAs: me.me.user.email };
  }
  return { kind: 'join', preview };
}

/** What answering an invite came to. */
export type AcceptAnswer =
  | { kind: 'joined'; workspace: MyWorkspace }
  | { kind: 'for-another-email'; invitedEmail: string }
  | { kind: 'closed'; state: ClosedState }
  | { kind: 'not-found' }
  | { kind: 'signed-out' }
  | { kind: 'unavailable' };

/** What declining one came to: the same refusals, and nothing joined. */
export type DeclineAnswer = Exclude<AcceptAnswer, { kind: 'joined' }> | { kind: 'declined' };

/** Which invite to answer: by its link's token, or by its id in the person's own list. */
export type InviteBy = { token: string } | { invitationId: string };
