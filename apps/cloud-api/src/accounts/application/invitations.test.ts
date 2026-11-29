import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../adapters/persistence/database.js';
import {
  createChainIndex,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import { createInvitationStore } from '../adapters/persistence/invitationStore.js';
import { createMembershipStore } from '../adapters/persistence/membershipStore.js';
import { createPeopleStore } from '../adapters/persistence/peopleStore.js';
import { createSessionStore } from '../adapters/persistence/sessionStore.js';
import { schema } from '../adapters/persistence/schema.js';
import { INVITATION_LIFETIME_MS, INVITE_LIMITS } from '../domain/invitation.js';
import type { Person, SignedIn } from '../domain/person.js';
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
} from './invitations.js';
import type { InviteePorts, InvitePorts } from './invitations.js';
import type { InvitationMailer } from './ports.js';

// The invite use cases on accounts' real stores, on a fresh in-memory database, with the
// outside world faked: tokens counted out, a mailer that records what it is handed, and a clock
// that moves only when a test moves it. The teams an invite holds are company's, so the store's
// hooks here only record what they are handed, and know two teams of Acme's.

const PUBLIC_URL = 'https://cloud.sprocket.test';
const START = new Date('2026-12-01T10:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;

const dana: Person = { id: 'dana', name: 'Dana Ortiz', email: 'dana@acme.test', image: null };
const lee: Person = { id: 'lee', name: 'Lee Park', email: 'lee@acme.test', image: null };
const sam: Person = { id: 'sam', name: 'Sam Roe', email: 'sam@acme.test', image: null };
/** Invited as `cleo@example.test`; her Google account gives the address in another case. */
const cleo: Person = { id: 'cleo', name: 'Cleo Wu', email: 'Cleo@Example.test', image: null };

const ACME_TEAMS = new Set(['t-general', 't-platform']);

let db: Database;
let close: () => Promise<void>;
let now: Date;
let tokensMade: number;
let held: Array<{ workspaceId: string; invitationId: string; teamIds: readonly string[] }>;
let closed: Array<{ workspaceId: string; invitationId: string }>;
let joined: Array<{ workspaceId: string; personId: string; invitationId: string }>;
let ports: InvitePorts;
let invitee: InviteePorts;

type Message = Parameters<InvitationMailer['send']>[0];

/** A mailer that keeps every message it is handed and answers `answer`. */
function recordingMailer(answer: 'sent' | 'failed' = 'sent') {
  const sent: Message[] = [];
  return {
    sent,
    send: async (message: Message) => {
      sent.push(message);
      return answer;
    },
  };
}

/**
 * A mailer whose every send waits until `open()`, keeping what it is handed: a slow mailer, so
 * calls made at once are all in flight together.
 */
function gatedMailer() {
  const sent: Message[] = [];
  let open = () => {};
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    sent,
    open: () => open(),
    send: async (message: Message) => {
      sent.push(message);
      await gate;
      return 'sent' as const;
    },
  };
}

/**
 * Makes every call at once and opens the mailer only once each one is either waiting on it or
 * has answered without it: so every email a call reserved is still unsent when the others ask.
 */
async function atOnce<T>(mailer: ReturnType<typeof gatedMailer>, calls: Array<() => Promise<T>>) {
  const before = mailer.sent.length;
  let answered = 0;
  const running = calls.map((call) =>
    call().finally(() => {
      answered += 1;
    }),
  );
  for (let waited = 0; mailer.sent.length - before + answered < calls.length; waited += 5) {
    if (waited > 20_000) throw new Error('The calls never all reached the mailer or answered.');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  mailer.open();
  return Promise.all(running);
}

const inAcme = (person: Person): SignedIn => ({
  sessionId: `s-${person.id}`,
  person,
  activeWorkspaceId: 'acme',
});

async function member(workspaceId: string, userId: string, role: string) {
  await db.insert(schema.member).values({
    id: `${workspaceId}-${userId}`,
    organizationId: workspaceId,
    userId,
    role,
    createdAt: new Date(),
  });
}

/** A pending invitation written straight into the table, as one made earlier would be. */
async function seededInvitation(
  workspaceId: string,
  email: string,
  options: { expiresAt?: Date; status?: string; senderId?: string; role?: string } = {},
) {
  const id = randomUUID();
  await db.insert(schema.invitation).values({
    id,
    organizationId: workspaceId,
    email,
    role: options.role ?? 'member',
    status: options.status ?? 'pending',
    expiresAt: options.expiresAt ?? new Date(now.getTime() + INVITATION_LIFETIME_MS),
    createdAt: new Date(now.getTime() - DAY),
    inviterId: options.senderId ?? dana.id,
    tokenHash: `seeded-${id}`,
  });
  return id;
}

/** `count` pending invitations written at once, to `<prefix>-<n>@example.test`. */
async function seededInvitations(
  workspaceId: string,
  prefix: string,
  count: number,
  expiresAt = new Date(now.getTime() + INVITATION_LIFETIME_MS),
) {
  await db.insert(schema.invitation).values(
    Array.from({ length: count }, (_, n) => {
      const id = randomUUID();
      return {
        id,
        organizationId: workspaceId,
        email: `${prefix}-${n}@example.test`,
        role: 'member',
        status: 'pending',
        expiresAt,
        createdAt: new Date(now.getTime() - DAY),
        inviterId: dana.id,
        tokenHash: `seeded-${id}`,
      };
    }),
  );
}

/** `count` emails logged for the invitation, `ago` before now. */
async function seededSends(
  invitationId: string,
  entry: { workspaceId: string; senderId: string; count: number; ago?: number },
) {
  const sentAt = new Date(now.getTime() - (entry.ago ?? 60_000));
  await db.insert(schema.invitationSends).values(
    Array.from({ length: entry.count }, () => ({
      id: randomUUID(),
      organizationId: entry.workspaceId,
      invitationId,
      senderId: entry.senderId,
      sentAt,
    })),
  );
}

async function storedInvitation(id: string) {
  const [row] = await db.select().from(schema.invitation).where(eq(schema.invitation.id, id));
  return row;
}

async function sendsOf(invitationId: string) {
  return db
    .select()
    .from(schema.invitationSends)
    .where(eq(schema.invitationSends.invitationId, invitationId));
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  await createChainIndex(db, 'invitation_pending_email_unique');
  await createChainIndex(db, 'member_organization_user_unique');
  await db.insert(schema.user).values([
    { id: dana.id, name: dana.name, email: dana.email, emailVerified: true },
    { id: lee.id, name: lee.name, email: lee.email, emailVerified: true },
    { id: sam.id, name: sam.name, email: sam.email, emailVerified: true },
    { id: cleo.id, name: cleo.name, email: cleo.email, emailVerified: true },
  ]);
  await db.insert(schema.session).values({
    id: 's-cleo',
    token: 'cleo-session-token',
    userId: cleo.id,
    expiresAt: new Date('2027-01-01'),
    updatedAt: new Date('2026-11-01'),
  });
  for (const id of ['acme', 'sprocket']) {
    await db.insert(schema.organization).values({
      id,
      name: id === 'acme' ? 'Acme' : 'Sprocket',
      slug: id,
      region: 'eu',
      createdAt: new Date(),
    });
  }
  await member('acme', dana.id, 'owner');
  await member('acme', lee.id, 'admin');
  await member('acme', sam.id, 'member');
  await member('sprocket', dana.id, 'owner');

  now = START;
  tokensMade = 0;
  held = [];
  closed = [];
  joined = [];
  ports = {
    memberships: createMembershipStore(db),
    invitations: createInvitationStore(db, {
      onInvited: async (_tx, hold) => {
        if (hold.workspaceId !== 'acme' || !hold.teamIds.every((id) => ACME_TEAMS.has(id))) {
          return 'unknown-team';
        }
        held.push(hold);
        return 'held';
      },
      onInvitationClosed: async (_tx, ids) => {
        closed.push(ids);
      },
      onJoined: async (_tx, ids) => {
        joined.push(ids);
      },
    }),
    tokens: {
      newToken: () => {
        tokensMade += 1;
        return `token-${tokensMade}`;
      },
      hashOf: (token) => `hash-of-${token}`,
    },
    mailer: null,
    clock: { now: () => now },
    publicUrl: PUBLIC_URL,
  };
  invitee = {
    memberships: ports.memberships,
    invitations: ports.invitations,
    tokens: ports.tokens,
    sessions: createSessionStore(db),
    people: createPeopleStore(db),
    clock: ports.clock,
  };
});

afterEach(async () => {
  await close();
});

const invite = (
  who: Person,
  request: { email: string; role: 'owner' | 'admin' | 'member'; teamIds?: string[] },
  session: SignedIn = inAcme(who),
) => inviteToWorkspace(ports, session, { teamIds: [], ...request });

/** Invites someone, failing the test unless the invite is made. */
async function invited(
  who: Person,
  request: { email: string; role: 'owner' | 'admin' | 'member'; teamIds?: string[] },
) {
  const answer = await invite(who, request);
  if (answer.kind !== 'invited') throw new Error(`not invited: ${answer.kind}`);
  return answer;
}

describe('inviteToWorkspace', () => {
  it('invites someone, trimmed and lowercased, with a link that holds the token', async () => {
    const answer = await invite(dana, {
      email: '  Cleo@Example.TEST ',
      role: 'admin',
      teamIds: ['t-platform'],
    });

    expect(answer).toEqual({
      kind: 'invited',
      invitation: {
        id: expect.any(String),
        email: 'cleo@example.test',
        role: 'admin',
        state: 'pending',
        senderName: 'Dana Ortiz',
        expiresAt: new Date(START.getTime() + INVITATION_LIFETIME_MS).toISOString(),
        emailStatus: 'off',
        canManage: true,
      },
      link: `${PUBLIC_URL}/#/invite/token-1`,
      email: 'off',
    });
    if (answer.kind !== 'invited') return;
    expect(await storedInvitation(answer.invitation.id)).toMatchObject({
      organizationId: 'acme',
      email: 'cleo@example.test',
      role: 'admin',
      status: 'pending',
      inviterId: dana.id,
      tokenHash: 'hash-of-token-1',
      emailStatus: 'off',
      emailSentAt: null,
    });
    expect(held).toEqual([
      { workspaceId: 'acme', invitationId: answer.invitation.id, teamIds: ['t-platform'] },
    ]);
  });

  it('refuses with no workspace open, or one the caller is not in', async () => {
    const request = { email: 'cleo@example.test', role: 'member' as const };
    expect(await invite(dana, request, { ...inAcme(dana), activeWorkspaceId: null })).toEqual({
      kind: 'no-workspace',
    });
    expect(await invite(lee, request, { ...inAcme(lee), activeWorkspaceId: 'sprocket' })).toEqual({
      kind: 'not-a-member',
    });
  });

  it('lets an admin invite an admin or a member, never an owner, and a member invite no one', async () => {
    expect((await invite(lee, { email: 'a@example.test', role: 'admin' })).kind).toBe('invited');
    expect((await invite(lee, { email: 'b@example.test', role: 'member' })).kind).toBe('invited');
    expect(await invite(lee, { email: 'c@example.test', role: 'owner' })).toEqual({
      kind: 'not-allowed',
    });
    expect(await invite(sam, { email: 'd@example.test', role: 'member' })).toEqual({
      kind: 'not-allowed',
    });
    // The role comes first: a member is refused whatever they send.
    expect(await invite(sam, { email: 'not an address', role: 'member' })).toEqual({
      kind: 'not-allowed',
    });
    expect((await ports.invitations.pendingOf('acme')).map((each) => each.email).sort()).toEqual([
      'a@example.test',
      'b@example.test',
    ]);
  });

  it('refuses an address that is not one', async () => {
    for (const email of ['', 'cleo', 'cleo@example', `${'a'.repeat(250)}@example.test`]) {
      expect(await invite(dana, { email, role: 'member' })).toEqual({ kind: 'email-invalid' });
    }
    expect(await ports.invitations.pendingOf('acme')).toEqual([]);
  });

  it('refuses a member of the workspace, whatever the case of their address, before any limit', async () => {
    await seededInvitations('acme', 'pending', INVITE_LIMITS.pendingPerWorkspace);
    expect(await invite(dana, { email: 'LEE@acme.test', role: 'member' })).toEqual({
      kind: 'already-member',
    });
  });

  it('answers the pending invite for an address invited already, and writes nothing', async () => {
    ports.mailer = recordingMailer();
    const first = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    now = new Date(START.getTime() + 60_000);

    const again = await invite(lee, {
      email: 'Cleo@Example.test',
      role: 'admin',
      teamIds: ['t-general'],
    });

    expect(again).toEqual({ kind: 'already-invited', invitation: first.invitation });
    expect((await ports.invitations.pendingOf('acme')).map((each) => each.id)).toEqual([
      first.invitation.id,
    ]);
    expect((ports.mailer as ReturnType<typeof recordingMailer>).sent).toHaveLength(1);
    expect(held).toHaveLength(1);
  });

  it('answers an expired invite for the address too, which a resend renews', async () => {
    const id = await seededInvitation('acme', 'cleo@example.test', {
      expiresAt: new Date(START.getTime() - DAY),
    });
    const again = await invite(dana, { email: 'cleo@example.test', role: 'member' });
    expect(again).toMatchObject({ kind: 'already-invited', invitation: { id, state: 'expired' } });
  });

  it('refuses a team the workspace does not have, and keeps nothing', async () => {
    expect(
      await invite(dana, {
        email: 'cleo@example.test',
        role: 'member',
        teamIds: ['t-general', 't-of-sprocket'],
      }),
    ).toEqual({ kind: 'unknown-team' });
    expect(await ports.invitations.pendingOf('acme')).toEqual([]);
    expect(await db.select().from(schema.invitation)).toEqual([]);
    // The address is free again.
    expect((await invite(dana, { email: 'cleo@example.test', role: 'member' })).kind).toBe(
      'invited',
    );
  });

  it('stops a workspace at 200 pending invites, expired ones aside, with no mailer too', async () => {
    await seededInvitations('acme', 'expired', 5, new Date(START.getTime() - 1));
    await seededInvitations('acme', 'pending', INVITE_LIMITS.pendingPerWorkspace - 1);
    // Another workspace's invites are its own.
    await seededInvitation('sprocket', 'elsewhere@example.test');

    expect((await invite(dana, { email: 'last@example.test', role: 'member' })).kind).toBe(
      'invited',
    );
    expect(await invite(dana, { email: 'one-more@example.test', role: 'member' })).toEqual({
      kind: 'limit',
    });
  });

  it('counts the send limits only with a mailer', async () => {
    // Dana sent 50 emails today, from another workspace: across workspaces, they count.
    const elsewhere = await seededInvitation('sprocket', 'bo@example.test');
    await seededSends(elsewhere, { workspaceId: 'sprocket', senderId: dana.id, count: 50 });

    expect((await invite(dana, { email: 'a@example.test', role: 'member' })).kind).toBe('invited');

    const mailer = recordingMailer();
    ports.mailer = mailer;
    expect(await invite(dana, { email: 'b@example.test', role: 'member' })).toEqual({
      kind: 'limit',
    });
    expect(mailer.sent).toEqual([]);
    // Lee has sent none.
    expect((await invite(lee, { email: 'b@example.test', role: 'member' })).kind).toBe('invited');
  });

  it("counts only the last day's emails", async () => {
    const elsewhere = await seededInvitation('sprocket', 'bo@example.test');
    await seededSends(elsewhere, {
      workspaceId: 'sprocket',
      senderId: dana.id,
      count: 50,
      ago: INVITE_LIMITS.windowMs + 1000,
    });
    ports.mailer = recordingMailer();
    expect((await invite(dana, { email: 'a@example.test', role: 'member' })).kind).toBe('invited');
  });

  it('lets only as many emails through as the limit leaves, for invites made at once', async () => {
    const elsewhere = await seededInvitation('sprocket', 'bo@example.test');
    await seededSends(elsewhere, { workspaceId: 'sprocket', senderId: dana.id, count: 48 });
    const mailer = gatedMailer();
    ports.mailer = mailer;

    const answers = await atOnce(
      mailer,
      ['a', 'b', 'c', 'd', 'e'].map(
        (name) => () => invite(dana, { email: `${name}@example.test`, role: 'member' }),
      ),
    );

    expect(answers.map((answer) => answer.kind).sort()).toEqual([
      'invited',
      'invited',
      'limit',
      'limit',
      'limit',
    ]);
    expect(mailer.sent).toHaveLength(2);
    expect(await ports.invitations.pendingOf('acme')).toHaveLength(2);
  });

  it('stops a workspace at 50 emails a day, whoever sent them', async () => {
    const earlier = await seededInvitation('acme', 'bo@example.test');
    await seededSends(earlier, { workspaceId: 'acme', senderId: lee.id, count: 50 });
    const mailer = recordingMailer();
    ports.mailer = mailer;
    expect(await invite(dana, { email: 'a@example.test', role: 'member' })).toEqual({
      kind: 'limit',
    });
    expect(mailer.sent).toEqual([]);
  });

  it('sends the email, then logs it and records how it went', async () => {
    const mailer = recordingMailer('sent');
    ports.mailer = mailer;

    const answer = await invited(dana, { email: 'cleo@example.test', role: 'admin' });

    expect(answer.email).toBe('sent');
    expect(answer.invitation.emailStatus).toBe('sent');
    expect(mailer.sent).toEqual([
      {
        to: 'cleo@example.test',
        subject: 'Dana Ortiz invited you to Acme on Consola',
        text: expect.stringContaining(`${PUBLIC_URL}/#/invite/token-1`),
        html: expect.stringContaining(`${PUBLIC_URL}/#/invite/token-1`),
        idempotencyKey: expect.any(String),
      },
    ]);
    expect(mailer.sent[0]?.text).toContain('cloud.sprocket.test');
    expect(await storedInvitation(answer.invitation.id)).toMatchObject({
      emailStatus: 'sent',
      emailSentAt: START,
    });
    expect(await sendsOf(answer.invitation.id)).toEqual([
      {
        id: expect.any(String),
        organizationId: 'acme',
        invitationId: answer.invitation.id,
        senderId: dana.id,
        sentAt: START,
      },
    ]);
  });

  it('is still an invite when the email fails, with its link to hand on', async () => {
    ports.mailer = recordingMailer('failed');

    const answer = await invited(dana, { email: 'cleo@example.test', role: 'member' });

    expect(answer).toMatchObject({
      email: 'failed',
      link: `${PUBLIC_URL}/#/invite/token-1`,
      invitation: { emailStatus: 'failed', state: 'pending' },
    });
    expect(await storedInvitation(answer.invitation.id)).toMatchObject({
      emailStatus: 'failed',
      emailSentAt: null,
    });
    // A failed email was still tried, and counts.
    expect(await sendsOf(answer.invitation.id)).toHaveLength(1);
  });
});

describe('listInvitations', () => {
  it('lists the pending invites, newest first, each with where it stands and what the caller may do', async () => {
    await seededInvitation('acme', 'old@example.test', {
      expiresAt: new Date(START.getTime() - 1),
    });
    now = new Date(START.getTime() + 1000);
    const toOwner = await invited(dana, { email: 'owner@example.test', role: 'owner' });
    now = new Date(START.getTime() + 2000);
    const toAdmin = await invited(lee, { email: 'admin@example.test', role: 'admin' });
    await seededInvitation('acme', 'gone@example.test', { status: 'canceled' });
    await seededInvitation('sprocket', 'elsewhere@example.test');

    const asDana = await listInvitations(ports, inAcme(dana));
    expect(asDana).toEqual({
      kind: 'listed',
      invitations: [
        { ...toAdmin.invitation },
        { ...toOwner.invitation },
        {
          id: expect.any(String),
          email: 'old@example.test',
          role: 'member',
          state: 'expired',
          senderName: 'Dana Ortiz',
          expiresAt: new Date(START.getTime() - 1).toISOString(),
          emailStatus: 'off',
          canManage: true,
        },
      ],
    });

    const asLee = await listInvitations(ports, inAcme(lee));
    expect(
      asLee.kind === 'listed' && asLee.invitations.map((each) => [each.email, each.canManage]),
    ).toEqual([
      ['admin@example.test', true],
      ['owner@example.test', false],
      ['old@example.test', true],
    ]);
  });

  it("says when the sender can no longer grant the invite's role", async () => {
    await invited(lee, { email: 'admin@example.test', role: 'admin' });
    await db
      .update(schema.member)
      .set({ role: 'member' })
      .where(and(eq(schema.member.organizationId, 'acme'), eq(schema.member.userId, lee.id)));
    const listed = await listInvitations(ports, inAcme(dana));
    expect(listed.kind === 'listed' && listed.invitations[0]?.state).toBe('sender_cannot_grant');
  });

  it('is for owners and admins alone', async () => {
    expect(await listInvitations(ports, inAcme(sam))).toEqual({ kind: 'not-allowed' });
    expect(await listInvitations(ports, { ...inAcme(dana), activeWorkspaceId: null })).toEqual({
      kind: 'no-workspace',
    });
    expect(await listInvitations(ports, { ...inAcme(lee), activeWorkspaceId: 'sprocket' })).toEqual(
      { kind: 'not-a-member' },
    );
  });
});

describe('resendInvitation', () => {
  it('gives a new link and a new week, makes the presser the sender, and sends again', async () => {
    const mailer = recordingMailer();
    ports.mailer = mailer;
    const first = await invited(dana, { email: 'cleo@example.test', role: 'admin' });
    now = new Date(START.getTime() + 2 * DAY);

    const answer = await resendInvitation(ports, inAcme(lee), first.invitation.id);

    expect(answer).toEqual({
      kind: 'resent',
      invitation: {
        ...first.invitation,
        senderName: 'Lee Park',
        expiresAt: new Date(now.getTime() + INVITATION_LIFETIME_MS).toISOString(),
        emailStatus: 'sent',
      },
      link: `${PUBLIC_URL}/#/invite/token-2`,
      email: 'sent',
    });
    expect(await storedInvitation(first.invitation.id)).toMatchObject({
      tokenHash: 'hash-of-token-2',
      inviterId: lee.id,
      emailSentAt: now,
    });
    expect(mailer.sent.map((message) => message.subject)).toEqual([
      'Dana Ortiz invited you to Acme on Consola',
      'Lee Park invited you to Acme on Consola',
    ]);
    expect(mailer.sent[1]?.text).toContain('token-2');
    expect(new Set(mailer.sent.map((message) => message.idempotencyKey)).size).toBe(2);
    expect(await sendsOf(first.invitation.id)).toHaveLength(2);
  });

  it('turns the email off when no mailer sends it', async () => {
    ports.mailer = recordingMailer();
    const first = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    ports.mailer = null;

    const answer = await resendInvitation(ports, inAcme(dana), first.invitation.id);

    expect(answer).toMatchObject({
      kind: 'resent',
      email: 'off',
      invitation: { emailStatus: 'off' },
    });
    expect(await storedInvitation(first.invitation.id)).toMatchObject({
      emailStatus: 'off',
      emailSentAt: null,
    });
  });

  it("counts one address's emails across its invites, revoked ones too", async () => {
    ports.mailer = recordingMailer();
    for (let i = 0; i < 3; i++) {
      const made = await invited(dana, { email: 'cleo@example.test', role: 'member' });
      if (i < 2) await revokeInvitation(ports, inAcme(dana), made.invitation.id);
      else {
        // The third email has gone: no resend makes a fourth.
        expect(await resendInvitation(ports, inAcme(dana), made.invitation.id)).toEqual({
          kind: 'limit',
        });
        await revokeInvitation(ports, inAcme(dana), made.invitation.id);
      }
    }
    expect(await invite(dana, { email: 'Cleo@Example.test', role: 'member' })).toEqual({
      kind: 'limit',
    });
    expect(await ports.invitations.pendingOf('acme')).toEqual([]);
  });

  it('lets only as many emails through as the limit leaves, for resends made at once', async () => {
    ports.mailer = recordingMailer();
    const first = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    const mailer = gatedMailer();
    ports.mailer = mailer;

    const answers = await atOnce(
      mailer,
      Array.from(
        { length: 5 },
        () => () => resendInvitation(ports, inAcme(dana), first.invitation.id),
      ),
    );

    expect(answers.map((answer) => answer.kind).sort()).toEqual([
      'limit',
      'limit',
      'limit',
      'resent',
      'resent',
    ]);
    expect(mailer.sent).toHaveLength(2);
    expect(await sendsOf(first.invitation.id)).toHaveLength(3);
  });

  it('stops one invite at 3 emails a day', async () => {
    const mailer = recordingMailer();
    ports.mailer = mailer;
    const first = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    expect((await resendInvitation(ports, inAcme(dana), first.invitation.id)).kind).toBe('resent');
    expect((await resendInvitation(ports, inAcme(lee), first.invitation.id)).kind).toBe('resent');
    expect(await resendInvitation(ports, inAcme(dana), first.invitation.id)).toEqual({
      kind: 'limit',
    });
    expect(mailer.sent).toHaveLength(3);
    // Nothing moved: the third email's link still works.
    expect((await storedInvitation(first.invitation.id))?.tokenHash).toBe('hash-of-token-3');
  });

  it('checks the pending limit before making an expired invite pending again', async () => {
    const mailer = recordingMailer();
    ports.mailer = mailer;
    const expired = await seededInvitation('acme', 'cleo@example.test', {
      expiresAt: new Date(START.getTime() - 1),
    });
    const before = await storedInvitation(expired);
    await seededInvitations('acme', 'pending', INVITE_LIMITS.pendingPerWorkspace);

    expect(await resendInvitation(ports, inAcme(dana), expired)).toEqual({ kind: 'limit' });
    expect(mailer.sent).toEqual([]);
    expect(await storedInvitation(expired)).toEqual(before);

    // An invite still open adds nothing to the pending ones, so the limit does not stop it.
    const open = await seededInvitation('acme', 'bo@example.test');
    expect((await resendInvitation(ports, inAcme(dana), open)).kind).toBe('resent');
  });

  it('resends an expired invite under the pending limit, for a new week', async () => {
    const expired = await seededInvitation('acme', 'cleo@example.test', {
      expiresAt: new Date(START.getTime() - 1),
    });
    expect(await resendInvitation(ports, inAcme(dana), expired)).toMatchObject({
      kind: 'resent',
      invitation: {
        state: 'pending',
        expiresAt: new Date(START.getTime() + INVITATION_LIFETIME_MS).toISOString(),
      },
    });
  });

  it('resends with no mailer too: a new link to hand on, and nothing counted', async () => {
    const first = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    for (let i = 0; i < 4; i++) {
      expect(await resendInvitation(ports, inAcme(dana), first.invitation.id)).toMatchObject({
        kind: 'resent',
        email: 'off',
      });
    }
    expect(await sendsOf(first.invitation.id)).toEqual([]);
  });

  it("refuses an invite the caller may not manage, one that is not pending, and another workspace's", async () => {
    const toOwner = await invited(dana, { email: 'owner@example.test', role: 'owner' });
    const revoked = await seededInvitation('acme', 'gone@example.test', { status: 'canceled' });
    const elsewhere = await seededInvitation('sprocket', 'elsewhere@example.test');

    expect(await resendInvitation(ports, inAcme(lee), toOwner.invitation.id)).toEqual({
      kind: 'not-allowed',
    });
    expect(await resendInvitation(ports, inAcme(dana), revoked)).toEqual({ kind: 'not-found' });
    expect(await resendInvitation(ports, inAcme(dana), elsewhere)).toEqual({ kind: 'not-found' });
    expect(await resendInvitation(ports, inAcme(dana), 'no-such-invite')).toEqual({
      kind: 'not-found',
    });
    // A member is refused before anything is read.
    expect(await resendInvitation(ports, inAcme(sam), 'no-such-invite')).toEqual({
      kind: 'not-allowed',
    });
    expect((await storedInvitation(toOwner.invitation.id))?.tokenHash).toBe('hash-of-token-1');
  });
});

describe('newInvitationLink', () => {
  it('gives a new link and makes the presser the sender, but keeps the expiry and sends nothing', async () => {
    const mailer = recordingMailer();
    ports.mailer = mailer;
    const first = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    now = new Date(START.getTime() + 2 * DAY);

    const answer = await newInvitationLink(ports, inAcme(lee), first.invitation.id);

    expect(first.invitation.emailStatus).toBe('sent');
    // No email carries the new link, so the invite no longer says one went.
    expect(answer).toEqual({
      kind: 'linked',
      invitation: { ...first.invitation, senderName: 'Lee Park', emailStatus: 'off' },
      link: `${PUBLIC_URL}/#/invite/token-2`,
    });
    expect(await storedInvitation(first.invitation.id)).toMatchObject({
      tokenHash: 'hash-of-token-2',
      inviterId: lee.id,
      expiresAt: new Date(START.getTime() + INVITATION_LIFETIME_MS),
      emailStatus: 'off',
      emailSentAt: null,
    });
    const listed = await listInvitations(ports, inAcme(dana));
    expect(listed.kind === 'listed' && listed.invitations[0]?.emailStatus).toBe('off');
    expect(mailer.sent).toHaveLength(1);
    expect(await sendsOf(first.invitation.id)).toHaveLength(1);
  });

  it('refuses an expired invite, which is resent instead, and changes nothing', async () => {
    const expired = await seededInvitation('acme', 'cleo@example.test', {
      expiresAt: new Date(START.getTime() - 1),
    });
    const before = await storedInvitation(expired);

    expect(await newInvitationLink(ports, inAcme(dana), expired)).toEqual({ kind: 'expired' });

    expect(await storedInvitation(expired)).toEqual(before);
  });

  it('refuses as a resend does', async () => {
    const toOwner = await invited(dana, { email: 'owner@example.test', role: 'owner' });
    expect(await newInvitationLink(ports, inAcme(lee), toOwner.invitation.id)).toEqual({
      kind: 'not-allowed',
    });
    expect(await newInvitationLink(ports, inAcme(sam), toOwner.invitation.id)).toEqual({
      kind: 'not-allowed',
    });
    expect(await newInvitationLink(ports, inAcme(dana), 'no-such-invite')).toEqual({
      kind: 'not-found',
    });
  });
});

describe('revokeInvitation', () => {
  it('revokes a pending invite and lets go of its teams, once', async () => {
    const first = await invited(dana, {
      email: 'cleo@example.test',
      role: 'member',
      teamIds: ['t-general'],
    });

    expect(await revokeInvitation(ports, inAcme(lee), first.invitation.id)).toEqual({
      kind: 'revoked',
    });
    expect((await storedInvitation(first.invitation.id))?.status).toBe('canceled');
    expect(closed).toEqual([{ workspaceId: 'acme', invitationId: first.invitation.id }]);
    expect(await revokeInvitation(ports, inAcme(lee), first.invitation.id)).toEqual({
      kind: 'not-found',
    });
    expect(closed).toHaveLength(1);
    // The address may be invited again.
    expect((await invite(dana, { email: 'cleo@example.test', role: 'member' })).kind).toBe(
      'invited',
    );
  });

  it("refuses an owner's invite to an admin, anything to a member, and another workspace's", async () => {
    const toOwner = await invited(dana, { email: 'owner@example.test', role: 'owner' });
    const elsewhere = await seededInvitation('sprocket', 'elsewhere@example.test');
    expect(await revokeInvitation(ports, inAcme(lee), toOwner.invitation.id)).toEqual({
      kind: 'not-allowed',
    });
    expect(await revokeInvitation(ports, inAcme(sam), toOwner.invitation.id)).toEqual({
      kind: 'not-allowed',
    });
    expect(await revokeInvitation(ports, inAcme(dana), elsewhere)).toEqual({ kind: 'not-found' });
    expect((await storedInvitation(toOwner.invitation.id))?.status).toBe('pending');
    expect(closed).toEqual([]);
  });
});

/** Cleo's session, in no workspace yet. */
const cleoSignedIn: SignedIn = { sessionId: 's-cleo', person: cleo, activeWorkspaceId: null };

/** The token an invite's link holds. */
const tokenOf = (link: string) => link.slice(`${PUBLIC_URL}/#/invite/`.length);

async function activeWorkspaceOf(sessionId: string) {
  const [row] = await db
    .select({ active: schema.session.activeOrganizationId })
    .from(schema.session)
    .where(eq(schema.session.id, sessionId));
  return row?.active;
}

async function cleoIsUnverified() {
  await db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, cleo.id));
}

describe('previewInvitation', () => {
  it('shows a signed-out holder what the invite is, with the address masked', async () => {
    await db
      .update(schema.organization)
      .set({ logo: 'rocket' })
      .where(eq(schema.organization.id, 'acme'));
    const { link } = await invited(lee, { email: 'cleo@example.test', role: 'admin' });

    expect(await previewInvitation(invitee, tokenOf(link), null)).toEqual({
      kind: 'found',
      preview: {
        state: 'pending',
        workspace: { name: 'Acme', icon: 'rocket' },
        senderName: 'Lee Park',
        role: 'admin',
        invitedEmail: 'c…@example.test',
        forYou: null,
      },
    });
  });

  it('says whether the invite is for the person signed in, whose address must be verified', async () => {
    const { link } = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    const forYou = async (session: SignedIn) => {
      const answer = await previewInvitation(invitee, tokenOf(link), session);
      return answer.kind === 'found' ? answer.preview.forYou : answer.kind;
    };

    expect(await forYou(cleoSignedIn)).toBe(true);
    expect(await forYou(inAcme(lee))).toBe(false);
    await cleoIsUnverified();
    expect(await forYou(cleoSignedIn)).toBe(false);
  });

  it('shows where a closed invite stands, and finds nothing for a token no invite has', async () => {
    const { link, invitation } = await invited(dana, {
      email: 'cleo@example.test',
      role: 'member',
    });
    await revokeInvitation(ports, inAcme(dana), invitation.id);

    const answer = await previewInvitation(invitee, tokenOf(link), null);
    expect(answer.kind === 'found' && answer.preview.state).toBe('revoked');
    expect(await previewInvitation(invitee, 'token-nobody-holds', null)).toEqual({
      kind: 'not-found',
    });
  });

  it('finds nothing for the earlier link once a new one is made', async () => {
    const first = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    const renewed = await newInvitationLink(ports, inAcme(dana), first.invitation.id);
    if (renewed.kind !== 'linked') throw new Error(renewed.kind);

    expect(await previewInvitation(invitee, tokenOf(first.link), null)).toEqual({
      kind: 'not-found',
    });
    expect((await previewInvitation(invitee, tokenOf(renewed.link), null)).kind).toBe('found');
  });
});

describe('acceptInvitation', () => {
  it('joins by the link, opens the workspace in the session, and answers it as the person sees it', async () => {
    const { link, invitation } = await invited(dana, {
      email: 'cleo@example.test',
      role: 'admin',
      teamIds: ['t-platform'],
    });

    expect(await acceptInvitation(invitee, cleoSignedIn, { token: tokenOf(link) })).toEqual({
      kind: 'joined',
      workspace: {
        id: 'acme',
        name: 'Acme',
        slug: 'acme',
        region: 'eu',
        role: 'admin',
        icon: null,
      },
    });
    expect(await activeWorkspaceOf('s-cleo')).toBe('acme');
    expect(joined).toEqual([
      { workspaceId: 'acme', personId: cleo.id, invitationId: invitation.id },
    ]);
    expect((await storedInvitation(invitation.id))?.status).toBe('accepted');
  });

  it('joins by id, from the person’s own list', async () => {
    const { invitation } = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    const answer = await acceptInvitation(invitee, cleoSignedIn, { invitationId: invitation.id });
    expect(answer).toMatchObject({ kind: 'joined', workspace: { id: 'acme', role: 'member' } });
  });

  it('refuses another address, and an unverified one, with the invited address masked', async () => {
    const { link } = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    const refused = { kind: 'for-another-email', invitedEmail: 'c…@example.test' };

    expect(await acceptInvitation(invitee, inAcme(lee), { token: tokenOf(link) })).toEqual(refused);
    await cleoIsUnverified();
    expect(await acceptInvitation(invitee, cleoSignedIn, { token: tokenOf(link) })).toEqual(
      refused,
    );
    expect(await activeWorkspaceOf('s-cleo')).toBeNull();
    expect(joined).toEqual([]);
  });

  it('refuses a closed invite with where it stands, and an unknown one', async () => {
    const { link } = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    now = new Date(START.getTime() + INVITATION_LIFETIME_MS);

    expect(await acceptInvitation(invitee, cleoSignedIn, { token: tokenOf(link) })).toEqual({
      kind: 'closed',
      state: 'expired',
    });
    expect(await acceptInvitation(invitee, cleoSignedIn, { token: 'token-nobody-holds' })).toEqual({
      kind: 'not-found',
    });
    expect(await acceptInvitation(invitee, cleoSignedIn, { invitationId: 'nope' })).toEqual({
      kind: 'not-found',
    });
    expect(await activeWorkspaceOf('s-cleo')).toBeNull();
  });
});

describe('declineInvitation', () => {
  it('declines by the link or by id, and then the invite is closed', async () => {
    const first = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    expect(await declineInvitation(invitee, cleoSignedIn, { token: tokenOf(first.link) })).toEqual({
      kind: 'declined',
    });
    expect(closed).toEqual([{ workspaceId: 'acme', invitationId: first.invitation.id }]);
    expect((await storedInvitation(first.invitation.id))?.status).toBe('rejected');
    expect(
      await declineInvitation(invitee, cleoSignedIn, { invitationId: first.invitation.id }),
    ).toEqual({ kind: 'closed', state: 'declined' });

    const second = await invited(dana, { email: 'cleo@example.test', role: 'member' });
    expect(
      await declineInvitation(invitee, cleoSignedIn, { invitationId: second.invitation.id }),
    ).toEqual({ kind: 'declined' });
  });

  it('refuses another address with the invited one masked, and an unknown invite', async () => {
    const { link, invitation } = await invited(dana, {
      email: 'cleo@example.test',
      role: 'member',
    });
    expect(await declineInvitation(invitee, inAcme(lee), { token: tokenOf(link) })).toEqual({
      kind: 'for-another-email',
      invitedEmail: 'c…@example.test',
    });
    expect(await declineInvitation(invitee, cleoSignedIn, { token: 'token-nobody-holds' })).toEqual(
      { kind: 'not-found' },
    );
    expect((await storedInvitation(invitation.id))?.status).toBe('pending');
  });
});

describe('listMyInvitations', () => {
  it('lists the invites the person may accept, in every workspace, newest first', async () => {
    await db
      .update(schema.organization)
      .set({ logo: 'rocket' })
      .where(eq(schema.organization.id, 'sprocket'));
    // Made a day before Acme's.
    const inSprocket = await seededInvitation('sprocket', 'cleo@example.test', { role: 'admin' });
    const inAcmeInvite = await invited(lee, { email: 'cleo@example.test', role: 'member' });
    await invited(dana, { email: 'someone@example.test', role: 'member' });

    expect(await listMyInvitations(invitee, cleoSignedIn)).toEqual({
      kind: 'listed',
      invitations: [
        {
          id: inAcmeInvite.invitation.id,
          workspace: { name: 'Acme', icon: null },
          senderName: 'Lee Park',
          role: 'member',
          expiresAt: inAcmeInvite.invitation.expiresAt,
        },
        {
          id: inSprocket,
          workspace: { name: 'Sprocket', icon: 'rocket' },
          senderName: 'Dana Ortiz',
          role: 'admin',
          expiresAt: new Date(START.getTime() + INVITATION_LIFETIME_MS).toISOString(),
        },
      ],
    });
  });

  it('leaves out an expired invite and one whose sender may no longer grant its role', async () => {
    await invited(lee, { email: 'cleo@example.test', role: 'admin' });
    await db
      .update(schema.member)
      .set({ role: 'member' })
      .where(and(eq(schema.member.organizationId, 'acme'), eq(schema.member.userId, lee.id)));
    await seededInvitation('sprocket', 'cleo@example.test', { expiresAt: START });

    expect(await listMyInvitations(invitee, cleoSignedIn)).toEqual({
      kind: 'listed',
      invitations: [],
    });
  });

  it('lists none while the person’s address is not verified', async () => {
    await invited(dana, { email: 'cleo@example.test', role: 'member' });
    await cleoIsUnverified();
    expect(await listMyInvitations(invitee, cleoSignedIn)).toEqual({
      kind: 'listed',
      invitations: [],
    });
  });
});
