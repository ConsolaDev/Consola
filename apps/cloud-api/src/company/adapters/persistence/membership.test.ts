import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TeamStore } from '../../application/ports.js';
import type { Database } from './database.js';
import { nextMillisecond, openTestDatabase } from './database.test-helpers.js';
import { leaveWorkspace } from './membership.js';
import { slackPersonLinks } from './slackTables.js';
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
