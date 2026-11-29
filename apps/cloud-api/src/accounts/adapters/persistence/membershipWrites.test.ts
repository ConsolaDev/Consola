import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MembershipWrites } from '../../application/ports.js';
import type { Database, Transaction } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { createMembershipWrites } from './membershipWrites.js';
import { schema } from './schema.js';

let db: Database;
let close: () => Promise<void>;
let writes: MembershipWrites;

async function workspace(id: string) {
  await db
    .insert(schema.organization)
    .values({ id, name: `Workspace ${id}`, slug: id, region: 'eu', createdAt: new Date() });
}

async function member(workspaceId: string, userId: string, role: string) {
  await db.insert(schema.member).values({
    id: `${workspaceId}-${userId}`,
    organizationId: workspaceId,
    userId,
    role,
    createdAt: new Date(),
  });
}

/** The person's role in the workspace as stored, or null when they are not in it. */
async function roleIn(workspaceId: string, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ role: schema.member.role })
    .from(schema.member)
    .where(and(eq(schema.member.organizationId, workspaceId), eq(schema.member.userId, userId)));
  return row?.role ?? null;
}

/** A row only a hook writes, in a table of accounts', to see whether its writes commit. */
const hookRow = (on: Transaction, ids: { workspaceId: string; personId: string }) =>
  on.insert(schema.verification).values({
    id: `left-${ids.workspaceId}-${ids.personId}`,
    identifier: ids.personId,
    value: 'left',
    expiresAt: new Date('2027-01-01'),
  });

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  await db.insert(schema.user).values([
    { id: 'dana', name: 'Dana', email: 'dana@acme.test', emailVerified: true },
    { id: 'lee', name: 'Lee', email: 'lee@sprocket.test', emailVerified: true },
    { id: 'sam', name: 'Sam', email: 'sam@sprocket.test', emailVerified: true },
  ]);
  await workspace('acme');
  await workspace('sprocket');
  writes = createMembershipWrites(db);
});

afterEach(async () => {
  await close();
});

describe('changing a role', () => {
  it("changes the member's role in that workspace alone", async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');
    await member('sprocket', 'lee', 'member');

    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'lee', role: 'admin', by: 'dana' }),
    ).toBe('changed');
    expect(await roleIn('acme', 'lee')).toBe('admin');
    expect(await roleIn('sprocket', 'lee')).toBe('member');
  });

  it('is not-a-member for someone outside the workspace, and writes nothing', async () => {
    await member('acme', 'dana', 'owner');
    await member('sprocket', 'lee', 'member');

    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'lee', role: 'admin', by: 'dana' }),
    ).toBe('not-a-member');
    expect(await roleIn('acme', 'lee')).toBeNull();
    expect(await roleIn('sprocket', 'lee')).toBe('member');
  });

  it('keeps the last owner: demoting them is last-owner, and changes nothing', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'admin');

    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'dana', role: 'admin', by: 'dana' }),
    ).toBe('last-owner');
    expect(await roleIn('acme', 'dana')).toBe('owner');
  });

  it('demotes one of two owners, and counts only owners of that workspace', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'owner');
    await member('sprocket', 'sam', 'owner');

    expect(
      await writes.changeRole({
        workspaceId: 'acme',
        personId: 'dana',
        role: 'member',
        by: 'dana',
      }),
    ).toBe('changed');
    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'lee', role: 'admin', by: 'lee' }),
    ).toBe('last-owner');
    expect(await roleIn('acme', 'lee')).toBe('owner');
  });

  it('leaves one owner when two owners demote each other at once', async () => {
    // PGlite runs one transaction at a time, so this shows the judgement over the rows each
    // transaction reads, not the row locks, which only a real Postgres would contend for.
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'owner');

    const answers = await Promise.all([
      writes.changeRole({ workspaceId: 'acme', personId: 'dana', role: 'member', by: 'lee' }),
      writes.changeRole({ workspaceId: 'acme', personId: 'lee', role: 'member', by: 'dana' }),
    ]);
    expect([...answers].sort()).toEqual(['changed', 'last-owner']);
    const owners = await db
      .select({ userId: schema.member.userId })
      .from(schema.member)
      .where(and(eq(schema.member.organizationId, 'acme'), eq(schema.member.role, 'owner')));
    expect(owners).toHaveLength(1);
  });

  it('may make someone an owner, or leave an owner one', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');

    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'lee', role: 'owner', by: 'dana' }),
    ).toBe('changed');
    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'dana', role: 'owner', by: 'dana' }),
    ).toBe('changed');
    expect(await roleIn('acme', 'lee')).toBe('owner');
    expect(await roleIn('acme', 'dana')).toBe('owner');
  });
});

describe('removing a member', () => {
  it('takes the person out of that workspace alone', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');
    await member('sprocket', 'lee', 'member');

    expect(await writes.remove({ workspaceId: 'acme', personId: 'lee', by: 'dana' })).toBe(
      'removed',
    );
    expect(await roleIn('acme', 'lee')).toBeNull();
    expect(await roleIn('sprocket', 'lee')).toBe('member');
    expect(await roleIn('acme', 'dana')).toBe('owner');
  });

  it('is not-a-member for someone outside the workspace', async () => {
    await member('acme', 'dana', 'owner');
    expect(await writes.remove({ workspaceId: 'acme', personId: 'lee', by: 'dana' })).toBe(
      'not-a-member',
    );
  });

  it('keeps the last owner, and removes one of two', async () => {
    await member('acme', 'dana', 'owner');
    expect(await writes.remove({ workspaceId: 'acme', personId: 'dana', by: 'dana' })).toBe(
      'last-owner',
    );
    expect(await roleIn('acme', 'dana')).toBe('owner');

    await member('acme', 'lee', 'owner');
    expect(await writes.remove({ workspaceId: 'acme', personId: 'dana', by: 'dana' })).toBe(
      'removed',
    );
    expect(await roleIn('acme', 'dana')).toBeNull();
  });
});

describe('who may make a change, judged again at the write', () => {
  // Each change is judged on the rows it locks, whatever its asker read before: here a change to
  // a role lands between the read and the write, as another request's would.

  it("refuses an admin's change of a member an owner has made an owner since", async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'admin');
    await member('acme', 'sam', 'member');
    // Lee read Sam as a member, then Dana made Sam an owner.
    await db.update(schema.member).set({ role: 'owner' }).where(eq(schema.member.id, 'acme-sam'));

    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'sam', role: 'admin', by: 'lee' }),
    ).toBe('not-allowed');
    expect(await writes.remove({ workspaceId: 'acme', personId: 'sam', by: 'lee' })).toBe(
      'not-allowed',
    );
    expect(await roleIn('acme', 'sam')).toBe('owner');
  });

  it('refuses an asker demoted since, and lets one promoted since', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'admin');
    await member('acme', 'sam', 'member');
    await db.update(schema.member).set({ role: 'member' }).where(eq(schema.member.id, 'acme-lee'));

    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'sam', role: 'admin', by: 'lee' }),
    ).toBe('not-allowed');
    expect(await writes.remove({ workspaceId: 'acme', personId: 'sam', by: 'lee' })).toBe(
      'not-allowed',
    );
    expect(await roleIn('acme', 'sam')).toBe('member');

    await db.update(schema.member).set({ role: 'owner' }).where(eq(schema.member.id, 'acme-lee'));
    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'sam', role: 'owner', by: 'lee' }),
    ).toBe('changed');
  });

  it('refuses an asker out of the workspace by then, and changes nothing', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'sam', 'member');
    await member('sprocket', 'lee', 'owner');

    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'sam', role: 'admin', by: 'lee' }),
    ).toBe('caller-not-a-member');
    expect(await writes.remove({ workspaceId: 'acme', personId: 'sam', by: 'lee' })).toBe(
      'caller-not-a-member',
    );
    expect(await roleIn('acme', 'sam')).toBe('member');
  });

  it('lets anyone take themselves out, and a member no one else', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');
    await member('acme', 'sam', 'member');

    expect(await writes.remove({ workspaceId: 'acme', personId: 'sam', by: 'lee' })).toBe(
      'not-allowed',
    );
    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'lee', role: 'admin', by: 'lee' }),
    ).toBe('not-allowed');
    expect(await writes.remove({ workspaceId: 'acme', personId: 'lee', by: 'lee' })).toBe(
      'removed',
    );
    expect(await roleIn('acme', 'lee')).toBeNull();
    expect(await roleIn('acme', 'sam')).toBe('member');
  });

  it('judges the last owner before who asks', async () => {
    // So of two owners demoting each other at once, the one who goes second is told the
    // workspace would have no owner, though by then they are no owner themselves.
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');

    expect(
      await writes.changeRole({ workspaceId: 'acme', personId: 'dana', role: 'member', by: 'lee' }),
    ).toBe('last-owner');
    expect(await writes.remove({ workspaceId: 'acme', personId: 'dana', by: 'lee' })).toBe(
      'last-owner',
    );
    expect(await roleIn('acme', 'dana')).toBe('owner');
  });
});

describe("the membership writes' onLeft", () => {
  it('is handed the ids inside the transaction, with the member row already gone', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');
    const heard: Array<{ ids: unknown; rows: number }> = [];
    const store = createMembershipWrites(db, {
      onLeft: async (tx, ids) => {
        const rows = await tx
          .select()
          .from(schema.member)
          .where(
            and(
              eq(schema.member.organizationId, ids.workspaceId),
              eq(schema.member.userId, ids.personId),
            ),
          );
        heard.push({ ids, rows: rows.length });
      },
    });

    expect(await store.remove({ workspaceId: 'acme', personId: 'lee', by: 'dana' })).toBe(
      'removed',
    );
    expect(heard).toEqual([{ ids: { workspaceId: 'acme', personId: 'lee' }, rows: 0 }]);
  });

  it('commits what it writes with the removal', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');
    const store = createMembershipWrites(db, {
      onLeft: async (tx, ids) => {
        await hookRow(tx, ids);
      },
    });

    await store.remove({ workspaceId: 'acme', personId: 'lee', by: 'dana' });
    expect(
      await db.select({ identifier: schema.verification.identifier }).from(schema.verification),
    ).toEqual([{ identifier: 'lee' }]);
  });

  it('that throws keeps the member and nothing it wrote, and rejects', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');
    const store = createMembershipWrites(db, {
      onLeft: async (tx, ids) => {
        await hookRow(tx, ids);
        throw new Error('the team places could not be taken away');
      },
    });

    await expect(
      store.remove({ workspaceId: 'acme', personId: 'lee', by: 'dana' }),
    ).rejects.toThrow('the team places could not be taken away');
    expect(await roleIn('acme', 'lee')).toBe('member');
    expect(await db.select().from(schema.verification)).toEqual([]);
  });

  it('is not called for a removal refused, nor for a role change', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');
    const heard: unknown[] = [];
    const store = createMembershipWrites(db, {
      onLeft: async (_tx, ids) => {
        heard.push(ids);
      },
    });

    expect(await store.remove({ workspaceId: 'acme', personId: 'dana', by: 'dana' })).toBe(
      'last-owner',
    );
    expect(await store.remove({ workspaceId: 'acme', personId: 'sam', by: 'dana' })).toBe(
      'not-a-member',
    );
    expect(await store.remove({ workspaceId: 'acme', personId: 'dana', by: 'lee' })).toBe(
      'last-owner',
    );
    expect(
      await store.changeRole({ workspaceId: 'acme', personId: 'lee', role: 'admin', by: 'dana' }),
    ).toBe('changed');
    expect(heard).toEqual([]);
  });
});

describe('the invitations to a person who is removed', () => {
  const invite = (id: string, workspaceId: string, email: string, status = 'pending') =>
    db.insert(schema.invitation).values({
      id,
      organizationId: workspaceId,
      email,
      role: 'member',
      status,
      expiresAt: new Date('2099-01-01'),
      inviterId: 'dana',
      tokenHash: `hash-${id}`,
    });
  const statuses = async () =>
    (
      await db
        .select({ id: schema.invitation.id, status: schema.invitation.status })
        .from(schema.invitation)
    ).sort((a, b) => a.id.localeCompare(b.id));

  it("cancel in the removal's transaction, hooking each, and only that workspace's, to their address", async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');
    await invite('a1', 'acme', 'LEE@sprocket.test');
    await invite('a2', 'acme', 'sam@sprocket.test');
    await invite('a3', 'acme', 'lee@sprocket.test', 'rejected');
    await invite('s1', 'sprocket', 'lee@sprocket.test');
    const closed: unknown[] = [];
    const store = createMembershipWrites(db, {
      onInvitationClosed: async (_tx, ids) => {
        closed.push(ids);
      },
    });

    expect(await store.remove({ workspaceId: 'acme', personId: 'lee', by: 'dana' })).toBe(
      'removed',
    );
    expect(await statuses()).toEqual([
      { id: 'a1', status: 'canceled' },
      { id: 'a2', status: 'pending' },
      { id: 'a3', status: 'rejected' },
      { id: 's1', status: 'pending' },
    ]);
    expect(closed).toEqual([{ workspaceId: 'acme', invitationId: 'a1' }]);
  });

  it('cancel when the person leaves, and stay pending when the removal is refused', async () => {
    await member('acme', 'dana', 'owner');
    await member('acme', 'lee', 'member');
    await invite('a1', 'acme', 'lee@sprocket.test');
    await invite('a2', 'acme', 'dana@acme.test');

    expect(await writes.remove({ workspaceId: 'acme', personId: 'dana', by: 'dana' })).toBe(
      'last-owner',
    );
    expect((await statuses()).map((row) => row.status)).toEqual(['pending', 'pending']);
    expect(await writes.remove({ workspaceId: 'acme', personId: 'lee', by: 'lee' })).toBe(
      'removed',
    );
    expect(await statuses()).toEqual([
      { id: 'a1', status: 'canceled' },
      { id: 'a2', status: 'pending' },
    ]);
  });
});
