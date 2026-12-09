import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import {
  acceptInvitation,
  declineInvitation,
  inviteToWorkspace,
  listInvitations,
  listMyInvitations,
  newInvitationLink,
  previewInvitation,
  resendInvitation,
  revokeInvitation,
} from '../../application/invitations.js';
import type {
  InvitationBy,
  InvitationRefusal,
  InviteePorts,
  InvitePorts,
  ListedInvitation,
} from '../../application/invitations.js';
import { describeMe } from '../../application/me.js';
import {
  changeMemberRole,
  leaveWorkspace,
  listActiveWorkspaceMembers,
  removeMember,
} from '../../application/members.js';
import type { MembersList } from '../../application/members.js';
import type {
  Clock,
  Departures,
  InvitationMailer,
  InvitationStore,
  InviteTokens,
  MembershipStore,
  MembershipWrites,
  PeopleStore,
  PreferencesStore,
  SessionStore,
  WorkspaceStore,
} from '../../application/ports.js';
import { readPreferences, setTheme } from '../../application/preferences.js';
import {
  createWorkspace,
  listMyWorkspaces,
  setActiveWorkspace,
  setWorkspaceIcon,
} from '../../application/workspaces.js';
import type { InvitationEmailStatus } from '../../domain/invitation.js';
import type { SignedIn } from '../../domain/person.js';
import type { Region } from '../../domain/region.js';
import type { SignInMethod } from '../../domain/signInMethods.js';
import {
  checkNewWorkspace,
  mayManageWorkspace,
  shownWorkspaceProblem,
} from '../../domain/workspace.js';
import type { MyWorkspace } from '../../domain/workspace.js';
import { WORKSPACE_HEADER } from '../../../shared/workspaceHeader.js';
import { addClientAddress } from './clientAddress.js';
import {
  deleteActiveWorkspaceInvitation,
  deleteActiveWorkspaceMember,
  getActiveWorkspaceInvitations,
  getActiveWorkspaceMembers,
  getInvitationPreview,
  getMe,
  getMyPreferences,
  getMyInvitations,
  getSignInMethods,
  listWorkspaces,
  patchActiveWorkspaceMember,
  postActiveWorkspaceInvitation,
  postInvitationAccept,
  postInvitationDecline,
  postInvitationLink,
  postInvitationResend,
  postLeaveActiveWorkspace,
  postMyInvitationAccept,
  postMyInvitationDecline,
  postWorkspace,
  putActiveWorkspace,
  putActiveWorkspaceIcon,
  putMyTheme,
} from './contract.js';

export { ACCOUNT_ROUTES } from './contract.js';

/** A workspace as the answers name it: with whether the person may change it (`canManage`). */
const workspaceAnswer = (workspace: MyWorkspace) => ({
  ...workspace,
  canManage: mayManageWorkspace(workspace.role),
});

/** The members answer, as the contract names it (`MembersList`): the use case's, less its kind. */
const membersAnswer = ({ members, canInvite, inviteRoles }: MembersList) => ({
  members,
  canInvite,
  inviteRoles,
});

/** The request's session, set by `requireSession` on the routes that need one. */
type WithSession = { Variables: { session: SignedIn } };

/** What accounts' routes are handed by the composition. */
export type AccountRouteDeps = {
  /**
   * Better Auth's own handler, handed every request under `/api/auth` whole, with the address it
   * came from at the end of `x-forwarded-for` (`addClientAddress`).
   */
  handleAuth: (request: Request) => Promise<Response>;
  /**
   * A request's session, or null when it has none (`currentSessionOf`). A read that extends the
   * session hands its renewed cookie to `setCookie`, a `Set-Cookie` line for the answer to carry.
   */
  currentSession: (headers: Headers, setCookie: (line: string) => void) => Promise<SignedIn | null>;
  /** The ways to sign in here (`offeredSignInMethods`), which the sign-in page offers. */
  signInMethods: readonly SignInMethod[];
  workspaces: WorkspaceStore;
  memberships: MembershipStore;
  membershipWrites: MembershipWrites;
  sessions: SessionStore;
  /** Whether a person's address is verified, as stored now: whose an invite is. */
  people: PeopleStore;
  /** A person's own settings: the theme they chose. */
  preferences: PreferencesStore;
  /** What the rest of the app does once someone is out of a workspace: ends their sessions. */
  departures: Departures;
  /** The deployment's region, which every new workspace is made in. */
  region: Region;
  invitations: InvitationStore;
  tokens: InviteTokens;
  /** Sends the invite emails; null when no email is configured, and then none is sent. */
  mailer: InvitationMailer | null;
  clock: Clock;
  /** The web app's address, which an invite's link opens. */
  publicUrl: string;
};

/**
 * Accounts' routes, on the app the composition hands in: sign-in (Better Auth's `/api/auth/*`,
 * handed to `handleAuth` whole), who is signed in, their workspaces and the active workspace's
 * members. Every route but sign-in is in the contract (`contract.ts`, `ACCOUNT_ROUTES`), which
 * TypeScript checks each answer against, and each asks a use case and maps its answer to a status
 * and a body.
 *
 * The app comes from the front door (`createFrontDoor`), which already answers a body that is not
 * JSON (400, or 415 without a JSON content type), a body of the wrong shape (400
 * `invalid_request`, unless a route says otherwise) and a change from another origin (403
 * `bad_origin`). On a route, the session check runs before the body is read, so a signed-out
 * request is 401 whatever it sends.
 */
export function registerAccountRoutes(app: OpenAPIHono, deps: AccountRouteDeps): void {
  const {
    handleAuth,
    currentSession,
    workspaces,
    memberships,
    membershipWrites,
    sessions,
    departures,
    region,
  } = deps;
  const invitePorts: InvitePorts = {
    memberships,
    invitations: deps.invitations,
    tokens: deps.tokens,
    mailer: deps.mailer,
    clock: deps.clock,
    publicUrl: deps.publicUrl,
  };
  const inviteePorts: InviteePorts = {
    memberships,
    invitations: deps.invitations,
    tokens: deps.tokens,
    sessions,
    people: deps.people,
    clock: deps.clock,
  };

  app.all('/api/auth/*', (c) => {
    addClientAddress(c.req.raw, c.env);
    return handleAuth(c.req.raw);
  });

  // A request's session, read for every route that needs one: the cookie a read renews goes on
  // the answer, so the browser's cookie lasts as long as the session.
  const sessionOf = (c: Context) =>
    currentSession(c.req.raw.headers, (line) => c.header('set-cookie', line, { append: true }));

  const requireSession = createMiddleware<WithSession>(async (c, next) => {
    const session = await sessionOf(c);
    if (!session) return c.json({ error: 'signed_out' }, 401);
    c.set('session', session);
    await next();
  });

  // After `requireSession`, on a route that acts on the active workspace: the page must name the
  // workspace it shows, and it must be the session's active one, so a page another tab switched
  // changes nothing in the other workspace.
  const requireShownWorkspace = createMiddleware<WithSession>(async (c, next) => {
    const header = c.req.header(WORKSPACE_HEADER)?.trim() ?? '';
    const problem = shownWorkspaceProblem(
      header === '' ? null : header,
      c.var.session.activeWorkspaceId,
    );
    if (problem === 'invalid_request') return c.json({ error: problem } as const, 400);
    if (problem !== null) return c.json({ error: problem } as const, 409);
    await next();
  });

  // Open to anyone: the sign-in page asks before anyone is signed in. It says only what is set
  // up, never who has an account.
  app.openapi(getSignInMethods, (c) => c.json({ methods: [...deps.signInMethods] }, 200));

  app.openapi(getMe, async (c) => {
    const answer = await describeMe(memberships, await sessionOf(c));
    if (answer.kind === 'signed-out') return c.json({ error: 'signed_out' } as const, 401);
    const { user, workspace } = answer.me;
    return c.json({ user, workspace: workspace && workspaceAnswer(workspace) }, 200);
  });

  app.openapi({ ...putActiveWorkspace, middleware: [requireSession] as const }, async (c) => {
    const answer = await setActiveWorkspace(
      { memberships, sessions },
      c.var.session,
      c.req.valid('json').workspaceId,
    );
    if (answer.kind === 'not-found') {
      return c.json({ error: 'workspace_not_found' } as const, 404);
    }
    return c.json(workspaceAnswer(answer.workspace), 200);
  });

  // The icon of the session's active workspace. Nothing in the request names the workspace or
  // the role: both are read from the database, and only the icon is written.
  app.openapi(
    { ...putActiveWorkspaceIcon, middleware: [requireSession, requireShownWorkspace] as const },
    async (c) => {
      const answer = await setWorkspaceIcon(
        { memberships, workspaces },
        c.var.session,
        c.req.valid('json'),
      );
      if (answer.kind === 'no-workspace') {
        return c.json({ error: 'no_active_workspace' } as const, 409);
      }
      if (answer.kind === 'not-a-member') return c.json({ error: 'not_a_member' } as const, 403);
      if (answer.kind === 'not-allowed') return c.json({ error: 'not_allowed' } as const, 403);
      if (answer.kind === 'invalid') return c.json({ error: answer.problem } as const, 400);
      return c.json(workspaceAnswer(answer.workspace), 200);
    },
  );

  // The asker's own settings. Nothing in the request names whose they are, and no workspace is
  // involved: they are the person's in every workspace.
  app.openapi({ ...getMyPreferences, middleware: [requireSession] as const }, async (c) =>
    c.json(await readPreferences(deps.preferences, c.var.session), 200),
  );

  app.openapi({ ...putMyTheme, middleware: [requireSession] as const }, async (c) => {
    const answer = await setTheme(deps.preferences, c.var.session, c.req.valid('json'));
    if (answer.kind === 'invalid') return c.json({ error: answer.problem } as const, 400);
    return c.json(answer.preferences, 200);
  });

  app.openapi(
    { ...getActiveWorkspaceMembers, middleware: [requireSession] as const },
    async (c) => {
      const answer = await listActiveWorkspaceMembers(memberships, c.var.session);
      if (answer.kind === 'no-workspace') {
        return c.json({ error: 'no_active_workspace' } as const, 409);
      }
      if (answer.kind === 'not-a-member') return c.json({ error: 'not_a_member' } as const, 403);
      return c.json(membersAnswer(answer), 200);
    },
  );

  // A change to one member of the session's active workspace. Neither the workspace nor anyone's
  // role comes from the request: both are read from the database, and the rules decide.
  app.openapi(
    {
      ...patchActiveWorkspaceMember,
      middleware: [requireSession, requireShownWorkspace] as const,
    },
    async (c) => {
      const answer = await changeMemberRole(
        { memberships, membershipWrites },
        c.var.session,
        c.req.valid('param').personId,
        c.req.valid('json'),
      );
      if (answer.kind === 'changed') return c.json(membersAnswer(answer), 200);
      return memberChangeRefused(c, answer.kind);
    },
  );

  app.openapi(
    {
      ...deleteActiveWorkspaceMember,
      middleware: [requireSession, requireShownWorkspace] as const,
    },
    async (c) => {
      const answer = await removeMember(
        { memberships, membershipWrites, departures },
        c.var.session,
        c.req.valid('param').personId,
      );
      if (answer.kind === 'removed') return c.json(membersAnswer(answer), 200);
      return memberChangeRefused(c, answer.kind);
    },
  );

  app.openapi(
    {
      ...postLeaveActiveWorkspace,
      middleware: [requireSession, requireShownWorkspace] as const,
    },
    async (c) => {
      const answer = await leaveWorkspace(
        { memberships, membershipWrites, sessions, departures },
        c.var.session,
      );
      if (answer.kind === 'no-workspace') {
        return c.json({ error: 'no_active_workspace' } as const, 409);
      }
      if (answer.kind === 'not-a-member') return c.json({ error: 'not_a_member' } as const, 403);
      if (answer.kind === 'last-owner') return c.json({ error: 'last_owner' } as const, 409);
      return c.json({ workspace: answer.workspace && workspaceAnswer(answer.workspace) }, 200);
    },
  );

  // The active workspace's invites. Neither the workspace nor anyone's role comes from the
  // request: both are read from the database, and the rules decide.
  app.openapi(
    {
      ...getActiveWorkspaceInvitations,
      middleware: [requireSession, requireShownWorkspace] as const,
    },
    async (c) => {
      const answer = await listInvitations(invitePorts, c.var.session);
      if (answer.kind === 'listed') return c.json({ invitations: answer.invitations }, 200);
      if (answer.kind === 'no-workspace') {
        return c.json({ error: 'no_active_workspace' } as const, 409);
      }
      return c.json(
        { error: answer.kind === 'not-a-member' ? 'not_a_member' : 'not_allowed' } as const,
        403,
      );
    },
  );

  app.openapi(
    {
      ...postActiveWorkspaceInvitation,
      middleware: [requireSession, requireShownWorkspace] as const,
    },
    async (c) => {
      const answer = await inviteToWorkspace(invitePorts, c.var.session, c.req.valid('json'));
      switch (answer.kind) {
        case 'invited':
          return c.json(inviteSent(answer), 201);
        case 'no-workspace':
          return c.json({ error: 'no_active_workspace' } as const, 409);
        case 'not-a-member':
          return c.json({ error: 'not_a_member' } as const, 403);
        case 'not-allowed':
          return c.json({ error: 'not_allowed' } as const, 403);
        case 'email-invalid':
          return c.json({ error: 'email_invalid' } as const, 400);
        case 'already-member':
          return c.json({ error: 'already_member' } as const, 409);
        case 'already-invited':
          return c.json({ error: 'already_invited', invitation: answer.invitation } as const, 409);
        case 'unknown-team':
          return c.json({ error: 'team_unknown' } as const, 400);
        case 'limit':
          return c.json({ error: 'invite_limit' } as const, 429);
      }
    },
  );

  app.openapi(
    { ...postInvitationResend, middleware: [requireSession, requireShownWorkspace] as const },
    async (c) => {
      const { invitationId } = c.req.valid('param');
      const answer = await resendInvitation(invitePorts, c.var.session, invitationId);
      switch (answer.kind) {
        case 'resent':
          return c.json(inviteSent(answer), 200);
        case 'limit':
          return c.json({ error: 'invite_limit' } as const, 429);
        default:
          return inviteRefused(c, answer.kind);
      }
    },
  );

  app.openapi(
    { ...postInvitationLink, middleware: [requireSession, requireShownWorkspace] as const },
    async (c) => {
      const { invitationId } = c.req.valid('param');
      const answer = await newInvitationLink(invitePorts, c.var.session, invitationId);
      if (answer.kind === 'linked') {
        return c.json({ invitation: answer.invitation, link: answer.link }, 200);
      }
      if (answer.kind === 'expired') return c.json({ error: 'invitation_expired' } as const, 409);
      return inviteRefused(c, answer.kind);
    },
  );

  app.openapi(
    {
      ...deleteActiveWorkspaceInvitation,
      middleware: [requireSession, requireShownWorkspace] as const,
    },
    async (c) => {
      const { invitationId } = c.req.valid('param');
      const answer = await revokeInvitation(invitePorts, c.var.session, invitationId);
      if (answer.kind === 'revoked') return c.body(null, 204);
      return inviteRefused(c, answer.kind);
    },
  );

  // An invite, as the person invited answers it: by its link's token or by its id. None of these
  // takes `x-consola-workspace`, since the person is not in the invite's workspace yet: whose an
  // invite is comes from their own verified address, never from the request.
  app.openapi(getInvitationPreview, async (c) => {
    const answer = await previewInvitation(
      inviteePorts,
      c.req.valid('param').token,
      await sessionOf(c),
    );
    if (answer.kind === 'not-found') {
      return c.json({ error: 'invitation_not_found' } as const, 404);
    }
    return c.json(answer.preview, 200);
  });

  const accept = async (c: Context<WithSession>, by: InvitationBy) => {
    const answer = await acceptInvitation(inviteePorts, c.var.session, by);
    if (answer.kind === 'joined') {
      return c.json({ workspace: workspaceAnswer(answer.workspace) }, 200);
    }
    return invitationAnswerRefused(c, answer);
  };
  const decline = async (c: Context<WithSession>, by: InvitationBy) => {
    const answer = await declineInvitation(inviteePorts, c.var.session, by);
    if (answer.kind === 'declined') return c.body(null, 204);
    return invitationAnswerRefused(c, answer);
  };

  app.openapi({ ...postInvitationAccept, middleware: [requireSession] as const }, (c) =>
    accept(c, { token: c.req.valid('param').token }),
  );
  app.openapi({ ...postInvitationDecline, middleware: [requireSession] as const }, (c) =>
    decline(c, { token: c.req.valid('param').token }),
  );

  app.openapi({ ...getMyInvitations, middleware: [requireSession] as const }, async (c) => {
    const answer = await listMyInvitations(inviteePorts, c.var.session);
    return c.json({ invitations: answer.invitations }, 200);
  });
  app.openapi({ ...postMyInvitationAccept, middleware: [requireSession] as const }, (c) =>
    accept(c, { invitationId: c.req.valid('param').invitationId }),
  );
  app.openapi({ ...postMyInvitationDecline, middleware: [requireSession] as const }, (c) =>
    decline(c, { invitationId: c.req.valid('param').invitationId }),
  );

  app.openapi({ ...listWorkspaces, middleware: [requireSession] as const }, async (c) =>
    c.json(
      {
        workspaces: (await listMyWorkspaces(memberships, c.var.session.person)).map(
          workspaceAnswer,
        ),
      },
      200,
    ),
  );

  app.openapi(
    { ...postWorkspace, middleware: [requireSession] as const },
    async (c) => {
      const answer = await createWorkspace(
        { workspaces, sessions },
        c.var.session,
        c.req.valid('json'),
        region,
      );
      if (answer.kind === 'invalid') {
        return c.json({ error: 'invalid_workspace', problems: answer.problems } as const, 400);
      }
      if (answer.kind === 'slug-taken') return c.json({ error: 'slug_taken' } as const, 409);
      return c.json(workspaceAnswer(answer.workspace), 201);
    },
    // A body of the wrong shape still gets every problem named: the rules say what they are.
    // The schema checks only types the rules check too, so the rules refuse whatever it does.
    (result, c) =>
      result.success
        ? undefined
        : c.req.json().then((sent: unknown) => {
            const checked = checkNewWorkspace(isObject(sent) ? sent : {});
            const problems = checked.ok ? [] : checked.problems;
            return c.json({ error: 'invalid_workspace', problems } as const, 400);
          }),
  );
}

/** The answer for an invite made or sent again, as the contract names it (`InviteSent`). */
const inviteSent = ({
  invitation,
  link,
  email,
}: {
  invitation: ListedInvitation;
  link: string;
  email: InvitationEmailStatus;
}) => ({ invitation, link, email });

/** How a change to an invite that was not made is answered, by why. */
function inviteRefused(
  c: Context,
  why: 'no-workspace' | 'not-a-member' | 'not-allowed' | 'not-found',
) {
  switch (why) {
    case 'no-workspace':
      return c.json({ error: 'no_active_workspace' } as const, 409);
    case 'not-a-member':
      return c.json({ error: 'not_a_member' } as const, 403);
    case 'not-allowed':
      return c.json({ error: 'not_allowed' } as const, 403);
    case 'not-found':
      return c.json({ error: 'invitation_not_found' } as const, 404);
  }
}

/** How an answer to an invite that changed nothing is answered, by why. */
function invitationAnswerRefused(c: Context, refusal: InvitationRefusal) {
  switch (refusal.kind) {
    case 'for-another-email':
      return c.json(
        { error: 'invitation_for_another_email', invitedEmail: refusal.invitedEmail } as const,
        403,
      );
    case 'closed':
      return c.json({ error: 'invitation_closed', state: refusal.state } as const, 410);
    case 'not-found':
      return c.json({ error: 'invitation_not_found' } as const, 404);
  }
}

/** How a change to one member that was not made is answered, by why. */
function memberChangeRefused(
  c: Context,
  why: 'no-workspace' | 'not-a-member' | 'member-not-found' | 'not-allowed' | 'last-owner',
) {
  switch (why) {
    case 'no-workspace':
      return c.json({ error: 'no_active_workspace' } as const, 409);
    case 'not-a-member':
      return c.json({ error: 'not_a_member' } as const, 403);
    case 'member-not-found':
      return c.json({ error: 'member_not_found' } as const, 404);
    case 'not-allowed':
      return c.json({ error: 'not_allowed' } as const, 403);
    case 'last-owner':
      return c.json({ error: 'last_owner' } as const, 409);
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
