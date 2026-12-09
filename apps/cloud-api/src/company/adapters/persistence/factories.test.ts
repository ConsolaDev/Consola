import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FactoryStore, TeamStore } from '../../application/ports.js';
import type { Factory } from '../../domain/factory.js';
import type { Team } from '../../domain/team.js';
import type { Database } from './database.js';
import { createFactoryStore } from './factories.js';
import { createTeamStore, openWorkspace } from './teams.js';
import { openTestDatabase } from './database.test-helpers.js';

let db: Database;
let close: () => Promise<void>;
let factories: FactoryStore;
let teams: TeamStore;

/** Opens `workspaceId` as making it does, and answers its first team. */
async function workspace(workspaceId: string): Promise<Team> {
  await db.transaction((tx) => openWorkspace(tx, { workspaceId, ownerId: 'person-dana' }));
  const [first] = await teams.list(workspaceId);
  if (!first) throw new Error(`${workspaceId} has no first team`);
  return first;
}

/** The alias a test gives a factory: its name, lowercased, spaces to dashes. */
const aliasOf = (name: string) => name.toLowerCase().replaceAll(' ', '-');

/** A factory.yml naming a factory, as a new one's first version holds. */
const ymlOf = (name: string, alias = aliasOf(name)) => ({
  path: 'factory.yml',
  content: `version: 2\nname: ${name}\nalias: ${alias}\n`,
});

/** What making `name` hands the store, its alias and first files made from its name. */
const making = (name: string, teamId: string, alias = aliasOf(name)) => ({
  name,
  alias,
  teamId,
  personId: 'person-dana',
  files: [ymlOf(name, alias)],
});

/** A factory the test made, or a failure that names why not. */
async function made(workspaceId: string, name: string, teamId: string): Promise<Factory> {
  const factory = await factories.create(workspaceId, making(name, teamId));
  if (typeof factory === 'string') throw new Error(`${name} was not made: ${factory}`);
  return factory;
}

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  factories = createFactoryStore(db);
  teams = createTeamStore(db);
});

afterEach(async () => {
  await close();
});

describe('the factory store', () => {
  it('makes a factory owned by its team, stored here, its first version holding the files it is made with', async () => {
    const general = await workspace('acme');
    const deploys = await made('acme', 'Deploys', general.id);
    expect(deploys).toEqual({
      id: expect.any(String),
      name: 'Deploys',
      alias: 'deploys',
      teamId: general.id,
      source: { kind: 'stored' },
      latestVersion: 1,
      updatedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    expect(await factories.get('acme', deploys.id)).toEqual(deploys);
    expect(await factories.version('acme', deploys.id, 1)).toEqual({
      factoryId: deploys.id,
      version: 1,
      savedAt: deploys.updatedAt,
      savedBy: 'person-dana',
      files: [ymlOf('Deploys')],
    });
  });

  it('says which workspace holds a factory, by its id alone, for the events Slack sends it', async () => {
    const acme = await made('acme', 'Deploys', (await workspace('acme')).id);
    const globex = await made('globex', 'Deploys', (await workspace('globex')).id);
    expect(await factories.workspaceOf(acme.id)).toBe('acme');
    expect(await factories.workspaceOf(globex.id)).toBe('globex');
    expect(await factories.workspaceOf('no-such-factory')).toBeNull();
  });

  it("lists a workspace's factories by name whatever its case, and no other workspace's", async () => {
    const general = await workspace('acme');
    const sprocket = await workspace('sprocket');
    await made('acme', 'reviews', general.id);
    await made('acme', 'Deploys', general.id);
    await made('sprocket', 'Billing', sprocket.id);
    expect((await factories.list('acme')).map((factory) => factory.name)).toEqual([
      'Deploys',
      'reviews',
    ]);
  });

  it('keeps names unique in a workspace whatever their case, and aliases too, and only there', async () => {
    const general = await workspace('acme');
    const sprocket = await workspace('sprocket');
    await made('acme', 'Deploys', general.id);
    expect(await factories.create('acme', making('DEPLOYS', general.id, 'other'))).toBe(
      'name-taken',
    );
    expect(await factories.create('acme', making('Ship it', general.id, 'deploys'))).toBe(
      'alias-taken',
    );
    expect((await factories.list('acme')).map((factory) => factory.name)).toEqual(['Deploys']);
    await made('sprocket', 'Deploys', sprocket.id);
  });

  it('makes a factory only for a team of its own workspace', async () => {
    await workspace('acme');
    const sprocket = await workspace('sprocket');
    for (const teamId of [sprocket.id, 'no-such-team']) {
      expect(await factories.create('acme', making('Deploys', teamId))).toBe('team-not-found');
    }
    expect(await factories.list('acme')).toEqual([]);
  });

  it('saves files as the next version, and keeps every earlier one readable', async () => {
    const general = await workspace('acme');
    const deploys = await made('acme', 'Deploys', general.id);

    const second = await factories.save('acme', deploys.id, {
      baseVersion: 1,
      personId: 'person-eli',
      files: [
        { path: 'factory.yml', content: 'version: 1\nautomations:\n' },
        { path: 'agents/b.md', content: 'B' },
        { path: 'agents/a.md', content: 'A' },
      ],
    });
    expect(second).toEqual({
      kind: 'saved',
      version: {
        factoryId: deploys.id,
        version: 2,
        savedAt: expect.any(String),
        savedBy: 'person-eli',
        files: [
          { path: 'agents/a.md', content: 'A' },
          { path: 'agents/b.md', content: 'B' },
          { path: 'factory.yml', content: 'version: 1\nautomations:\n' },
        ],
      },
    });
    const third = await factories.save('acme', deploys.id, {
      baseVersion: 2,
      personId: 'person-dana',
      files: [{ path: 'agents/a.md', content: 'A, again' }],
    });
    expect(third).toMatchObject({ kind: 'saved', version: { version: 3 } });

    expect(await factories.get('acme', deploys.id)).toMatchObject({ latestVersion: 3 });
    expect(await factories.version('acme', deploys.id, 3)).toEqual(
      third.kind === 'saved' ? third.version : null,
    );
    expect(await factories.version('acme', deploys.id, 2)).toEqual(
      second.kind === 'saved' ? second.version : null,
    );
    expect((await factories.version('acme', deploys.id, 1))?.files).toEqual([ymlOf('Deploys')]);
    expect(await factories.version('acme', deploys.id, 4)).toBeNull();
  });

  it('takes the name and alias a save gives with its version, in the same statement', async () => {
    const general = await workspace('acme');
    const deploys = await made('acme', 'Deploys', general.id);
    const files = [ymlOf('Ship it')];
    const saved = await factories.save('acme', deploys.id, {
      baseVersion: 1,
      personId: 'p',
      files,
      identity: { name: 'Ship it', alias: 'ship-it' },
    });
    expect(saved).toMatchObject({ kind: 'saved', version: { version: 2, files } });
    expect(await factories.get('acme', deploys.id)).toMatchObject({
      name: 'Ship it',
      alias: 'ship-it',
      latestVersion: 2,
      teamId: general.id,
    });
    // A save with no identity leaves the name and alias as they are.
    await factories.save('acme', deploys.id, { baseVersion: 2, personId: 'p', files });
    expect(await factories.get('acme', deploys.id)).toMatchObject({
      name: 'Ship it',
      alias: 'ship-it',
      latestVersion: 3,
    });
  });

  it('refuses a save whose name or alias another factory has, or whose team is gone, saving nothing', async () => {
    const general = await workspace('acme');
    const sprocket = await workspace('sprocket');
    const deploys = await made('acme', 'Deploys', general.id);
    await made('acme', 'Reviews', general.id);
    const save = (identity: { name: string; alias: string }, teamId?: string) => {
      const saving: Parameters<FactoryStore['save']>[2] = {
        baseVersion: 1,
        personId: 'p',
        files: [ymlOf(identity.name, identity.alias)],
        identity,
      };
      if (teamId !== undefined) saving.teamId = teamId;
      return factories.save('acme', deploys.id, saving);
    };

    expect(await save({ name: 'REVIEWS', alias: 'deploys' })).toEqual({ kind: 'name-taken' });
    expect(await save({ name: 'Deploys', alias: 'reviews' })).toEqual({ kind: 'alias-taken' });
    for (const teamId of [sprocket.id, 'no-such-team']) {
      expect(await save({ name: 'Ship it', alias: 'ship-it' }, teamId)).toEqual({
        kind: 'team-not-found',
      });
    }
    expect(await factories.get('acme', deploys.id)).toEqual(deploys);
    expect(await factories.version('acme', deploys.id, 2)).toBeNull();
    // A new case of its own name, and its own alias, are its own.
    expect(await save({ name: 'DEPLOYS', alias: 'deploys' })).toMatchObject({ kind: 'saved' });
  });

  it('moves a factory with a save, renaming it in the same statement', async () => {
    const general = await workspace('acme');
    const platform = await teams.create('acme', 'Platform');
    if (platform === 'name-taken') throw new Error('Platform was taken');
    const deploys = await made('acme', 'Deploys', general.id);
    expect(
      await factories.save('acme', deploys.id, {
        baseVersion: 1,
        personId: 'p',
        files: [ymlOf('Ship it')],
        identity: { name: 'Ship it', alias: 'ship-it' },
        teamId: platform.id,
      }),
    ).toMatchObject({ kind: 'saved' });
    expect(await factories.get('acme', deploys.id)).toMatchObject({
      name: 'Ship it',
      teamId: platform.id,
      latestVersion: 2,
    });
  });

  it('refuses a save from a version that is no longer the latest, changing nothing', async () => {
    const general = await workspace('acme');
    const deploys = await made('acme', 'Deploys', general.id);
    const files = [{ path: 'agents/a.md', content: 'A' }];
    await factories.save('acme', deploys.id, { baseVersion: 1, personId: 'p', files });

    for (const baseVersion of [1, 7]) {
      expect(
        await factories.save('acme', deploys.id, { baseVersion, personId: 'p', files }),
      ).toEqual({ kind: 'moved', latestVersion: 2 });
    }
    expect(await factories.get('acme', deploys.id)).toMatchObject({ latestVersion: 2 });
    expect(await factories.version('acme', deploys.id, 3)).toBeNull();
  });

  it("has none of another workspace's factories: not found, never saved", async () => {
    const general = await workspace('acme');
    await workspace('sprocket');
    const deploys = await made('acme', 'Deploys', general.id);
    expect(await factories.get('sprocket', deploys.id)).toBeNull();
    expect(await factories.version('sprocket', deploys.id, 1)).toBeNull();
    expect(
      await factories.save('sprocket', deploys.id, { baseVersion: 1, personId: 'p', files: [] }),
    ).toEqual({ kind: 'not-found' });
    expect(await factories.get('acme', deploys.id)).toMatchObject({ latestVersion: 1 });
  });

  it('moves a factory to another team, keeping its name, its alias and its versions', async () => {
    const general = await workspace('acme');
    const platform = await teams.create('acme', 'Platform');
    if (platform === 'name-taken') throw new Error('Platform was taken');
    const deploys = await made('acme', 'Deploys', general.id);
    const files = [{ path: 'agents/a.md', content: 'A' }];
    await factories.save('acme', deploys.id, { baseVersion: 1, personId: 'p', files });
    const saved = await factories.get('acme', deploys.id);

    expect(await factories.move('acme', deploys.id, platform.id)).toEqual({
      ...saved,
      teamId: platform.id,
    });
    expect(await factories.move('acme', deploys.id, general.id)).toEqual(saved);
    expect((await factories.version('acme', deploys.id, 2))?.files).toEqual(files);
  });

  it('moves a factory only to a team of its own workspace, changing nothing otherwise', async () => {
    const general = await workspace('acme');
    const sprocket = await workspace('sprocket');
    const deploys = await made('acme', 'Deploys', general.id);
    for (const teamId of [sprocket.id, 'no-such-team']) {
      expect(await factories.move('acme', deploys.id, teamId)).toBe('team-not-found');
    }
    expect(await factories.get('acme', deploys.id)).toEqual(deploys);
  });

  it("has none of another workspace's factories to move", async () => {
    const general = await workspace('acme');
    const sprocket = await workspace('sprocket');
    const deploys = await made('acme', 'Deploys', general.id);
    expect(await factories.move('sprocket', deploys.id, sprocket.id)).toBe('not-found');
    expect(await factories.get('acme', deploys.id)).toEqual(deploys);
  });

  it('moves the hold on deletion with the factory: its new team stays, its old one may go', async () => {
    const general = await workspace('acme');
    const platform = await teams.create('acme', 'Platform');
    const apps = await teams.create('acme', 'Apps');
    if (platform === 'name-taken' || apps === 'name-taken') throw new Error('a name was taken');
    const deploys = await made('acme', 'Deploys', platform.id);
    await factories.move('acme', deploys.id, apps.id);
    expect(await teams.remove('acme', apps.id)).toBe('owns-factories');
    expect(await teams.remove('acme', platform.id)).toBe('removed');
    // A team already gone is no team to move to.
    expect(await factories.move('acme', deploys.id, platform.id)).toBe('team-not-found');
    expect((await teams.list('acme')).map((team) => team.id)).toEqual([general.id, apps.id]);
  });

  it('never leaves a factory on a deleted team, when a move and the delete come at once', async () => {
    await workspace('acme');
    const platform = await teams.create('acme', 'Platform');
    const apps = await teams.create('acme', 'Apps');
    if (platform === 'name-taken' || apps === 'name-taken') throw new Error('a name was taken');
    const deploys = await made('acme', 'Deploys', platform.id);
    const [moved, removed] = await Promise.all([
      factories.move('acme', deploys.id, apps.id),
      teams.remove('acme', apps.id),
    ]);
    // One wins: the move, and the delete finds the team owns it; or the delete, and the move
    // finds no team. PGlite runs one transaction at a time, so this pins the answers; on
    // Postgres the foreign key's lock on the team's row is what orders the two.
    expect([
      [{ ...deploys, teamId: apps.id }, 'owns-factories'],
      ['team-not-found', 'removed'],
    ]).toContainEqual([moved, removed]);
    const now = await factories.get('acme', deploys.id);
    expect((await teams.list('acme')).map((team) => team.id)).toContain(now?.teamId);
  });

  it('keeps a team that owns a factory: the team is not deleted', async () => {
    const general = await workspace('acme');
    const platform = await teams.create('acme', 'Platform');
    if (platform === 'name-taken') throw new Error('Platform was taken');
    await made('acme', 'Deploys', platform.id);
    expect(await teams.remove('acme', platform.id)).toBe('owns-factories');
    expect((await teams.list('acme')).map((team) => team.id)).toEqual([general.id, platform.id]);
  });
});
