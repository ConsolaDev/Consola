import { newFactoryYmlText, suggestFactoryAlias } from '@consola/factory-spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Database } from '../adapters/persistence/database.js';
import { createDrizzleStores } from '../adapters/persistence/stores.js';
import {
  makeTestWorkspace,
  openTestDatabase,
} from '../adapters/persistence/database.test-helpers.js';
import type { Caller } from '../domain/caller.js';
import type { Factory, FactoryFile } from '../domain/factory.js';
import type { Team } from '../domain/team.js';
import {
  changeFactory,
  createFactory,
  listFactories,
  readFactory,
  readFactoryVersion,
  saveFactoryFiles,
} from './factories.js';
import type { FactoryStore, TeamStore } from './ports.js';
import { callerAs as caller, fakeMembership } from './membership.test-helpers.js';
import type { FakeMembership } from './membership.test-helpers.js';

let db: Database;
let close: () => Promise<void>;
let teams: TeamStore;
let factories: FactoryStore;
let membership: FakeMembership;

beforeEach(async () => {
  ({ db, close } = await openTestDatabase());
  ({ teams, factories } = createDrizzleStores(db));
  membership = fakeMembership();
});

afterEach(async () => {
  await close();
});

const dana = () => caller('person-dana', 'owner');
const eli = () => caller('person-eli', 'admin');
const fay = () => caller('person-fay', 'member');
const gus = () => caller('person-gus', 'member');

/**
 * Acme, made whole with Dana (owner), Eli (admin), Fay and Gus (members), and a Platform team only
 * Fay is in. Everyone is in the first team, General.
 */
async function acme(): Promise<{ general: Team; platform: Team }> {
  await makeTestWorkspace(db, membership, 'acme', [
    ['person-dana', 'owner'],
    ['person-eli', 'admin'],
    ['person-fay', 'member'],
    ['person-gus', 'member'],
  ]);
  const platform = await teams.create('acme', 'Platform');
  if (platform === 'name-taken') throw new Error('Platform was taken');
  const withFay = await teams.addMember('acme', platform.id, 'person-fay');
  if (typeof withFay === 'string') throw new Error(`Fay was not added: ${withFay}`);
  const [general] = await teams.list('acme');
  if (!general) throw new Error('Acme has no first team');
  return { general, platform: withFay };
}

async function made(
  who: Caller,
  name: string,
  teamId: string,
  alias = suggestFactoryAlias(name),
): Promise<Factory> {
  const answer = await createFactory(teams, factories, who, { name, alias, teamId });
  if (answer.kind !== 'created') throw new Error(`${name} was not made: ${answer.kind}`);
  return answer.factory;
}

/** A factory.yml naming a factory, with a comment and the repository it works in. */
const ymlOf = (name: string, alias = suggestFactoryAlias(name)) =>
  `# Deploys the catalog.\nversion: 2\nname: ${name} # as people see it\nalias: ${alias}\nrepos: [sprocket/catalog-portal]\n`;

const AGENT = '---\ndescription: Reviews pull requests.\n---\nYou review pull requests.\n';
const FILES: FactoryFile[] = [
  { path: 'factory.yml', content: ymlOf('Deploys') },
  { path: 'agents/reviewer/agent.md', content: AGENT },
];

/** The latest files of the factory, by path. */
async function latestFiles(factoryId: string): Promise<FactoryFile[]> {
  const factory = await factories.get('acme', factoryId);
  if (!factory) throw new Error(`no factory ${factoryId}`);
  return (await factories.version('acme', factoryId, factory.latestVersion))?.files ?? [];
}

describe('createFactory', () => {
  it('makes a factory that names its owning team, its first version a factory.yml naming it', async () => {
    const { platform } = await acme();
    const answer = await createFactory(teams, factories, dana(), {
      name: ' Deploys ',
      alias: ' deploys ',
      teamId: platform.id,
    });
    expect(answer).toEqual({
      kind: 'created',
      factory: {
        id: expect.any(String),
        name: 'Deploys',
        alias: 'deploys',
        teamId: platform.id,
        source: { kind: 'stored' },
        latestVersion: 1,
        updatedAt: expect.any(String),
      },
    });
    const id = answer.kind === 'created' ? answer.factory.id : '';
    expect(await readFactoryVersion(teams, factories, dana(), id, 1)).toMatchObject({
      kind: 'found',
      version: {
        version: 1,
        savedBy: 'person-dana',
        files: [
          {
            path: 'factory.yml',
            content: newFactoryYmlText({ name: 'Deploys', alias: 'deploys' }),
          },
        ],
      },
    });
  });

  it('lets a member make one for a team they are in, and no other', async () => {
    const { platform } = await acme();
    expect(
      await createFactory(teams, factories, fay(), {
        name: 'Deploys',
        alias: 'deploys',
        teamId: platform.id,
      }),
    ).toMatchObject({ kind: 'created' });
    expect(
      await createFactory(teams, factories, gus(), {
        name: 'Reviews',
        alias: 'reviews',
        teamId: platform.id,
      }),
    ).toEqual({ kind: 'team-not-found' });
  });

  it("refuses a team that is not the workspace's", async () => {
    await acme();
    expect(
      await createFactory(teams, factories, dana(), {
        name: 'Deploys',
        alias: 'deploys',
        teamId: 'no-such-team',
      }),
    ).toEqual({ kind: 'team-not-found' });
  });

  it('names every problem with a name and an alias at once, before anything is read', async () => {
    expect(
      await createFactory(teams, factories, dana(), { name: '  ', alias: 'Ops!', teamId: 'x' }),
    ).toEqual({ kind: 'invalid', problems: ['name_missing', 'alias_invalid'] });
    expect(
      await createFactory(teams, factories, dana(), { name: 'Ops', alias: '', teamId: 'x' }),
    ).toEqual({ kind: 'invalid', problems: ['alias_missing'] });
  });

  it('keeps names unique whatever their case, and aliases too', async () => {
    const { general } = await acme();
    await made(dana(), 'Deploys', general.id);
    expect(
      await createFactory(teams, factories, eli(), {
        name: 'deploys',
        alias: 'other',
        teamId: general.id,
      }),
    ).toEqual({ kind: 'name-taken' });
    expect(
      await createFactory(teams, factories, eli(), {
        name: 'Ship it',
        alias: 'deploys',
        teamId: general.id,
      }),
    ).toEqual({ kind: 'alias-taken' });
    expect((await factories.list('acme')).map((factory) => factory.name)).toEqual(['Deploys']);
  });
});

describe('changeFactory', () => {
  it('renames a factory, trimmed, by saving its latest files as the next version with factory.yml renamed', async () => {
    const { platform } = await acme();
    const deploys = await made(fay(), 'Deploys', platform.id);
    await saveFactoryFiles(teams, factories, fay(), deploys.id, { baseVersion: 1, files: FILES });

    const answer = await changeFactory(teams, factories, gus(), deploys.id, {
      name: ' Ship it ',
    });
    expect(answer).toEqual({ kind: 'not-found' });
    const renamed = await changeFactory(teams, factories, eli(), deploys.id, {
      name: ' Ship it ',
    });
    expect(renamed).toEqual({
      kind: 'changed',
      factory: {
        ...deploys,
        name: 'Ship it',
        latestVersion: 3,
        updatedAt: expect.any(String),
      },
    });
    const version = await factories.version('acme', deploys.id, 3);
    // Saved by whoever renamed it, every other file and line as it was.
    expect(version?.savedBy).toBe('person-eli');
    expect(version?.files).toEqual([
      FILES[1],
      { path: 'factory.yml', content: ymlOf('Deploys').replace('name: Deploys', 'name: Ship it') },
    ]);
    expect(await factories.get('acme', deploys.id)).toMatchObject({
      name: 'Ship it',
      alias: 'deploys',
      teamId: platform.id,
    });
  });

  it('gives a factory another alias, or both at once, the same way', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    expect(
      await changeFactory(teams, factories, fay(), deploys.id, { alias: ' ship ' }),
    ).toMatchObject({
      kind: 'changed',
      factory: { name: 'Deploys', alias: 'ship', latestVersion: 2 },
    });
    expect(
      await changeFactory(teams, factories, fay(), deploys.id, {
        name: 'Ship it',
        alias: 'ship-it',
      }),
    ).toMatchObject({
      kind: 'changed',
      factory: { name: 'Ship it', alias: 'ship-it', latestVersion: 3 },
    });
    // Born with a factory.yml, renamed twice, each a version, comments and all kept.
    expect(await latestFiles(deploys.id)).toEqual([
      {
        path: 'factory.yml',
        content: newFactoryYmlText({ name: 'Ship it', alias: 'ship-it' }),
      },
    ]);
  });

  it('writes nothing for the name and alias the factory has already', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    expect(
      await changeFactory(teams, factories, dana(), deploys.id, {
        name: ' Deploys ',
        alias: 'deploys',
      }),
    ).toEqual({ kind: 'changed', factory: deploys });
    expect(await factories.version('acme', deploys.id, 2)).toBeNull();
  });

  it('takes a new case of its own name, and refuses another factory’s name or alias, saving nothing', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    await made(dana(), 'Reviews', general.id);
    expect(
      await changeFactory(teams, factories, dana(), deploys.id, { name: 'DEPLOYS' }),
    ).toMatchObject({ kind: 'changed', factory: { name: 'DEPLOYS', latestVersion: 2 } });
    expect(await changeFactory(teams, factories, dana(), deploys.id, { name: 'reviews' })).toEqual({
      kind: 'name-taken',
    });
    expect(await changeFactory(teams, factories, dana(), deploys.id, { alias: 'reviews' })).toEqual(
      { kind: 'alias-taken' },
    );
    expect(await factories.get('acme', deploys.id)).toMatchObject({
      name: 'DEPLOYS',
      alias: 'deploys',
      latestVersion: 2,
    });
  });

  it('refuses to rename a factory whose latest files cannot be saved, as a save would, changing nothing', async () => {
    const { general, platform } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    // A version saved before every factory.yml named its factory: none, then version 1.
    for (const files of [
      [{ path: 'agents/reviewer/agent.md', content: AGENT }],
      [
        { path: 'factory.yml', content: 'version: 1\nrepos: [sprocket/catalog-portal]\n' },
        { path: 'agents/reviewer/agent.md', content: AGENT },
      ],
    ]) {
      const before = await factories.get('acme', deploys.id);
      if (!before) throw new Error('Deploys is gone');
      await factories.save('acme', deploys.id, {
        baseVersion: before.latestVersion,
        personId: 'person-dana',
        files,
      });
      const latest = await factories.get('acme', deploys.id);
      for (const change of [
        { name: 'Ship it' },
        { alias: 'ship' },
        { name: 'Ship', teamId: platform.id },
      ]) {
        const answer = await changeFactory(teams, factories, dana(), deploys.id, change);
        expect(answer).toEqual({
          kind: 'invalid-files',
          issues: [expect.objectContaining({ file: 'factory.yml' })],
        });
      }
      expect(await factories.get('acme', deploys.id)).toEqual(latest);
    }
    // A move alone is no rename: it changes no file.
    expect(
      await changeFactory(teams, factories, dana(), deploys.id, { teamId: platform.id }),
    ).toMatchObject({
      kind: 'changed',
      factory: { name: 'Deploys', teamId: platform.id, latestVersion: 3 },
    });
  });

  it('renames on top of a save that landed first, and gives up only after it keeps losing', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    let saves = 0;
    // Someone saves the factory each time the rename reads it, the first `losses` times.
    const racing = (losses: number): typeof factories => ({
      ...factories,
      async version(workspaceId, factoryId, version) {
        const read = await factories.version(workspaceId, factoryId, version);
        if (saves < losses) {
          saves += 1;
          await factories.save(workspaceId, factoryId, {
            baseVersion: version,
            personId: 'person-eli',
            files: [{ path: 'factory.yml', content: ymlOf('Deploys') }],
          });
        }
        return read;
      },
    });

    expect(
      await changeFactory(teams, racing(2), dana(), deploys.id, { name: 'Ship it' }),
    ).toMatchObject({ kind: 'changed', factory: { name: 'Ship it', latestVersion: 4 } });
    // Renamed on top of what the other saved: its repository is there.
    expect(await latestFiles(deploys.id)).toEqual([
      { path: 'factory.yml', content: ymlOf('Deploys').replace('name: Deploys', 'name: Ship it') },
    ]);

    saves = 0;
    expect(await changeFactory(teams, racing(3), dana(), deploys.id, { name: 'Shipped' })).toEqual({
      kind: 'moved',
      latestVersion: 7,
    });
    expect(await factories.get('acme', deploys.id)).toMatchObject({ name: 'Ship it' });
  });

  it('writes nothing more when the save that landed first made the same rename', async () => {
    const { general, platform } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    // Eli renames it to Ship it from another tab just as Dana's rename to the same reads it.
    let raced = false;
    const racing: typeof factories = {
      ...factories,
      async version(workspaceId, factoryId, version) {
        const read = await factories.version(workspaceId, factoryId, version);
        if (!raced) {
          raced = true;
          await factories.save(workspaceId, factoryId, {
            baseVersion: version,
            personId: 'person-eli',
            files: [{ path: 'factory.yml', content: ymlOf('Ship it', 'deploys') }],
            identity: { name: 'Ship it', alias: 'deploys' },
          });
        }
        return read;
      },
    };

    expect(
      await changeFactory(teams, racing, dana(), deploys.id, { name: 'Ship it' }),
    ).toMatchObject({ kind: 'changed', factory: { name: 'Ship it', latestVersion: 2 } });
    expect(await factories.version('acme', deploys.id, 3)).toBeNull();

    // A move asked with it still moves, and writes no file.
    raced = false;
    const other = await made(dana(), 'Reviews', general.id);
    const racingOther: typeof factories = {
      ...racing,
      async version(workspaceId, factoryId, version) {
        const read = await factories.version(workspaceId, factoryId, version);
        if (!raced) {
          raced = true;
          await factories.save(workspaceId, factoryId, {
            baseVersion: version,
            personId: 'person-eli',
            files: [{ path: 'factory.yml', content: ymlOf('Triage', 'reviews') }],
            identity: { name: 'Triage', alias: 'reviews' },
          });
        }
        return read;
      },
    };
    expect(
      await changeFactory(teams, racingOther, dana(), other.id, {
        name: 'Triage',
        teamId: platform.id,
      }),
    ).toMatchObject({
      kind: 'changed',
      factory: { name: 'Triage', teamId: platform.id, latestVersion: 2 },
    });
    expect(await factories.version('acme', other.id, 3)).toBeNull();
  });

  it('names every problem with a name and an alias before anything is read', async () => {
    expect(await changeFactory(teams, factories, dana(), 'x', { name: '\t' })).toEqual({
      kind: 'invalid',
      problems: ['name_missing'],
    });
    expect(
      await changeFactory(teams, factories, dana(), 'x', {
        name: `${'a'.repeat(65)}\u0007`,
        alias: 'A b',
      }),
    ).toEqual({ kind: 'invalid', problems: ['name_too_long', 'name_invalid', 'alias_invalid'] });
  });

  it('moves a factory to another team, renaming it in the same change when asked', async () => {
    const { general, platform } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    expect(
      await changeFactory(teams, factories, eli(), deploys.id, { teamId: platform.id }),
    ).toEqual({ kind: 'changed', factory: { ...deploys, teamId: platform.id } });
    expect(
      await changeFactory(teams, factories, eli(), deploys.id, {
        name: 'Platform deploys',
        teamId: general.id,
      }),
    ).toEqual({
      kind: 'changed',
      factory: {
        ...deploys,
        name: 'Platform deploys',
        teamId: general.id,
        latestVersion: 2,
        updatedAt: expect.any(String),
      },
    });
    await changeFactory(teams, factories, eli(), deploys.id, { teamId: platform.id });
    // Gus is not in Platform, so the factory is gone from his sight.
    expect(await readFactory(teams, factories, gus(), deploys.id)).toEqual({ kind: 'not-found' });
  });

  it('lets a member move a factory of their team only to a team they are in', async () => {
    const { general, platform } = await acme();
    const design = await teams.create('acme', 'Design');
    if (design === 'name-taken') throw new Error('Design was taken');
    const deploys = await made(fay(), 'Deploys', platform.id);

    // Fay is in General and Platform, not Design.
    expect(await changeFactory(teams, factories, fay(), deploys.id, { teamId: design.id })).toEqual(
      { kind: 'team-not-found' },
    );
    expect(
      await changeFactory(teams, factories, fay(), deploys.id, {
        name: 'Elsewhere',
        teamId: design.id,
      }),
    ).toEqual({ kind: 'team-not-found' });
    expect(await factories.get('acme', deploys.id)).toEqual(deploys);
    expect(
      await changeFactory(teams, factories, fay(), deploys.id, { teamId: general.id }),
    ).toMatchObject({ kind: 'changed', factory: { teamId: general.id } });
  });

  it('keeps a factory from a member outside its team: not found, renamed or moved', async () => {
    const { general, platform } = await acme();
    const deploys = await made(fay(), 'Deploys', platform.id);
    // Gus is in General alone.
    for (const change of [{ name: 'Mine' }, { teamId: general.id }]) {
      expect(await changeFactory(teams, factories, gus(), deploys.id, change)).toEqual({
        kind: 'not-found',
      });
    }
    expect(await factories.get('acme', deploys.id)).toEqual(deploys);
  });

  it('lets an admin in no team but General move any factory to any team', async () => {
    const { general, platform } = await acme();
    const deploys = await made(fay(), 'Deploys', platform.id);
    const design = await teams.create('acme', 'Design');
    if (design === 'name-taken') throw new Error('Design was taken');
    expect(
      await changeFactory(teams, factories, eli(), deploys.id, { teamId: design.id }),
    ).toMatchObject({ kind: 'changed', factory: { teamId: design.id } });
    expect(
      await changeFactory(teams, factories, eli(), deploys.id, { teamId: general.id }),
    ).toMatchObject({ kind: 'changed', factory: { teamId: general.id } });
  });

  it('moves as a member once an admin is demoted: the role is the one read for the request', async () => {
    const { general, platform } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    membership.put('acme', 'person-eli', 'member');
    const demoted = caller('person-eli', 'member');
    // Eli is in General alone.
    expect(
      await changeFactory(teams, factories, demoted, deploys.id, { teamId: platform.id }),
    ).toEqual({ kind: 'team-not-found' });
    expect(
      await changeFactory(teams, factories, demoted, deploys.id, { name: 'Still mine' }),
    ).toMatchObject({ kind: 'changed', factory: { name: 'Still mine' } });
  });

  it('finds no team that is gone, or another workspace’s, to move to', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    const gone = await teams.create('acme', 'Gone');
    if (gone === 'name-taken') throw new Error('Gone was taken');
    expect(await teams.remove('acme', gone.id)).toBe('removed');
    expect(await changeFactory(teams, factories, dana(), deploys.id, { teamId: gone.id })).toEqual({
      kind: 'team-not-found',
    });
    expect(
      await changeFactory(teams, factories, dana(), deploys.id, { teamId: 'no-such-team' }),
    ).toEqual({ kind: 'team-not-found' });
  });

  it('changes nothing for a change that names neither, answering the factory', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    expect(await changeFactory(teams, factories, gus(), deploys.id, {})).toEqual({
      kind: 'changed',
      factory: deploys,
    });
  });

  it('changes nothing of another workspace, whoever asks', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    await makeTestWorkspace(db, membership, 'sprocket', [['person-dana', 'owner']]);
    const sprocketOwner = caller('person-dana', 'owner', 'sprocket');
    expect(
      await changeFactory(teams, factories, sprocketOwner, deploys.id, { name: 'Mine' }),
    ).toEqual({ kind: 'not-found' });
    expect(await factories.get('acme', deploys.id)).toEqual(deploys);
  });
});

describe('saving and reading files', () => {
  it('saves files as a new version, and reading returns the latest version', async () => {
    const { platform } = await acme();
    const deploys = await made(fay(), 'Deploys', platform.id);

    const saved = await saveFactoryFiles(teams, factories, fay(), deploys.id, {
      baseVersion: 1,
      files: FILES,
    });
    expect(saved).toEqual({
      kind: 'saved',
      version: {
        factoryId: deploys.id,
        version: 2,
        savedAt: expect.any(String),
        savedBy: 'person-fay',
        files: [FILES[1], FILES[0]],
      },
    });

    const read = await readFactory(teams, factories, fay(), deploys.id);
    expect(read).toEqual({
      kind: 'found',
      factory: { ...deploys, latestVersion: 2, updatedAt: expect.any(String) },
      version: saved.kind === 'saved' ? saved.version : null,
    });
  });

  it('keeps every earlier version readable', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    await saveFactoryFiles(teams, factories, dana(), deploys.id, { baseVersion: 1, files: FILES });
    await saveFactoryFiles(teams, factories, eli(), deploys.id, {
      baseVersion: 2,
      files: [FILES[0]],
    });

    const first = await readFactoryVersion(teams, factories, gus(), deploys.id, 1);
    expect(first).toMatchObject({
      kind: 'found',
      version: { version: 1, files: [{ path: 'factory.yml' }] },
    });
    const second = await readFactoryVersion(teams, factories, gus(), deploys.id, 2);
    expect(second).toMatchObject({
      kind: 'found',
      version: { version: 2, savedBy: 'person-dana' },
    });
    expect(second.kind === 'found' && second.version.files.map((f) => f.path)).toEqual([
      'agents/reviewer/agent.md',
      'factory.yml',
    ]);
    expect(await readFactoryVersion(teams, factories, gus(), deploys.id, 4)).toEqual({
      kind: 'version-not-found',
    });
  });

  it('refuses files an agent team does not hold, with the errors, and saves nothing', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    const answer = await saveFactoryFiles(teams, factories, dana(), deploys.id, {
      baseVersion: 1,
      files: [
        FILES[0],
        { path: 'agents/reviewer/agent.md', content: '---\ncolour: blue\n---\nYou review.\n' },
        { path: 'agents/checker.md', content: AGENT },
      ],
    });
    expect(answer).toEqual({
      kind: 'invalid',
      issues: [
        expect.objectContaining({
          file: 'agents/checker.md',
          message:
            '`agents/checker.md` is in the old steps format, which factories no longer run. An agent is a folder now: `agents/checker/agent.md`.',
        }),
        expect.objectContaining({
          file: 'agents/reviewer/agent.md',
          message: expect.stringContaining('Unknown key `colour`'),
        }),
      ],
    });
    expect(await readFactory(teams, factories, dana(), deploys.id)).toMatchObject({
      factory: { latestVersion: 1 },
    });
  });

  it('refuses a save from a version that is no longer the latest, naming the latest', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    await saveFactoryFiles(teams, factories, dana(), deploys.id, { baseVersion: 1, files: FILES });
    expect(
      await saveFactoryFiles(teams, factories, eli(), deploys.id, { baseVersion: 1, files: FILES }),
    ).toEqual({ kind: 'moved', latestVersion: 2 });
  });

  it('saves a factory with no team yet', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    const answer = await saveFactoryFiles(teams, factories, dana(), deploys.id, {
      baseVersion: 1,
      files: [FILES[0]],
    });
    expect(answer).toEqual({ kind: 'saved', version: expect.objectContaining({ version: 2 }) });
  });

  it('refuses files with no factory.yml, or one that does not name the factory, saving nothing', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    for (const files of [
      [],
      [FILES[1]],
      [
        { path: 'factory.yml', content: 'version: 1\nrepos: [sprocket/catalog-portal]\n' },
        FILES[1],
      ],
      [{ path: 'factory.yml', content: 'version: 2\nname: Deploys\n' }, FILES[1]],
    ]) {
      expect(
        await saveFactoryFiles(teams, factories, dana(), deploys.id, { baseVersion: 1, files }),
      ).toMatchObject({
        kind: 'invalid',
        issues: [expect.objectContaining({ file: 'factory.yml' })],
      });
    }
    expect(await factories.get('acme', deploys.id)).toEqual(deploys);
  });

  it('renames the factory as its factory.yml says, with the version', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    const renamed = [{ path: 'factory.yml', content: ymlOf('Ship it', 'ship') }, FILES[1]];
    expect(
      await saveFactoryFiles(teams, factories, fay(), deploys.id, {
        baseVersion: 1,
        files: renamed,
      }),
    ).toMatchObject({ kind: 'saved', version: { version: 2 } });
    expect(await readFactory(teams, factories, fay(), deploys.id)).toMatchObject({
      factory: { name: 'Ship it', alias: 'ship', latestVersion: 2 },
    });
  });

  it('refuses files whose factory.yml names the factory as another is named, saving nothing', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    await made(dana(), 'Reviews', general.id);
    const naming = (name: string, alias: string) => ({
      baseVersion: 1,
      files: [{ path: 'factory.yml', content: ymlOf(name, alias) }, FILES[1]],
    });
    expect(
      await saveFactoryFiles(teams, factories, dana(), deploys.id, naming('REVIEWS', 'deploys')),
    ).toEqual({ kind: 'name-taken' });
    expect(
      await saveFactoryFiles(teams, factories, dana(), deploys.id, naming('Deploys', 'reviews')),
    ).toEqual({ kind: 'alias-taken' });
    expect(await factories.get('acme', deploys.id)).toEqual(deploys);
    expect(await factories.version('acme', deploys.id, 2)).toBeNull();
  });
});

describe('who sees a factory', () => {
  it('shows owners and admins every factory, and a member their teams’ alone', async () => {
    const { general, platform } = await acme();
    await made(dana(), 'Deploys', platform.id);
    await made(dana(), 'Reviews', general.id);
    const names = async (who: Caller) => {
      const answer = await listFactories(teams, factories, who);
      return answer.kind === 'listed' ? answer.factories.map((factory) => factory.name) : answer;
    };
    expect(await names(dana())).toEqual(['Deploys', 'Reviews']);
    expect(await names(eli())).toEqual(['Deploys', 'Reviews']);
    expect(await names(fay())).toEqual(['Deploys', 'Reviews']);
    expect(await names(gus())).toEqual(['Reviews']);
  });

  it('keeps a factory from a member outside its team: not found, never read or saved', async () => {
    const { platform } = await acme();
    const deploys = await made(fay(), 'Deploys', platform.id);
    expect(await readFactory(teams, factories, gus(), deploys.id)).toEqual({ kind: 'not-found' });
    expect(await readFactoryVersion(teams, factories, gus(), deploys.id, 1)).toEqual({
      kind: 'not-found',
    });
    expect(
      await saveFactoryFiles(teams, factories, gus(), deploys.id, { baseVersion: 1, files: FILES }),
    ).toEqual({ kind: 'not-found' });
    // An admin, in no team but General, sees it and may save it.
    expect(await readFactory(teams, factories, eli(), deploys.id)).toMatchObject({
      kind: 'found',
    });
    expect(
      await saveFactoryFiles(teams, factories, eli(), deploys.id, { baseVersion: 1, files: FILES }),
    ).toMatchObject({ kind: 'saved' });
  });

  it('sees as a member once an admin is demoted: the role is the one read for the request', async () => {
    const { platform } = await acme();
    const deploys = await made(fay(), 'Deploys', platform.id);
    membership.put('acme', 'person-eli', 'member');
    const demoted = caller('person-eli', 'member');
    expect(await readFactory(teams, factories, demoted, deploys.id)).toEqual({
      kind: 'not-found',
    });
    const listed = await listFactories(teams, factories, demoted);
    expect(listed).toEqual({ kind: 'listed', factories: [] });
  });

  it('finds no factory of another workspace, whoever asks', async () => {
    const { general } = await acme();
    const deploys = await made(dana(), 'Deploys', general.id);
    // Sprocket, where Dana is an owner too.
    await makeTestWorkspace(db, membership, 'sprocket', [['person-dana', 'owner']]);
    const sprocketOwner = caller('person-dana', 'owner', 'sprocket');
    expect(await listFactories(teams, factories, sprocketOwner)).toEqual({
      kind: 'listed',
      factories: [],
    });
    expect(await readFactory(teams, factories, sprocketOwner, deploys.id)).toEqual({
      kind: 'not-found',
    });
    expect(
      await saveFactoryFiles(teams, factories, sprocketOwner, deploys.id, {
        baseVersion: 1,
        files: FILES,
      }),
    ).toEqual({ kind: 'not-found' });
    expect(
      await createFactory(teams, factories, sprocketOwner, {
        name: 'Mine',
        alias: 'mine',
        teamId: general.id,
      }),
    ).toEqual({ kind: 'team-not-found' });
  });
});
