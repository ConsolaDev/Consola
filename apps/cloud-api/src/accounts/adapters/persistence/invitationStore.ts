import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, gt, sql } from 'drizzle-orm';
import type { InvitationRow, InvitationStore } from '../../application/ports.js';
import {
  INVITATION_EMAIL_STATUSES,
  INVITE_LIMITS,
  sendLimitReached,
} from '../../domain/invitation.js';
import type { InvitationStatus } from '../../domain/invitation.js';
import { WORKSPACE_ROLES } from '../../../shared/workspaceRole.js';
import type { Database, Transaction } from './database.js';
import { roleOf } from './roleOf.js';
import { schema } from './schema.js';

type Executor = Database | Transaction;

/** An invitation and the teams it holds for the person it invites, as `onInvited` is told. */
export type InvitationHeld = {
  workspaceId: string;
  invitationId: string;
  teamIds: readonly string[];
};

/** An invitation that is closed, as `onInvitationClosed` is told. */
export type InvitationClosed = { workspaceId: string; invitationId: string };

export type InvitationHooks = {
  /**
   * Runs inside the transaction that makes an invitation, after its row is written: the
   * composition hands in the company part's hold of the teams it puts the person in. `unknown-team`
   * (a team the workspace does not have) undoes the invitation and whatever the hook wrote, and
   * `create` answers it; one that throws undoes them too, and `create` rejects with its error.
   * Without it, an invitation holds no team, and one that names any is `unknown-team`.
   */
  onInvited?: (tx: Transaction, held: InvitationHeld) => Promise<'held' | 'unknown-team'>;
  /**
   * Runs inside the transaction that closes a pending invitation without anyone joining (a
   * revoke), after its status is written: company lets go of the teams it held. One that throws
   * leaves the invitation pending, and the call rejects with its error.
   */
  onInvitationClosed?: (tx: Transaction, closed: InvitationClosed) => Promise<void>;
};

/** Thrown inside `create`'s transaction to undo it when a team is unknown; never escapes it. */
class UnknownTeam extends Error {}

const STATUSES: readonly InvitationStatus[] = ['pending', 'accepted', 'rejected', 'canceled'];

/** One of `known` that is `value`, or an error naming the row: a value nothing here wrote. */
function known<Value extends string>(
  values: readonly Value[],
  value: string | null,
  what: string,
  invitationId: string,
): Value {
  const found = values.find((each) => each === value);
  if (found === undefined) {
    throw new Error(`Invitation ${invitationId} has an unknown ${what}, "${value}".`);
  }
  return found;
}

/**
 * Invitations with their sender's name and role in the invitation's workspace now: no role once
 * they are out of it, which `invitationState` reads as a sender who cannot grant the role.
 */
function rows(db: Executor) {
  return db
    .select({
      id: schema.invitation.id,
      workspaceId: schema.invitation.organizationId,
      email: schema.invitation.email,
      role: schema.invitation.role,
      status: schema.invitation.status,
      expiresAt: schema.invitation.expiresAt,
      createdAt: schema.invitation.createdAt,
      senderId: schema.invitation.inviterId,
      emailStatus: schema.invitation.emailStatus,
      emailSentAt: schema.invitation.emailSentAt,
      senderName: schema.user.name,
      senderRole: schema.member.role,
    })
    .from(schema.invitation)
    .leftJoin(schema.user, eq(schema.user.id, schema.invitation.inviterId))
    .leftJoin(
      schema.member,
      and(
        eq(schema.member.organizationId, schema.invitation.organizationId),
        eq(schema.member.userId, schema.invitation.inviterId),
      ),
    );
}

/** A row as `rows` reads it. */
type Read = {
  id: string;
  workspaceId: string;
  email: string;
  role: string | null;
  status: string;
  expiresAt: Date;
  createdAt: Date;
  senderId: string;
  emailStatus: string;
  emailSentAt: Date | null;
  senderName: string | null;
  senderRole: string | null;
};

/**
 * A stored invitation as the store answers it. A role, status or email status this app never
 * writes is an error rather than a guess, as `roleOf` holds for a member's role.
 */
function asRow(row: Read): InvitationRow {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    email: row.email,
    role: known(WORKSPACE_ROLES, row.role, 'role', row.id),
    status: known(STATUSES, row.status, 'status', row.id),
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    senderId: row.senderId,
    emailStatus: known(INVITATION_EMAIL_STATUSES, row.emailStatus, 'email status', row.id),
    emailSentAt: row.emailSentAt,
    senderName: row.senderName,
    senderRole:
      row.senderRole === null ? null : roleOf({ slug: row.workspaceId, role: row.senderRole }),
  };
}

const ofTheWorkspace = (workspaceId: string, invitationId: string) =>
  and(eq(schema.invitation.organizationId, workspaceId), eq(schema.invitation.id, invitationId));

const pendingOne = (workspaceId: string, invitationId: string) =>
  and(ofTheWorkspace(workspaceId, invitationId), eq(schema.invitation.status, 'pending'));

async function readOne(
  db: Executor,
  workspaceId: string,
  invitationId: string,
): Promise<InvitationRow | null> {
  const [row] = await rows(db).where(ofTheWorkspace(workspaceId, invitationId));
  return row ? asRow(row) : null;
}

/**
 * The advisory-lock classes an email's reservation takes, each in a key space of its own (the
 * two-key form), so a sender's lock never stands in for a workspace's.
 */
const SENDER_SENDS_LOCK = 1;
const WORKSPACE_SENDS_LOCK = 2;

/**
 * Whether another email may go from `senderId`, in the workspace, to `email`, at `at`: the send
 * limits (`sendLimitReached`) judged on the emails logged in the window before it, by the sender
 * in any workspace, in the workspace, and to the address in the workspace (any of its invites,
 * revoked ones too). It first takes the sender's lock and then the workspace's
 * (`pg_advisory_xact_lock`, always in that order, so two reservations never wait on each other
 * in a circle), held until the transaction ends: a reservation that waits counts the emails the
 * one before it logged, since each count, at Postgres's default isolation (read committed), reads
 * what was committed when it runs. The address is held by the workspace's lock, as it is in the
 * workspace.
 */
async function emailsLeft(
  tx: Transaction,
  entry: { workspaceId: string; senderId: string; email: string; at: Date },
): Promise<boolean> {
  const { workspaceId, senderId, email, at } = entry;
  await tx.execute(
    sql`select pg_advisory_xact_lock(${sql.raw(String(SENDER_SENDS_LOCK))}, hashtext(${senderId}))`,
  );
  await tx.execute(
    sql`select pg_advisory_xact_lock(${sql.raw(String(WORKSPACE_SENDS_LOCK))}, hashtext(${workspaceId}))`,
  );
  const sends = schema.invitationSends;
  const inWindow = gt(sends.sentAt, new Date(at.getTime() - INVITE_LIMITS.windowMs));
  const counted = async (where: ReturnType<typeof and>) => {
    const [row] = await tx.select({ n: count() }).from(sends).where(where);
    return row?.n ?? 0;
  };
  const [toAddress] = await tx
    .select({ n: count() })
    .from(sends)
    .innerJoin(schema.invitation, eq(schema.invitation.id, sends.invitationId))
    .where(
      and(
        eq(sends.organizationId, workspaceId),
        eq(sql`lower(${schema.invitation.email})`, email.toLowerCase()),
        inWindow,
      ),
    );
  return !sendLimitReached({
    bySender: await counted(and(eq(sends.senderId, senderId), inWindow)),
    byWorkspace: await counted(and(eq(sends.organizationId, workspaceId), inWindow)),
    byAddress: toAddress?.n ?? 0,
  });
}

/** Logs an email reserved for the invitation, inside the transaction that reserved it. */
async function logEmail(
  tx: Transaction,
  entry: { workspaceId: string; invitationId: string; senderId: string; at: Date },
): Promise<void> {
  await tx.insert(schema.invitationSends).values({
    id: randomUUID(),
    organizationId: entry.workspaceId,
    invitationId: entry.invitationId,
    senderId: entry.senderId,
    sentAt: entry.at,
  });
}

/** A new token and sender, and a new expiry when given, with the email turned off. */
function renewal(change: { tokenHash: string; senderId: string; expiresAt?: Date }) {
  const set: Partial<typeof schema.invitation.$inferInsert> = {
    tokenHash: change.tokenHash,
    inviterId: change.senderId,
    emailStatus: 'off',
    emailSentAt: null,
  };
  if (change.expiresAt) set.expiresAt = change.expiresAt;
  return set;
}

/**
 * Invitations in Better Auth's `invitation` table, with the log of their emails
 * (`invitation_send`). Addresses are kept as `normaliseEmail` leaves them (trimmed, lowercase),
 * and the token only as its hash. A workspace has at most one pending invitation per address,
 * whatever its case, which the chain's `invitation_pending_email_unique` holds (a partial index
 * Better Auth's generator cannot write): a second insert does nothing, and `create` answers the
 * invitation that is there. Two invites to one address at once on Postgres get one invitation:
 * the second insert waits on the first's transaction, then does nothing if it committed.
 *
 * `create` and `revoke` run company's side (`InvitationHooks`) inside their own transaction.
 */
export function createInvitationStore(db: Database, hooks: InvitationHooks = {}): InvitationStore {
  return {
    async create(invitation, teamIds) {
      const { workspaceId, email, role, senderId, tokenHash, expiresAt, at } = invitation;
      const id = randomUUID();
      try {
        return await db.transaction(async (tx) => {
          if (
            invitation.reserveEmail &&
            !(await emailsLeft(tx, { workspaceId, senderId, email, at }))
          ) {
            return { kind: 'limit' as const };
          }
          const [made] = await tx
            .insert(schema.invitation)
            .values({
              id,
              organizationId: workspaceId,
              email,
              role,
              status: 'pending',
              expiresAt,
              createdAt: at,
              inviterId: senderId,
              tokenHash,
              emailStatus: 'off',
            })
            // Only the pending address's index can refuse it: the id and the token's hash are new.
            .onConflictDoNothing()
            .returning({ id: schema.invitation.id });
          if (!made) {
            const [there] = await rows(tx).where(
              and(
                eq(schema.invitation.organizationId, workspaceId),
                eq(schema.invitation.status, 'pending'),
                eq(sql`lower(${schema.invitation.email})`, email.toLowerCase()),
              ),
            );
            if (!there) throw new Error('An invitation was refused, and none is pending for it.');
            return { kind: 'already-invited' as const, invitation: asRow(there) };
          }

          const held = hooks.onInvited
            ? await hooks.onInvited(tx, { workspaceId, invitationId: id, teamIds })
            : teamIds.length === 0
              ? 'held'
              : 'unknown-team';
          if (held === 'unknown-team') throw new UnknownTeam();
          if (invitation.reserveEmail) {
            await logEmail(tx, { workspaceId, invitationId: id, senderId, at });
          }

          const row = await readOne(tx, workspaceId, id);
          if (!row) throw new Error('The new invitation was not read back.');
          return { kind: 'created' as const, invitation: row };
        });
      } catch (error) {
        if (error instanceof UnknownTeam) return { kind: 'unknown-team' };
        throw error;
      }
    },

    async pendingOf(workspaceId) {
      const found = await rows(db)
        .where(
          and(
            eq(schema.invitation.organizationId, workspaceId),
            eq(schema.invitation.status, 'pending'),
          ),
        )
        .orderBy(desc(schema.invitation.createdAt), desc(schema.invitation.id));
      return found.map(asRow);
    },

    find(workspaceId, invitationId) {
      return readOne(db, workspaceId, invitationId);
    },

    async renew(change) {
      const { workspaceId, invitationId } = change;
      const renewed = await db
        .update(schema.invitation)
        .set(renewal(change))
        .where(pendingOne(workspaceId, invitationId))
        .returning({ id: schema.invitation.id });
      if (renewed.length === 0) return 'not-pending';
      return (await readOne(db, workspaceId, invitationId)) ?? 'not-pending';
    },

    renewWithEmail(change) {
      const { workspaceId, invitationId, senderId, at } = change;
      return db.transaction(async (tx) => {
        const [pending] = await tx
          .select({ email: schema.invitation.email })
          .from(schema.invitation)
          .where(pendingOne(workspaceId, invitationId));
        if (!pending) return 'not-pending' as const;
        if (!(await emailsLeft(tx, { workspaceId, senderId, email: pending.email, at }))) {
          return 'limit' as const;
        }
        // Read again under the locks: a revoke may have closed it while this one waited.
        const renewed = await tx
          .update(schema.invitation)
          .set(renewal(change))
          .where(pendingOne(workspaceId, invitationId))
          .returning({ id: schema.invitation.id });
        if (renewed.length === 0) return 'not-pending' as const;
        await logEmail(tx, { workspaceId, invitationId, senderId, at });
        return (await readOne(tx, workspaceId, invitationId)) ?? ('not-pending' as const);
      });
    },

    async recordEmail({ invitationId, status, at }) {
      await db
        .update(schema.invitation)
        .set({ emailStatus: status, emailSentAt: at })
        .where(eq(schema.invitation.id, invitationId));
    },

    async pendingCount(workspaceId, now) {
      const [row] = await db
        .select({ n: count() })
        .from(schema.invitation)
        .where(
          and(
            eq(schema.invitation.organizationId, workspaceId),
            eq(schema.invitation.status, 'pending'),
            gt(schema.invitation.expiresAt, now),
          ),
        );
      return row?.n ?? 0;
    },

    async isMember(workspaceId, email) {
      const [row] = await db
        .select({ id: schema.member.id })
        .from(schema.member)
        .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
        .where(
          and(
            eq(schema.member.organizationId, workspaceId),
            eq(sql`lower(${schema.user.email})`, email.toLowerCase()),
          ),
        )
        .limit(1);
      return row !== undefined;
    },

    revoke(workspaceId, invitationId) {
      return db.transaction(async (tx) => {
        const revoked = await tx
          .update(schema.invitation)
          .set({ status: 'canceled' })
          .where(pendingOne(workspaceId, invitationId))
          .returning({ id: schema.invitation.id });
        if (revoked.length === 0) return false;
        await hooks.onInvitationClosed?.(tx, { workspaceId, invitationId });
        return true;
      });
    },
  };
}
