import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InvitationStore } from '../../application/ports.js';
import type { Database, Transaction } from './database.js';
import { createChainIndex, openTestDatabase } from './database.test-helpers.js';
import { createInvitationStore } from './invitationStore.js';
import type { InvitationHooks } from './invitationStore.js';
import { schema } from './schema.js';

let db: Database;
let close: () => Promise<void>;

const AT = new Date('2026-12-01T10:00:00.000Z');
const WEEK_ON = new Date('2026-12-08T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;

/** A row only a hook writes, in a table of accounts', to see whether its writes commit. */
const hookRow = (on: Transaction, id: string) =>
  on.insert(schema.verification).values({
    id: `hook-${id}`,
    identifier: id,
    value: 'hook',
    expiresAt: new Date('2027-01-01'),
  });

async function hookRows() {
  return (await db.select({ id: schema.verification.id }).from(schema.verification)).map(
    (row) => row.id,
  );
}

const newInvite = (overrides: Partial<Parameters<InvitationStore['create']>[0]> = {}) => ({
  workspaceId: 'acme',
  email: 'cleo@example.test',
  role: 'member' as const,
  senderId: 'dana',
  tokenHash: `hash-${randomUUID()}`,
  expiresAt: WEEK_ON,
  at: AT,
  ...overrides,
});

/** A store whose hooks hold every team id `known` names, recording what they are handed. */
function storeKnowing(known: readonly string[], extra: InvitationHooks = {}) {
  const held: Array<{ workspaceId: string; invitationId: string; teamIds: readonly string[] }> = [];
  const closed: Array<{ workspaceId: string; invitationId: string }> = [];
  const store = createInvitationStore(db, {
    onInvited: async (tx, hold) => {
      await hookRow(tx, hold.invitationId);
      if (!hold.teamIds.every((id) => known.includes(id))) return 'unknown-team';
      held.push(hold);
      return 'held';
    },
    onInvitationClosed: async (tx, ids) => {
      await hookRow(tx, `closed-${ids.invitationId}`);
      closed.push(ids);
    },
    ...extra,
  });
  return { store, held, closed };
}

async function created(store: InvitationStore, overrides: Parameters<typeof newInvite>[0] = {}) {
  const answer = await store.create(newInvite(overrides), []);
  if (answer.kind !== 'created') throw new Error(`not created: ${answer.kind}`);
  return answer.invitation;
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  await createChainIndex(db, 'invitation_pending_email_unique');
  await db.insert(schema.user).values([
    { id: 'dana', name: 'Dana Ortiz', email: 'dana@acme.test', emailVerified: true },
    { id: 'lee', name: 'Lee Park', email: 'Lee@Acme.test', emailVerified: true },
  ]);
  for (const id of ['acme', 'sprocket']) {
    await db
      .insert(schema.organization)
      .values({ id, name: id, slug: id, region: 'eu', createdAt: new Date() });
  }
  await db.insert(schema.member).values([
    { id: 'm1', organizationId: 'acme', userId: 'dana', role: 'owner', createdAt: new Date() },
    { id: 'm2', organizationId: 'acme', userId: 'lee', role: 'admin', createdAt: new Date() },
    { id: 'm3', organizationId: 'sprocket', userId: 'dana', role: 'owner', createdAt: new Date() },
  ]);
});

afterEach(async () => {
  await close();
});

describe('create', () => {
  it('writes a pending invitation, with its sender, and holds its teams in the same transaction', async () => {
    const { store, held } = storeKnowing(['t-general']);
    const answer = await store.create(newInvite({ tokenHash: 'hash-1' }), ['t-general']);

    expect(answer).toEqual({
      kind: 'created',
      invitation: {
        id: expect.any(String),
        workspaceId: 'acme',
        email: 'cleo@example.test',
        role: 'member',
        status: 'pending',
        expiresAt: WEEK_ON,
        createdAt: AT,
        senderId: 'dana',
        emailStatus: 'off',
        emailSentAt: null,
        senderName: 'Dana Ortiz',
        senderRole: 'owner',
      },
    });
    if (answer.kind !== 'created') return;
    expect(held).toEqual([
      { workspaceId: 'acme', invitationId: answer.invitation.id, teamIds: ['t-general'] },
    ]);
    const [row] = await db.select().from(schema.invitation);
    expect(row?.tokenHash).toBe('hash-1');
    expect(await hookRows()).toEqual([`hook-${answer.invitation.id}`]);
  });

  it('keeps nothing when a team is unknown: no invitation, and nothing the hook wrote', async () => {
    const { store, held } = storeKnowing(['t-general']);
    expect(await store.create(newInvite(), ['t-general', 't-elsewhere'])).toEqual({
      kind: 'unknown-team',
    });
    expect(await db.select().from(schema.invitation)).toEqual([]);
    expect(await hookRows()).toEqual([]);
    expect(held).toEqual([]);
  });

  it('holds no team with no hook to hold it', async () => {
    const store = createInvitationStore(db);
    expect(await store.create(newInvite(), ['t-general'])).toEqual({ kind: 'unknown-team' });
    expect(await db.select().from(schema.invitation)).toEqual([]);
    expect((await store.create(newInvite(), [])).kind).toBe('created');
  });

  it('rolls back and rejects when a hook throws', async () => {
    const { store } = storeKnowing([], {
      onInvited: async (tx, hold) => {
        await hookRow(tx, hold.invitationId);
        throw new Error('company could not hold the teams');
      },
    });
    await expect(store.create(newInvite(), [])).rejects.toThrow('company could not hold the teams');
    expect(await db.select().from(schema.invitation)).toEqual([]);
    expect(await hookRows()).toEqual([]);
  });

  it('answers the pending invitation an address has, whatever its case, and writes nothing', async () => {
    const { store, held } = storeKnowing(['t-general']);
    const first = await created(store);

    const again = await store.create(
      newInvite({ email: 'Cleo@Example.TEST', senderId: 'lee', role: 'admin' }),
      ['t-general'],
    );

    expect(again).toEqual({ kind: 'already-invited', invitation: first });
    expect(await db.select({ id: schema.invitation.id }).from(schema.invitation)).toEqual([
      { id: first.id },
    ]);
    expect(held).toHaveLength(1);
    expect(await hookRows()).toEqual([`hook-${first.id}`]);
  });

  it('lets an address be invited again once its invitation is closed, and in another workspace', async () => {
    const { store } = storeKnowing([]);
    const first = await created(store);
    expect(await store.revoke('acme', first.id)).toBe(true);
    expect((await store.create(newInvite(), [])).kind).toBe('created');
    expect((await store.create(newInvite({ workspaceId: 'sprocket' }), [])).kind).toBe('created');
  });
});

describe('reading', () => {
  it('lists the pending invitations, expired ones included, newest first', async () => {
    const { store } = storeKnowing([]);
    const older = await created(store, {
      email: 'old@example.test',
      at: new Date(AT.getTime() - 2 * HOUR),
      expiresAt: new Date(AT.getTime() - HOUR),
    });
    const newer = await created(store, { email: 'new@example.test', senderId: 'lee' });
    const revoked = await created(store, { email: 'gone@example.test' });
    await store.revoke('acme', revoked.id);
    await created(store, { workspaceId: 'sprocket', email: 'elsewhere@example.test' });

    expect(await store.pendingOf('acme')).toEqual([newer, older]);
    expect(newer).toMatchObject({ senderName: 'Lee Park', senderRole: 'admin' });
  });

  it("reads a sender out of the workspace as having no role there, and one's new role as it is", async () => {
    const { store } = storeKnowing([]);
    const byLee = await created(store, { senderId: 'lee', role: 'admin' });
    await db
      .delete(schema.member)
      .where(and(eq(schema.member.organizationId, 'acme'), eq(schema.member.userId, 'lee')));
    expect(await store.find('acme', byLee.id)).toMatchObject({
      senderName: 'Lee Park',
      senderRole: null,
    });
  });

  it("finds one invitation of the workspace, whatever its status, and never another workspace's", async () => {
    const { store } = storeKnowing([]);
    const invitation = await created(store);
    expect(await store.find('acme', invitation.id)).toEqual(invitation);
    expect(await store.find('sprocket', invitation.id)).toBeNull();
    expect(await store.find('acme', 'no-such-invite')).toBeNull();
    await store.revoke('acme', invitation.id);
    expect(await store.find('acme', invitation.id)).toMatchObject({ status: 'canceled' });
  });

  it('counts the pending invitations not yet expired', async () => {
    const { store } = storeKnowing([]);
    await created(store, { email: 'a@example.test' });
    await created(store, { email: 'b@example.test', expiresAt: AT });
    const gone = await created(store, { email: 'c@example.test' });
    await store.revoke('acme', gone.id);
    await created(store, { workspaceId: 'sprocket', email: 'd@example.test' });
    expect(await store.pendingCount('acme', AT)).toBe(1);
    expect(await store.pendingCount('acme', new Date(AT.getTime() - 1))).toBe(2);
  });

  it('says whether an address is a member of the workspace, whatever its case', async () => {
    const { store } = storeKnowing([]);
    expect(await store.isMember('acme', 'lee@acme.test')).toBe(true);
    expect(await store.isMember('acme', 'dana@acme.test')).toBe(true);
    expect(await store.isMember('sprocket', 'lee@acme.test')).toBe(false);
    expect(await store.isMember('acme', 'cleo@example.test')).toBe(false);
  });
});

describe('renew', () => {
  it('gives a new token and sender, and a new expiry only when one is given', async () => {
    const { store } = storeKnowing([]);
    const invitation = await created(store, { tokenHash: 'hash-1' });

    const linked = await store.renew({
      workspaceId: 'acme',
      invitationId: invitation.id,
      tokenHash: 'hash-2',
      senderId: 'lee',
    });
    expect(linked).toEqual({
      ...invitation,
      senderId: 'lee',
      senderName: 'Lee Park',
      senderRole: 'admin',
    });

    const later = new Date(WEEK_ON.getTime() + HOUR);
    const resent = await store.renew({
      workspaceId: 'acme',
      invitationId: invitation.id,
      tokenHash: 'hash-3',
      senderId: 'dana',
      expiresAt: later,
    });
    expect(resent).toEqual({ ...invitation, expiresAt: later });
    const [row] = await db.select().from(schema.invitation);
    expect(row?.tokenHash).toBe('hash-3');
  });

  it("is not-pending for a closed invitation and for another workspace's", async () => {
    const { store } = storeKnowing([]);
    const invitation = await created(store, { tokenHash: 'hash-1' });
    const change = { invitationId: invitation.id, tokenHash: 'hash-2', senderId: 'lee' };
    expect(await store.renew({ ...change, workspaceId: 'sprocket' })).toBe('not-pending');
    await store.revoke('acme', invitation.id);
    expect(await store.renew({ ...change, workspaceId: 'acme' })).toBe('not-pending');
    const [row] = await db.select().from(schema.invitation);
    expect(row).toMatchObject({ tokenHash: 'hash-1', inviterId: 'dana' });
  });
});

describe('emails', () => {
  it('records how the email went', async () => {
    const { store } = storeKnowing([]);
    const invitation = await created(store);
    await store.recordEmail({ invitationId: invitation.id, status: 'sent', at: AT });
    expect(await store.find('acme', invitation.id)).toMatchObject({
      emailStatus: 'sent',
      emailSentAt: AT,
    });
    await store.recordEmail({ invitationId: invitation.id, status: 'failed', at: null });
    expect(await store.find('acme', invitation.id)).toMatchObject({
      emailStatus: 'failed',
      emailSentAt: null,
    });
  });

  it('counts the emails logged since a moment, by sender across workspaces, by workspace and by invitation', async () => {
    const { store } = storeKnowing([]);
    const one = await created(store, { email: 'one@example.test' });
    const two = await created(store, { email: 'two@example.test' });
    const elsewhere = await created(store, { workspaceId: 'sprocket', email: 'e@example.test' });
    const since = new Date(AT.getTime() - 24 * HOUR);
    const log = (invitationId: string, workspaceId: string, senderId: string, at: Date) =>
      store.recordSend({ workspaceId, invitationId, senderId, at });

    await log(one.id, 'acme', 'dana', AT);
    await log(one.id, 'acme', 'lee', AT);
    await log(two.id, 'acme', 'dana', AT);
    await log(elsewhere.id, 'sprocket', 'dana', AT);
    // Before the window: none of these count.
    await log(one.id, 'acme', 'dana', since);
    await log(two.id, 'acme', 'dana', new Date(since.getTime() - 1));

    expect(
      await store.sendCounts({
        workspaceId: 'acme',
        invitationId: one.id,
        senderId: 'dana',
        since,
      }),
    ).toEqual({ bySender: 3, byWorkspace: 3, byInvitation: 2 });
    expect(
      await store.sendCounts({ workspaceId: 'acme', invitationId: null, senderId: 'lee', since }),
    ).toEqual({ bySender: 1, byWorkspace: 3, byInvitation: 0 });
    expect(
      await store.sendCounts({
        workspaceId: 'sprocket',
        invitationId: elsewhere.id,
        senderId: 'dana',
        since,
      }),
    ).toEqual({ bySender: 3, byWorkspace: 1, byInvitation: 1 });
  });
});

describe('revoke', () => {
  it('cancels a pending invitation and lets go of its teams in the same transaction, once', async () => {
    const { store, closed } = storeKnowing([]);
    const invitation = await created(store);
    expect(await store.revoke('acme', invitation.id)).toBe(true);
    expect(await store.find('acme', invitation.id)).toMatchObject({ status: 'canceled' });
    expect(closed).toEqual([{ workspaceId: 'acme', invitationId: invitation.id }]);
    expect(await hookRows()).toContain(`hook-closed-${invitation.id}`);

    expect(await store.revoke('acme', invitation.id)).toBe(false);
    expect(closed).toHaveLength(1);
  });

  it("is false for another workspace's invitation, and changes nothing", async () => {
    const { store, closed } = storeKnowing([]);
    const invitation = await created(store);
    expect(await store.revoke('sprocket', invitation.id)).toBe(false);
    expect(await store.revoke('acme', 'no-such-invite')).toBe(false);
    expect(await store.find('acme', invitation.id)).toMatchObject({ status: 'pending' });
    expect(closed).toEqual([]);
  });

  it('stays pending when letting go of its teams fails', async () => {
    const { store } = storeKnowing([], {
      onInvitationClosed: async (tx, ids) => {
        await hookRow(tx, `closed-${ids.invitationId}`);
        throw new Error('company could not let go');
      },
    });
    const invitation = await created(store);
    await expect(store.revoke('acme', invitation.id)).rejects.toThrow('company could not let go');
    expect(await store.find('acme', invitation.id)).toMatchObject({ status: 'pending' });
    expect(await hookRows()).not.toContain(`hook-closed-${invitation.id}`);
  });
});
