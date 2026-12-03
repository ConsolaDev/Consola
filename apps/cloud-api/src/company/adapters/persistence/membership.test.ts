import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TeamStore } from '../../application/ports.js';
import type { Database } from './database.js';
import { nextMillisecond, openTestDatabase } from './database.test-helpers.js';
import { holdInvitationTeams } from './invitationTeams.js';
import type { ForgottenSignIn } from '../../application/connectionPorts.js';
import type { Sealed } from '../../domain/slack.js';
import { createConnectionStore } from './connections.js';
import { joinWorkspace, leaveWorkspace } from './membership.js';
import { slackPersonLinks } from './slackTables.js';
import { invitationTeams } from './tables.js';
import { createTeamStore, openWorkspace } from './teams.js';

let db: Database;
let close: () => Promise<void>;
let teams: TeamStore;

/** Opens `workspaceId` with `ownerId` in its first team, and a second team, `Design`. */
async function workspace(workspaceId: string, ownerId: string) {
  await db.transaction((tx) => openWorkspace(tx, { workspaceId, ownerId }));
  const design = await teams.create(workspaceId, 'Design');
  if (design === 'name-taken') throw new Error('Design was taken');
  const first = (await teams.list(workspaceId)).find((team) => team.first);
  if (!first) throw new Error(`${workspaceId} has no first team`);
  return { firstId: first.id, designId: design.id };
}

async function link(workspaceId: string, personId: string, slackUserId: string) {
  await db.insert(slackPersonLinks).values({
    workspaceId,
    slackTeamId: 'T-SPROCKET',
    slackUserId,
    personId,
    linkedAt: new Date(),
  });
}

/** Who is linked in the workspace, by Slack user. */
async function linksIn(workspaceId: string) {
  return db
    .select({ personId: slackPersonLinks.personId, slackUserId: slackPersonLinks.slackUserId })
    .from(slackPersonLinks)
    .where(eq(slackPersonLinks.workspaceId, workspaceId))
    .orderBy(asc(slackPersonLinks.slackUserId));
}

/** Each team of the workspace, by name, with who is in it. */
async function placesIn(workspaceId: string) {
  return (await teams.list(workspaceId)).map((team) => [team.name, team.memberIds]);
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  teams = createTeamStore(db);
});

afterEach(async () => {
  await close();
});

describe('leaving a workspace, in company’s tables', () => {
  it('takes the person out of every team of that workspace and drops their Slack links there', async () => {
    const acme = await workspace('acme', 'person-dana');
    const sprocket = await workspace('sprocket', 'person-sam');
    for (const teamId of [acme.firstId, acme.designId]) {
      await teams.addMember('acme', teamId, 'person-lee');
    }
    await teams.addMember('acme', acme.designId, 'person-dana');
    // A millisecond on, so Lee's place reads back after Sam's.
    await nextMillisecond();
    await teams.addMember('sprocket', sprocket.firstId, 'person-lee');
    await link('acme', 'person-lee', 'U-LEE');
    await link('acme', 'person-lee', 'U-LEE-2');
    await link('acme', 'person-dana', 'U-DANA');
    await link('sprocket', 'person-lee', 'U-LEE');

    await db.transaction((tx) =>
      leaveWorkspace(tx, { workspaceId: 'acme', personId: 'person-lee' }),
    );

    expect(await placesIn('acme')).toEqual([
      ['General', ['person-dana']],
      ['Design', ['person-dana']],
    ]);
    expect(await linksIn('acme')).toEqual([{ personId: 'person-dana', slackUserId: 'U-DANA' }]);
    // Another workspace's places and links are its own.
    expect(await placesIn('sprocket')).toEqual([
      ['General', ['person-sam', 'person-lee']],
      ['Design', []],
    ]);
    expect(await linksIn('sprocket')).toEqual([{ personId: 'person-lee', slackUserId: 'U-LEE' }]);
  });

  it('forgets their sign-ins to its MCP connections, in the same transaction, and says which went', async () => {
    await workspace('acme', 'person-dana');
    const store = createConnectionStore(db);
    const settings = {
      url: 'https://mcp.sprocket.example/mcp',
      header: 'authorization',
      scheme: 'bearer' as const,
      auth: 'oauth' as const,
      oauth: null,
      serviceAccount: null,
    };
    const sealed = (text: string) => ({ sealed: `v2.${text}` as Sealed, keyId: 'k' });
    await store.insertMcp({
      connection: {
        workspaceId: 'acme',
        connectionId: 'c1',
        factoryId: null,
        name: 'tracker',
        displayName: 'Tracker',
        settings,
        health: 'unchecked',
        reconnectReason: null,
        credentialVersion: 0,
        connectedBy: 'person-dana',
        connectedAt: '2026-12-02T10:00:00.000Z',
      },
      secret: null,
      grants: [],
    });
    await store.saveSignIn('acme', 'c1', {
      version: 0,
      settings,
      tokens: {
        access: { ...sealed('at'), issuedAt: null, expiresAt: null },
        refresh: sealed('rt'),
        grantedBy: 'person-lee',
      },
      clientSecret: null,
    });
    const left = { workspaceId: 'acme', personId: 'person-lee' };
    const told: string[] = [];
    const forgot = (signIns: ForgottenSignIn[]) =>
      told.push(...signIns.map((each) => `${each.connectionId} ${each.secrets.refresh?.sealed}`));

    // Undone with the leaving.
    await expect(
      db.transaction(async (tx) => {
        await leaveWorkspace(tx, left);
        throw new Error('the removal failed after');
      }),
    ).rejects.toThrow('the removal failed after');
    expect((await store.signInNow('acme', 'c1'))?.secrets.access).not.toBeNull();

    await db.transaction((tx) => leaveWorkspace(tx, left, forgot));
    expect(told).toEqual(['c1 v2.rt']);
    expect((await store.signInNow('acme', 'c1'))?.secrets.access).toBeNull();
    expect(await store.findMcp('acme', 'c1')).toMatchObject({
      health: 'needs_reconnect',
      reconnectReason: 'person_left',
    });
  });

  it('changes nothing for someone in no team and with no link', async () => {
    await workspace('acme', 'person-dana');
    await link('acme', 'person-dana', 'U-DANA');
    const before = { places: await placesIn('acme'), links: await linksIn('acme') };

    await db.transaction((tx) =>
      leaveWorkspace(tx, { workspaceId: 'acme', personId: 'person-lee' }),
    );
    expect({ places: await placesIn('acme'), links: await linksIn('acme') }).toEqual(before);
  });

  it('keeps every team, the first one included, though the person leaves it empty', async () => {
    await workspace('acme', 'person-dana');
    await db.transaction((tx) =>
      leaveWorkspace(tx, { workspaceId: 'acme', personId: 'person-dana' }),
    );
    expect(await placesIn('acme')).toEqual([
      ['General', []],
      ['Design', []],
    ]);
  });

  it('writes nothing once the transaction it runs in rolls back', async () => {
    await workspace('acme', 'person-dana');
    await link('acme', 'person-dana', 'U-DANA');
    await expect(
      db.transaction(async (tx) => {
        await leaveWorkspace(tx, { workspaceId: 'acme', personId: 'person-dana' });
        throw new Error('the removal failed after');
      }),
    ).rejects.toThrow('the removal failed after');
    expect(await placesIn('acme')).toEqual([
      ['General', ['person-dana']],
      ['Design', []],
    ]);
    expect(
      await db
        .select({ personId: slackPersonLinks.personId })
        .from(slackPersonLinks)
        .where(eq(slackPersonLinks.workspaceId, 'acme')),
    ).toEqual([{ personId: 'person-dana' }]);
  });
});

/** Holds `teamIds` for the invitation, as inviting someone does. */
async function hold(workspaceId: string, invitationId: string, teamIds: string[]) {
  const answer = await db.transaction((tx) =>
    holdInvitationTeams(tx, { workspaceId, invitationId, teamIds }),
  );
  expect(answer).toBe('held');
}

/** Every hold, by invitation and team. */
async function holds() {
  return db
    .select({ invitationId: invitationTeams.invitationId, teamId: invitationTeams.teamId })
    .from(invitationTeams)
    .orderBy(asc(invitationTeams.invitationId), asc(invitationTeams.teamId));
}

describe('joining a workspace, in company’s tables', () => {
  it('puts the person in the first team and in every team the invitation held, and lets go of the holds', async () => {
    const acme = await workspace('acme', 'person-dana');
    const ops = await teams.create('acme', 'Ops');
    if (ops === 'name-taken') throw new Error('Ops was taken');
    await hold('acme', 'inv-cleo', [acme.designId]);

    await db.transaction((tx) =>
      joinWorkspace(tx, { workspaceId: 'acme', personId: 'person-cleo', invitationId: 'inv-cleo' }),
    );

    expect(await placesIn('acme')).toEqual([
      ['General', ['person-dana', 'person-cleo']],
      ['Design', ['person-cleo']],
      ['Ops', []],
    ]);
    expect(await holds()).toEqual([]);
  });

  it('puts the person in the first team once, though the invitation held it too', async () => {
    const acme = await workspace('acme', 'person-dana');
    await hold('acme', 'inv-cleo', [acme.firstId, acme.designId]);

    await db.transaction((tx) =>
      joinWorkspace(tx, { workspaceId: 'acme', personId: 'person-cleo', invitationId: 'inv-cleo' }),
    );

    expect(await placesIn('acme')).toEqual([
      ['General', ['person-dana', 'person-cleo']],
      ['Design', ['person-cleo']],
    ]);
  });

  it('gives a returning person only their new places: what was left of them there goes', async () => {
    const acme = await workspace('acme', 'person-dana');
    const ops = await teams.create('acme', 'Ops');
    if (ops === 'name-taken') throw new Error('Ops was taken');
    // Left from before: a place in Design and a Slack link, which a removal would have taken.
    await teams.addMember('acme', acme.designId, 'person-cleo');
    await link('acme', 'person-cleo', 'U-CLEO');
    await hold('acme', 'inv-cleo-2', [ops.id]);

    await db.transaction((tx) =>
      joinWorkspace(tx, {
        workspaceId: 'acme',
        personId: 'person-cleo',
        invitationId: 'inv-cleo-2',
      }),
    );

    expect(await placesIn('acme')).toEqual([
      ['General', ['person-dana', 'person-cleo']],
      ['Design', []],
      ['Ops', ['person-cleo']],
    ]);
    expect(await linksIn('acme')).toEqual([]);
  });

  it("leaves another workspace's places, links and holds, and other invitations' holds, alone", async () => {
    const acme = await workspace('acme', 'person-dana');
    const sprocket = await workspace('sprocket', 'person-sam');
    await teams.addMember('sprocket', sprocket.designId, 'person-cleo');
    await link('sprocket', 'person-cleo', 'U-CLEO');
    await hold('acme', 'inv-cleo', [acme.designId]);
    await hold('acme', 'inv-lee', [acme.designId]);
    await hold('sprocket', 'inv-sprocket', [sprocket.designId]);

    await db.transaction((tx) =>
      joinWorkspace(tx, { workspaceId: 'acme', personId: 'person-cleo', invitationId: 'inv-cleo' }),
    );

    expect(await placesIn('sprocket')).toEqual([
      ['General', ['person-sam']],
      ['Design', ['person-cleo']],
    ]);
    expect(await linksIn('sprocket')).toEqual([{ personId: 'person-cleo', slackUserId: 'U-CLEO' }]);
    expect(await holds()).toEqual(
      [
        { invitationId: 'inv-lee', teamId: acme.designId },
        { invitationId: 'inv-sprocket', teamId: sprocket.designId },
      ].sort((a, b) => a.invitationId.localeCompare(b.invitationId)),
    );
  });

  it('writes nothing once the transaction it runs in rolls back', async () => {
    const acme = await workspace('acme', 'person-dana');
    await hold('acme', 'inv-cleo', [acme.designId]);
    await expect(
      db.transaction(async (tx) => {
        await joinWorkspace(tx, {
          workspaceId: 'acme',
          personId: 'person-cleo',
          invitationId: 'inv-cleo',
        });
        throw new Error('the acceptance failed after');
      }),
    ).rejects.toThrow('the acceptance failed after');
    expect(await placesIn('acme')).toEqual([
      ['General', ['person-dana']],
      ['Design', []],
    ]);
    expect(await holds()).toEqual([{ invitationId: 'inv-cleo', teamId: acme.designId }]);
  });

  it('refuses a workspace with no first team', async () => {
    await expect(
      db.transaction((tx) =>
        joinWorkspace(tx, {
          workspaceId: 'nowhere',
          personId: 'person-cleo',
          invitationId: 'inv-cleo',
        }),
      ),
    ).rejects.toThrow('Workspace nowhere has no first team.');
  });
});
