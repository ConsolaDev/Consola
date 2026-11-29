import { asc } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { TeamStore } from '../../application/ports.js';
import type { Database } from './database.js';
import { openTestDatabase } from './database.test-helpers.js';
import { dropInvitationTeams, holdInvitationTeams } from './invitationTeams.js';
import { invitationTeams } from './tables.js';
import { createTeamStore, openWorkspace } from './teams.js';

let db: Database;
let close: () => Promise<void>;
let teams: TeamStore;

/** Opens `workspaceId` with its first team, and a second team, `Design`. */
async function workspace(workspaceId: string) {
  await db.transaction((tx) => openWorkspace(tx, { workspaceId, ownerId: 'person-dana' }));
  const design = await teams.create(workspaceId, 'Design');
  if (design === 'name-taken') throw new Error('Design was taken');
  const first = (await teams.list(workspaceId)).find((team) => team.first);
  if (!first) throw new Error(`${workspaceId} has no first team`);
  return { firstId: first.id, designId: design.id };
}

/** Every hold, as stored. */
function holds() {
  return db
    .select({
      workspaceId: invitationTeams.workspaceId,
      invitationId: invitationTeams.invitationId,
      teamId: invitationTeams.teamId,
    })
    .from(invitationTeams)
    .orderBy(asc(invitationTeams.invitationId), asc(invitationTeams.teamId));
}

const sorted = <T>(items: T[], key: (item: T) => string) =>
  [...items].sort((a, b) => key(a).localeCompare(key(b)));

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  teams = createTeamStore(db);
});

afterEach(async () => {
  await close();
});

describe('holding teams for an invitation', () => {
  it('holds each team once, whatever the list repeats, and the first team too', async () => {
    const acme = await workspace('acme');
    const answer = await db.transaction((tx) =>
      holdInvitationTeams(tx, {
        workspaceId: 'acme',
        invitationId: 'inv-1',
        teamIds: [acme.designId, acme.firstId, acme.designId],
      }),
    );
    expect(answer).toBe('held');
    expect(await holds()).toEqual(
      sorted(
        [
          { workspaceId: 'acme', invitationId: 'inv-1', teamId: acme.designId },
          { workspaceId: 'acme', invitationId: 'inv-1', teamId: acme.firstId },
        ],
        (hold) => hold.teamId,
      ),
    );
  });

  it('holds nothing for no teams', async () => {
    await workspace('acme');
    expect(
      await db.transaction((tx) =>
        holdInvitationTeams(tx, { workspaceId: 'acme', invitationId: 'inv-1', teamIds: [] }),
      ),
    ).toBe('held');
    expect(await holds()).toEqual([]);
  });

  it('is unknown-team for a team of another workspace, or none, and holds nothing', async () => {
    const acme = await workspace('acme');
    const sprocket = await workspace('sprocket');
    for (const teamIds of [[acme.firstId, sprocket.designId], ['no-such-team']]) {
      expect(
        await db.transaction((tx) =>
          holdInvitationTeams(tx, { workspaceId: 'acme', invitationId: 'inv-1', teamIds }),
        ),
      ).toBe('unknown-team');
    }
    expect(await holds()).toEqual([]);
  });

  it('shows the held invitations on each team they hold, and lets go of them', async () => {
    const acme = await workspace('acme');
    const sprocket = await workspace('sprocket');
    await db.transaction(async (tx) => {
      await holdInvitationTeams(tx, {
        workspaceId: 'acme',
        invitationId: 'inv-1',
        teamIds: [acme.firstId, acme.designId],
      });
      await holdInvitationTeams(tx, {
        workspaceId: 'acme',
        invitationId: 'inv-2',
        teamIds: [acme.designId],
      });
      await holdInvitationTeams(tx, {
        workspaceId: 'sprocket',
        invitationId: 'inv-3',
        teamIds: [sprocket.firstId],
      });
    });

    const invitationsOf = async (workspaceId: string) =>
      (await teams.list(workspaceId)).map((team) => [team.name, team.invitationIds]);
    expect(await invitationsOf('acme')).toEqual([
      ['General', ['inv-1']],
      ['Design', ['inv-1', 'inv-2']],
    ]);

    await db.transaction((tx) =>
      dropInvitationTeams(tx, { workspaceId: 'acme', invitationId: 'inv-1' }),
    );
    expect(await invitationsOf('acme')).toEqual([
      ['General', []],
      ['Design', ['inv-2']],
    ]);
    // Another workspace's holds are its own, even under an id it shares.
    await db.transaction((tx) =>
      dropInvitationTeams(tx, { workspaceId: 'acme', invitationId: 'inv-3' }),
    );
    expect(await invitationsOf('sprocket')).toEqual([
      ['General', ['inv-3']],
      ['Design', []],
    ]);
  });

  it('lets go of a hold when its team is deleted', async () => {
    const acme = await workspace('acme');
    await db.transaction((tx) =>
      holdInvitationTeams(tx, {
        workspaceId: 'acme',
        invitationId: 'inv-1',
        teamIds: [acme.designId],
      }),
    );
    expect(await teams.remove('acme', acme.designId)).toBe('removed');
    expect(await holds()).toEqual([]);
  });
});
