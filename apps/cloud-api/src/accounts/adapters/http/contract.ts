import { createRoute, z } from '@hono/zod-openapi';
import { WORKSPACE_HEADER } from '../../../shared/workspaceHeader.js';
import { WORKSPACE_ROLES } from '../../../shared/workspaceRole.js';
import {
  CLOSED_INVITATION_STATES,
  EMAIL_MAX,
  INVITATION_EMAIL_STATUSES,
  INVITATION_STATES,
  INVITE_LIMITS,
} from '../../domain/invitation.js';
import { THEMES } from '../../domain/preferences.js';
import { REGIONS } from '../../domain/region.js';
import { SIGN_IN_METHODS } from '../../domain/signInMethods.js';
import {
  WORKSPACE_NAME_MAX,
  WORKSPACE_PROBLEMS,
  WORKSPACE_SLUG_MAX,
} from '../../domain/workspace.js';
import { WORKSPACE_ICONS } from '../../domain/workspaceIcon.js';

/**
 * Accounts' part of the API's contract: every route accounts serves (Better Auth's `/api/auth/*`
 * aside), what it takes and every answer it gives. `app.ts` implements these routes, and
 * TypeScript checks each handler's answers against them. The app's `openapi.json` is generated
 * from every part's routes, and the web app's client is generated from that.
 *
 * Answers are strict objects: the HTTP suite checks every body it gets against them, so a field
 * the contract does not name fails a test. Request bodies are checked for their shape only, never
 * for the domain's rules, so a schema here is never stricter than the rule behind it:
 * `checkNewWorkspace` names a new workspace's problems, whatever its schema says.
 */

export const Person = z
  .strictObject({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    image: z.string().nullable(),
  })
  .openapi('Person');

export const MyWorkspace = z
  .strictObject({
    id: z.string(),
    name: z.string(),
    slug: z.string(),
    region: z.enum(REGIONS),
    role: z.enum(WORKSPACE_ROLES),
    icon: z.union([z.enum(WORKSPACE_ICONS), z.null()]).openapi({
      description:
        'The icon the workspace wears, by the desktop app’s ids; null for none, which shows ' +
        'its initial.',
    }),
    canManage: z.boolean().openapi({
      description: 'Whether the person may change how the workspace looks (an owner or admin).',
    }),
  })
  .openapi('MyWorkspace', { description: 'A workspace as one of its members sees it.' });

export const Me = z
  .strictObject({ user: Person, workspace: z.union([MyWorkspace, z.null()]) })
  .openapi('Me', { description: 'Who is signed in, and their session’s active workspace.' });

export const NewWorkspace = z
  .object({ name: z.string(), slug: z.string() })
  .openapi('NewWorkspace', {
    description:
      `A name (trimmed, at most ${WORKSPACE_NAME_MAX} characters) and a slug of lowercase letters ` +
      `and digits with single dashes between (at most ${WORKSPACE_SLUG_MAX}). The workspace is ` +
      'made in the deployment’s region, which no request names.',
  });

export const ActiveWorkspace = z.object({ workspaceId: z.string() }).openapi('ActiveWorkspace');

const failure = <const Code extends string>(code: Code) =>
  z.strictObject({ error: z.literal(code) });

export const InvalidWorkspace = z
  .strictObject({
    error: z.literal('invalid_workspace'),
    problems: z.array(z.enum(WORKSPACE_PROBLEMS)),
  })
  .openapi('InvalidWorkspace', { description: 'Every problem, in the order the rules name them.' });

const json = <Schema extends z.ZodType>(schema: Schema, description: string) => ({
  content: { 'application/json': { schema } },
  description,
});

const signedOut = json(failure('signed_out'), 'Nobody is signed in.');
const badOrigin = json(failure('bad_origin'), 'The change did not come from the web app.');
const invalidRequest = json(failure('invalid_request'), 'The body is not what the route takes.');
const unsupportedMediaType = json(
  failure('unsupported_media_type'),
  'The body is not JSON (`Content-Type: application/json`).',
);

const body = <Schema extends z.ZodType>(schema: Schema) => ({
  body: { content: { 'application/json': { schema } }, required: true },
});

export const SignInMethods = z
  .strictObject({
    methods: z.array(z.enum(SIGN_IN_METHODS)).openapi({
      description:
        'The ways to sign in here, in the order the page offers them: Google always, GitHub ' +
        'when its sign-in app is configured, and a code sent by email when email is.',
    }),
  })
  .openapi('SignInMethods', {
    description: 'How a person may sign in, or sign up: each way does both.',
  });

export const getSignInMethods = createRoute({
  method: 'get',
  path: '/api/sign-in/methods',
  summary: 'The ways to sign in here',
  responses: { 200: json(SignInMethods, 'The ways this deployment offers, for anyone.') },
});

export const getMe = createRoute({
  method: 'get',
  path: '/api/me',
  summary: 'Who is signed in',
  responses: { 200: json(Me, 'The person and their active workspace.'), 401: signedOut },
});

export const putActiveWorkspace = createRoute({
  method: 'put',
  path: '/api/me/workspace',
  summary: 'Make one of my workspaces active',
  request: body(ActiveWorkspace),
  responses: {
    200: json(MyWorkspace, 'The workspace now active.'),
    400: invalidRequest,
    401: signedOut,
    403: badOrigin,
    404: json(
      failure('workspace_not_found'),
      'No workspace of the person’s has that id, whether or not one exists.',
    ),
    415: unsupportedMediaType,
  },
});

export const WorkspaceIconChange = z
  .object({ icon: z.union([z.string(), z.null()]) })
  .openapi('WorkspaceIconChange', {
    description: 'An icon from the desktop app’s set, or null to take the icon off.',
  });

export const putActiveWorkspaceIcon = createRoute({
  method: 'put',
  path: '/api/me/workspace/icon',
  summary: "Set or clear my active workspace's icon",
  description:
    'Only an owner or an admin of the workspace may. It changes the icon alone, never the ' +
    `workspace’s name, slug or region. Takes \`${WORKSPACE_HEADER}\`: the workspace the page ` +
    'shows, which must be the session’s active one.',
  request: body(WorkspaceIconChange),
  responses: {
    200: json(MyWorkspace, 'The workspace, wearing the icon it was given.'),
    400: {
      content: {
        'application/json': {
          schema: z.union([failure('icon_unknown'), failure('invalid_request')]),
        },
      },
      description: `The icon is not one of the set, the body is not what the route takes, or there is no \`${WORKSPACE_HEADER}\` header.`,
    },
    401: signedOut,
    403: {
      content: {
        'application/json': {
          schema: z.union([failure('not_a_member'), failure('not_allowed'), failure('bad_origin')]),
        },
      },
      description:
        'The person is not in the workspace, is a member who may not change it, or the change ' +
        'did not come from the web app.',
    },
    409: {
      content: {
        'application/json': {
          schema: z.union([failure('no_active_workspace'), failure('workspace_switched')]),
        },
      },
      description:
        'The session has no active workspace, or the page shows another one than the session’s ' +
        '(another tab switched it).',
    },
    415: unsupportedMediaType,
  },
});

export const Preferences = z
  .strictObject({
    theme: z.enum(THEMES).openapi({
      description:
        'How Consola’s pages look to the person: `system` follows their computer, `light` and ' +
        '`dark` hold whatever it asks for. The desktop app’s ids.',
    }),
  })
  .openapi('Preferences', {
    description:
      'A person’s own settings, kept on their account: the same in every workspace and every ' +
      'browser they sign in on.',
  });

export const ThemeChange = z.object({ theme: z.string() }).openapi('ThemeChange', {
  description: 'One of the themes (`system`, `light` or `dark`).',
});

export const getMyPreferences = createRoute({
  method: 'get',
  path: '/api/me/preferences',
  summary: 'My own settings',
  description:
    'They are the person’s, not a workspace’s, so a session with no workspace open has them too. ' +
    'Someone who never chose has the defaults.',
  responses: { 200: json(Preferences, 'The person’s settings.'), 401: signedOut },
});

export const putMyTheme = createRoute({
  method: 'put',
  path: '/api/me/preferences/theme',
  summary: 'Choose how Consola’s pages look to me',
  description:
    'It changes the theme alone, on the asker’s own account. It names no workspace, so it takes ' +
    `no \`${WORKSPACE_HEADER}\`.`,
  request: body(ThemeChange),
  responses: {
    200: json(Preferences, 'The person’s settings, wearing the theme they chose.'),
    400: {
      content: {
        'application/json': {
          schema: z.union([failure('theme_unknown'), failure('invalid_request')]),
        },
      },
      description: 'The theme is not one of the three, or the body is not what the route takes.',
    },
    401: signedOut,
    403: badOrigin,
    415: unsupportedMediaType,
  },
});

export const WorkspaceMember = z
  .strictObject({
    id: z.string(),
    name: z.string(),
    email: z.string(),
    image: z.union([z.string(), z.null()]),
    role: z.enum(WORKSPACE_ROLES),
  })
  .openapi('WorkspaceMember', {
    description: 'A member of a workspace, as its other members see them.',
  });

export const ListedMember = z
  .strictObject({
    ...WorkspaceMember.shape,
    actions: z.strictObject({
      roles: z.array(z.enum(WORKSPACE_ROLES)),
      remove: z.boolean(),
      leave: z.boolean(),
    }),
  })
  .openapi('ListedMember', {
    description:
      'A member, with what the person asking may do with them: the roles they may set them to, ' +
      'whether they may remove them, and whether it is their own row to leave.',
  });

export const MembersList = z
  .strictObject({
    members: z.array(ListedMember),
    canInvite: z.boolean(),
    inviteRoles: z.array(z.enum(WORKSPACE_ROLES)),
  })
  .openapi('MembersList', {
    description:
      'The members, with their roles and what the person may do with each, and whether and as ' +
      'which roles they may invite.',
  });

export const getActiveWorkspaceMembers = createRoute({
  method: 'get',
  path: '/api/me/workspace/members',
  summary: "My active workspace's members, in the order they joined",
  description:
    'Every member of the workspace may list them. A person is named by the id the rest of ' +
    'the API knows them by (`id`), so the web app can put a name to the ids other answers hold.',
  responses: {
    200: json(MembersList, 'The members, and what the person may do with each.'),
    401: signedOut,
    403: json(
      failure('not_a_member'),
      'The person is not in the workspace their session names, any more or ever.',
    ),
    409: json(failure('no_active_workspace'), 'The session has no active workspace.'),
  },
});

export const MemberRoleChange = z
  .object({ role: z.enum(WORKSPACE_ROLES) })
  .openapi('MemberRoleChange', { description: 'The role the member is to have.' });

const memberParams = z.object({
  personId: z
    .string()
    .openapi({ param: { name: 'personId', in: 'path' }, description: "The member's id." }),
});

const shownWorkspace =
  `Takes \`${WORKSPACE_HEADER}\`: the workspace the page shows, which must be the session’s ` +
  'active one.';

const noHeader = `There is no \`${WORKSPACE_HEADER}\` header.`;

/** A change to one member of the active workspace, refused before or by its rules. */
const memberChangeRefused = (own: string, badRequest = noHeader) => ({
  400: json(failure('invalid_request'), badRequest),
  401: signedOut,
  403: {
    content: {
      'application/json': {
        schema: z.union([failure('not_a_member'), failure('not_allowed'), failure('bad_origin')]),
      },
    },
    description:
      `The person is not in the workspace (\`not_a_member\`), may not ${own} ` +
      '(`not_allowed`), or the change did not come from the web app (`bad_origin`).',
  },
  404: json(
    failure('member_not_found'),
    'The workspace has no member with that id, whether or not they are in another.',
  ),
  409: {
    content: {
      'application/json': {
        schema: z.union([
          failure('no_active_workspace'),
          failure('workspace_switched'),
          failure('last_owner'),
        ]),
      },
    },
    description:
      'The session has no active workspace, the page shows another one than the session’s ' +
      '(another tab switched it), or the change would leave the workspace with no owner ' +
      '(`last_owner`).',
  },
});

export const patchActiveWorkspaceMember = createRoute({
  method: 'patch',
  path: '/api/me/workspace/members/{personId}',
  summary: 'Give a member of my active workspace another role',
  description:
    'An owner may give anyone any role; an admin may give anyone but an owner the admin or ' +
    'member role; a member may change no role. The last owner keeps theirs. ' +
    shownWorkspace,
  request: { params: memberParams, ...body(MemberRoleChange) },
  responses: {
    200: json(MembersList, 'The members, with the change made.'),
    ...memberChangeRefused(
      'give the member that role',
      `The body is not what the route takes, or there is no \`${WORKSPACE_HEADER}\` header.`,
    ),
    415: unsupportedMediaType,
  },
});

export const deleteActiveWorkspaceMember = createRoute({
  method: 'delete',
  path: '/api/me/workspace/members/{personId}',
  summary: 'Remove a member from my active workspace',
  description:
    'An owner may remove anyone else, an admin anyone else but an owner, and a member no one; ' +
    'nobody removes themselves (they leave instead), and the last owner stays. The member is ' +
    'taken out of every team of the workspace and their Slack links there go, and their cloud ' +
    `sessions there end. ${shownWorkspace}`,
  request: { params: memberParams },
  responses: {
    200: json(MembersList, 'The members left.'),
    ...memberChangeRefused('remove that member, themselves included'),
  },
});

export const LeftWorkspace = z
  .strictObject({ workspace: z.union([MyWorkspace, z.null()]) })
  .openapi('LeftWorkspace', {
    description: 'The workspace the person’s session opens now, or null when they are in none.',
  });

export const postLeaveActiveWorkspace = createRoute({
  method: 'post',
  path: '/api/me/workspace/leave',
  summary: 'Leave my active workspace',
  description:
    'Anyone may leave but the last owner. The person is taken out of every team of the ' +
    'workspace and their Slack links there go, and their cloud sessions there end. Their ' +
    'session then opens the workspace a new session would, or none. ' +
    shownWorkspace,
  responses: {
    200: json(LeftWorkspace, 'The person is out of the workspace.'),
    400: json(failure('invalid_request'), noHeader),
    401: signedOut,
    403: {
      content: {
        'application/json': { schema: z.union([failure('not_a_member'), failure('bad_origin')]) },
      },
      description:
        'The person is not in the workspace (`not_a_member`), or the change did not come from ' +
        'the web app (`bad_origin`).',
    },
    409: {
      content: {
        'application/json': {
          schema: z.union([
            failure('no_active_workspace'),
            failure('workspace_switched'),
            failure('last_owner'),
          ]),
        },
      },
      description:
        'The session has no active workspace, the page shows another one than the session’s ' +
        '(another tab switched it), or the person is the workspace’s last owner (`last_owner`).',
    },
  },
});

export const ListedInvitation = z
  .strictObject({
    id: z.string(),
    email: z.string().openapi({ description: 'The address invited, trimmed and lowercase.' }),
    role: z.enum(WORKSPACE_ROLES),
    state: z.enum(INVITATION_STATES).openapi({
      description:
        'Where the invite stands: `expired` past its expiry, `sender_cannot_grant` once its ' +
        'sender is out of the workspace or no longer holds a role that may invite as `role` ' +
        '(a resend makes the presser its sender).',
    }),
    senderName: z.union([z.string(), z.null()]).openapi({
      description: 'Who sent it last: who made it, or who last resent it or made a new link.',
    }),
    expiresAt: z.string().openapi({ description: 'When it expires, as an ISO time.' }),
    emailStatus: z.enum(INVITATION_EMAIL_STATUSES).openapi({
      description:
        'How the email with its current link went: `sent`, `failed`, or `off` when no email ' +
        'carries it (no email is configured, a resend went without one, or a new link was made).',
    }),
    canManage: z.boolean().openapi({
      description:
        'Whether the person may resend it, make a new link for it, or revoke it: an owner any, ' +
        'an admin any but an owner’s.',
    }),
  })
  .openapi('ListedInvitation', { description: 'A pending invite, as an owner or admin sees it.' });

export const InviteRequest = z
  .object({
    email: z.string(),
    role: z.enum(WORKSPACE_ROLES),
    teamIds: z.array(z.string()).max(50).default([]),
  })
  .openapi('InviteRequest', {
    description:
      `An address (at most ${EMAIL_MAX} characters once trimmed), the role to join as (at most ` +
      'the inviter’s own; an admin never invites an owner), and the teams of the workspace to ' +
      'join, each held once however often it is named.',
  });

const InviteLink = z.string().openapi({
  description:
    'The link that opens the invite, holding its token: the only place the token is. A new one ' +
    'stops the earlier link working.',
});

export const InviteSent = z
  .strictObject({
    invitation: ListedInvitation,
    link: InviteLink,
    email: z.enum(INVITATION_EMAIL_STATUSES).openapi({
      description:
        'How its email went: `sent`, `failed` (the invite stands; hand the link on), or `off` ' +
        'when no email is configured.',
    }),
  })
  .openapi('InviteSent', { description: 'An invite made or sent again, with its link.' });

export const InviteLinked = z
  .strictObject({ invitation: ListedInvitation, link: InviteLink })
  .openapi('InviteLinked', { description: 'An invite with a new link, which no email carried.' });

export const AlreadyInvited = z
  .strictObject({ error: z.literal('already_invited'), invitation: ListedInvitation })
  .openapi('AlreadyInvited', {
    description: 'The address has a pending invite already (expired or not): it is this one.',
  });

const invitationParams = z.object({
  invitationId: z
    .string()
    .openapi({ param: { name: 'invitationId', in: 'path' }, description: "The invite's id." }),
});

/** The answers every invite route shares: signed out, the shown workspace's, and the caller's. */
const inviteRefused = (own: string, change: boolean) => ({
  401: signedOut,
  403: {
    content: {
      'application/json': {
        schema: change
          ? z.union([failure('not_a_member'), failure('not_allowed'), failure('bad_origin')])
          : z.union([failure('not_a_member'), failure('not_allowed')]),
      },
    },
    description:
      `The person is not in the workspace (\`not_a_member\`), or may not ${own} ` +
      `(\`not_allowed\`)${change ? ', or the change did not come from the web app (`bad_origin`)' : ''}.`,
  },
});

const notInvited = json(
  failure('invitation_not_found'),
  'The workspace has no pending invite with that id, whether or not another workspace does.',
);

const inviteLimit = json(
  failure('invite_limit'),
  `Another email would pass a limit (each 24 hours: ${INVITE_LIMITS.perSender} from one ` +
    `person, ${INVITE_LIMITS.perWorkspace} from one workspace, ${INVITE_LIMITS.perAddress} ` +
    'to one address in a workspace, revoked invites included), or the workspace has ' +
    `${INVITE_LIMITS.pendingPerWorkspace} pending invites.`,
);

const switchedOrNone = {
  content: {
    'application/json': {
      schema: z.union([failure('no_active_workspace'), failure('workspace_switched')]),
    },
  },
  description:
    'The session has no active workspace, or the page shows another one than the session’s ' +
    '(another tab switched it).',
};

export const getActiveWorkspaceInvitations = createRoute({
  method: 'get',
  path: '/api/me/workspace/invitations',
  summary: "My active workspace's pending invites, newest first",
  description: `Owners and admins may list them; expired ones are listed too. ${shownWorkspace}`,
  responses: {
    200: json(
      z.strictObject({ invitations: z.array(ListedInvitation) }).openapi('InvitationsList'),
      'The pending invites, each with where it stands and what the person may do with it.',
    ),
    400: json(failure('invalid_request'), noHeader),
    ...inviteRefused('see them (a member)', false),
    409: switchedOrNone,
  },
});

export const postActiveWorkspaceInvitation = createRoute({
  method: 'post',
  path: '/api/me/workspace/invitations',
  summary: 'Invite someone to my active workspace',
  description:
    'An owner may invite as any role, an admin as an admin or a member, and a member not at ' +
    'all. The invite lasts a week, and its email is sent when email is configured. ' +
    shownWorkspace,
  request: body(InviteRequest),
  responses: {
    201: json(InviteSent, 'The invite, with its link and how its email went.'),
    400: {
      content: {
        'application/json': {
          schema: z.union([
            failure('invalid_request'),
            failure('email_invalid'),
            failure('team_unknown'),
          ]),
        },
      },
      description:
        'The address is not one (`email_invalid`), a team is not one of the workspace’s ' +
        `(\`team_unknown\`), or the body is not what the route takes or there is no \`${WORKSPACE_HEADER}\` header (\`invalid_request\`).`,
    },
    ...inviteRefused('invite as that role', true),
    409: {
      content: {
        'application/json': {
          schema: z.union([
            failure('no_active_workspace'),
            failure('workspace_switched'),
            failure('already_member'),
            AlreadyInvited,
          ]),
        },
      },
      description:
        'The session has no active workspace, the page shows another one than the session’s ' +
        '(another tab switched it), someone with that address is a member (`already_member`), ' +
        'or the address has a pending invite (`already_invited`, with it).',
    },
    415: unsupportedMediaType,
    429: inviteLimit,
  },
});

export const postInvitationResend = createRoute({
  method: 'post',
  path: '/api/me/workspace/invitations/{invitationId}/resend',
  summary: 'Send a pending invite again',
  description:
    'A new link (the earlier one stops working), a new week, and the person as its sender, ' +
    'then its email when email is configured. An expired invite is pending again once resent, ' +
    'so the workspace’s pending limit counts for it. An owner may resend any invite, an admin ' +
    `any but an owner’s. ${shownWorkspace}`,
  request: { params: invitationParams },
  responses: {
    200: json(InviteSent, 'The invite, with its new link and how its email went.'),
    400: json(failure('invalid_request'), noHeader),
    ...inviteRefused('resend it', true),
    404: notInvited,
    409: switchedOrNone,
    429: inviteLimit,
  },
});

export const postInvitationLink = createRoute({
  method: 'post',
  path: '/api/me/workspace/invitations/{invitationId}/link',
  summary: 'Make a new link for a pending invite',
  description:
    'For the person to hand on themselves: the earlier link stops working and they are its ' +
    'sender, but its expiry stays and no email is sent, so its `emailStatus` is `off` from then ' +
    'on. An expired invite gets none: it is resent instead. An owner may for any invite, an ' +
    `admin for any but an owner’s. ${shownWorkspace}`,
  request: { params: invitationParams },
  responses: {
    200: json(InviteLinked, 'The invite, with its new link.'),
    400: json(failure('invalid_request'), noHeader),
    ...inviteRefused('make a link for it', true),
    404: notInvited,
    409: {
      content: {
        'application/json': {
          schema: z.union([
            failure('no_active_workspace'),
            failure('workspace_switched'),
            failure('invitation_expired'),
          ]),
        },
      },
      description:
        'The session has no active workspace, the page shows another one than the session’s ' +
        '(another tab switched it), or the invite has expired (`invitation_expired`: resend it ' +
        'instead), and nothing changed.',
    },
  },
});

export const deleteActiveWorkspaceInvitation = createRoute({
  method: 'delete',
  path: '/api/me/workspace/invitations/{invitationId}',
  summary: 'Revoke a pending invite',
  description:
    'Its link stops working, and the teams it held let go of it. An owner may revoke any ' +
    `invite, an admin any but an owner’s. ${shownWorkspace}`,
  request: { params: invitationParams },
  responses: {
    204: { description: 'The invite is revoked.' },
    400: json(failure('invalid_request'), noHeader),
    ...inviteRefused('revoke it', true),
    404: notInvited,
    409: switchedOrNone,
  },
});

const WorkspaceIconOrNone = z.union([z.enum(WORKSPACE_ICONS), z.null()]);

export const InvitedWorkspace = z
  .strictObject({ name: z.string(), icon: WorkspaceIconOrNone })
  .openapi('InvitedWorkspace', {
    description: 'The workspace an invite is to, as the person invited sees it before joining.',
  });

export const InvitationPreview = z
  .strictObject({
    state: z.enum(INVITATION_STATES).openapi({
      description:
        'Where the invite stands: only a `pending` one can be accepted. `sender_cannot_grant` ' +
        'once its sender is out of the workspace or no longer holds a role that may invite as ' +
        '`role`, until someone resends it.',
    }),
    workspace: InvitedWorkspace,
    senderName: z.union([z.string(), z.null()]),
    role: z.enum(WORKSPACE_ROLES),
    invitedEmail: z.string().openapi({
      description: 'The address invited, masked: its first character, then `…@` and its domain.',
    }),
    forYou: z.union([z.boolean(), z.null()]).openapi({
      description:
        'Whether the invite is for the person signed in (their address, verified, whatever its ' +
        'case); null with nobody signed in.',
    }),
  })
  .openapi('InvitationPreview', { description: 'What an invite link is, to whoever holds it.' });

export const MyInvitation = z
  .strictObject({
    id: z.string(),
    workspace: InvitedWorkspace,
    senderName: z.union([z.string(), z.null()]),
    role: z.enum(WORKSPACE_ROLES),
    expiresAt: z.string().openapi({ description: 'When it expires, as an ISO time.' }),
  })
  .openapi('MyInvitation', { description: 'An invite the person may accept now.' });

export const InvitationAccepted = z
  .strictObject({ workspace: MyWorkspace })
  .openapi('InvitationAccepted', {
    description: 'The workspace the person joined, now their session’s active one.',
  });

export const InvitationForAnotherEmail = z
  .strictObject({
    error: z.literal('invitation_for_another_email'),
    invitedEmail: z.string().openapi({ description: 'The address invited, masked.' }),
  })
  .openapi('InvitationForAnotherEmail', {
    description:
      'The invite is for another address than the person’s, or their address is not verified.',
  });

export const InvitationClosed = z
  .strictObject({
    error: z.literal('invitation_closed'),
    state: z.enum(CLOSED_INVITATION_STATES),
  })
  .openapi('InvitationClosed', {
    description: 'The invite can no longer be answered, and this is where it stands.',
  });

const tokenParams = z.object({
  token: z.string().openapi({
    param: { name: 'token', in: 'path' },
    description: 'The token the invite’s link holds.',
  }),
});

const noInviteByLink = 'No invite has that token: none ever did, or a new link replaced it.';

/**
 * What an answer to an invite (accepting or declining it) is refused with, by link or by id, with
 * what its 404 means.
 */
const answerRefused = (notFound: string) => ({
  401: signedOut,
  403: {
    content: {
      'application/json': {
        schema: z.union([InvitationForAnotherEmail, failure('bad_origin')]),
      },
    },
    description:
      'The invite is for another address, or the person’s is not verified ' +
      '(`invitation_for_another_email`, with the invited one masked), or the change did not come ' +
      'from the web app (`bad_origin`). Nothing changed.',
  },
  404: json(failure('invitation_not_found'), notFound),
  410: json(InvitationClosed, 'The invite is no longer pending, and nothing changed.'),
});

const answerHow =
  'The person signed in answers it with their own address, which must be verified and the ' +
  `invited one, whatever its case. It takes no \`${WORKSPACE_HEADER}\`: the person is not in ` +
  'the invite’s workspace yet.';

export const getInvitationPreview = createRoute({
  method: 'get',
  path: '/api/invitations/{token}',
  summary: 'What an invite link is',
  description:
    'Needs no session, so the link’s holder sees what it is before signing in: the token is the ' +
    'secret. With a session, `forYou` says whether it is for the person signed in.',
  request: { params: tokenParams },
  responses: {
    200: json(InvitationPreview, 'The invite, wherever it stands.'),
    404: json(failure('invitation_not_found'), noInviteByLink),
  },
});

export const postInvitationAccept = createRoute({
  method: 'post',
  path: '/api/invitations/{token}/accept',
  summary: 'Accept an invite, by its link',
  description:
    'The person joins its workspace with its role, in its first team and the teams it holds, ' +
    `and their session opens it. Accepting again answers the same. ${answerHow}`,
  request: { params: tokenParams },
  responses: {
    200: json(InvitationAccepted, 'The person is in the workspace.'),
    ...answerRefused(noInviteByLink),
  },
});

export const postInvitationDecline = createRoute({
  method: 'post',
  path: '/api/invitations/{token}/decline',
  summary: 'Decline an invite, by its link',
  description: `The invite is closed, and the teams it held let go of it. ${answerHow}`,
  request: { params: tokenParams },
  responses: {
    204: { description: 'The invite is declined.' },
    ...answerRefused(noInviteByLink),
  },
});

export const getMyInvitations = createRoute({
  method: 'get',
  path: '/api/me/invitations',
  summary: 'The invites I may accept, newest first',
  description:
    'The pending invites to the person’s address, in every workspace; none while it is not ' +
    'verified. An expired invite, and one whose sender may no longer grant its role, are left ' +
    'out.',
  responses: {
    200: json(
      z.strictObject({ invitations: z.array(MyInvitation) }).openapi('MyInvitationsList'),
      'The invites.',
    ),
    401: signedOut,
  },
});

const noInviteById = 'No invite has that id, in any workspace.';

export const postMyInvitationAccept = createRoute({
  method: 'post',
  path: '/api/me/invitations/{invitationId}/accept',
  summary: 'Accept one of my invites',
  description: `As accepting by the link does. ${answerHow}`,
  request: { params: invitationParams },
  responses: {
    200: json(InvitationAccepted, 'The person is in the workspace.'),
    ...answerRefused(noInviteById),
  },
});

export const postMyInvitationDecline = createRoute({
  method: 'post',
  path: '/api/me/invitations/{invitationId}/decline',
  summary: 'Decline one of my invites',
  description: `As declining by the link does. ${answerHow}`,
  request: { params: invitationParams },
  responses: {
    204: { description: 'The invite is declined.' },
    ...answerRefused(noInviteById),
  },
});

export const listWorkspaces = createRoute({
  method: 'get',
  path: '/api/workspaces',
  summary: 'My workspaces, in the order I joined them',
  responses: {
    200: json(z.strictObject({ workspaces: z.array(MyWorkspace) }), 'The person’s workspaces.'),
    401: signedOut,
  },
});

export const postWorkspace = createRoute({
  method: 'post',
  path: '/api/workspaces',
  summary: 'Make a workspace, owned by me and active in my session',
  request: body(NewWorkspace),
  responses: {
    201: json(MyWorkspace, 'The workspace made, with the person as its owner.'),
    400: {
      content: {
        'application/json': { schema: z.union([InvalidWorkspace, failure('invalid_request')]) },
      },
      description: 'The rules refuse the workspace, or the body is not JSON.',
    },
    401: signedOut,
    403: badOrigin,
    409: json(failure('slug_taken'), 'A workspace has that slug.'),
    415: unsupportedMediaType,
  },
});

/**
 * Every route accounts serves, in the order `registerAccountRoutes` registers them. The app's
 * one health route is the composition's, over every part's probe, so it is not among them.
 */
export const ACCOUNT_ROUTES = [
  getSignInMethods,
  getMe,
  putActiveWorkspace,
  putActiveWorkspaceIcon,
  getMyPreferences,
  putMyTheme,
  getActiveWorkspaceMembers,
  patchActiveWorkspaceMember,
  deleteActiveWorkspaceMember,
  postLeaveActiveWorkspace,
  getActiveWorkspaceInvitations,
  postActiveWorkspaceInvitation,
  postInvitationResend,
  postInvitationLink,
  deleteActiveWorkspaceInvitation,
  getInvitationPreview,
  postInvitationAccept,
  postInvitationDecline,
  getMyInvitations,
  postMyInvitationAccept,
  postMyInvitationDecline,
  listWorkspaces,
  postWorkspace,
];
