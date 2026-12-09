import { readdirSync, readFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FACTORY_ALIAS_PATTERN, suggestFactoryAlias } from '@consola/factory-spec';
import { memoryLog } from '@consola/logging/testing';
import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { getTableName, is, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';
import { migrateDatabase, openDatabase, SCHEMA } from './database.js';
import type { OpenDatabase } from './database.js';

/** Where a lost connection would be logged: no test here opens Postgres. */
const { log } = memoryLog();

async function rowsOf<Row>(database: OpenDatabase, query: SQL): Promise<Row[]> {
  // oxlint-disable-next-line typescript/no-unnecessary-type-assertion -- the Database type's raw results are `unknown`; a type argument cannot name the rows
  return ((await database.accounts.execute(query)) as unknown as { rows: Row[] }).rows;
}

const publicTables = (database: OpenDatabase) =>
  rowsOf<{ table_name: string }>(
    database,
    sql`select table_name from information_schema.tables where table_schema = 'public'`,
  ).then((rows) => rows.map((row) => row.table_name).sort());

/** What the one schema holds: its tables, and Better Auth's relations between them. */
const declared: unknown[] = Object.values(SCHEMA);

/** Every table the one schema declares, by its name in the database. */
const declaredTables = declared
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => getTableName(table))
  .sort();

/**
 * The indexes the chain makes that the one schema cannot declare, by name, each with why. The
 * chain's catalog is compared with the schema's without them, and each is checked to be in the
 * chain (below), so one is never dropped by a migration unnoticed.
 */
const ONLY_IN_THE_CHAIN: Record<string, string> = {
  member_organization_user_unique:
    "Better Auth's generator cannot write a composite index, and auth-schema.ts is never edited by hand",
  invitation_pending_email_unique: "a partial index Better Auth's generator cannot write",
};

/** The app's one migration chain, `drizzle/`. */
const MIGRATIONS_FOLDER = fileURLToPath(new URL('../../drizzle/', import.meta.url));

/** A schema as drizzle-kit reads and writes it: a snapshot in `drizzle/meta`. */
type Snapshot = Parameters<typeof generateMigration>[0];

/** The snapshot `db:generate` wrote with the chain's latest migration: the schema it last saw. */
function latestSnapshot(): Snapshot {
  const folder = new URL('../../drizzle/meta/', import.meta.url);
  const snapshots = readdirSync(folder).filter((name) => /^\d+_snapshot\.json$/.test(name));
  const latest = snapshots.sort().at(-1);
  if (!latest) throw new Error('drizzle/meta holds no snapshot.');
  return JSON.parse(readFileSync(new URL(latest, folder), 'utf8')) as Snapshot;
}

/**
 * A copy of the one schema, as drizzle-kit reads it, with a column `team` does not have: a change
 * to the schema that nobody generated a migration for.
 */
function schemaWithAColumnMore(): Snapshot {
  const changed = structuredClone(generateDrizzleJson(SCHEMA));
  const team = changed.tables['public.team'];
  if (!team) throw new Error('The schema has no team table.');
  team.columns.extra = { name: 'extra', type: 'text', primaryKey: false, notNull: false };
  return changed;
}

/**
 * What a database holds in `public`, as Postgres itself describes it: every column (its type,
 * whether it may be null, its default), every constraint with its definition (keys, foreign keys,
 * checks, uniques), every index with its definition, and every enum's values.
 */
async function catalogOf(query: (text: string) => Promise<unknown[]>) {
  return {
    columns: await query(
      `select table_name, column_name, data_type, udt_name, is_nullable, column_default,
         character_maximum_length, numeric_precision, is_identity, identity_generation,
         is_generated, generation_expression
       from information_schema.columns where table_schema = 'public'
       order by table_name, column_name`,
    ),
    constraints: await query(
      `select conrelid::regclass::text as table_name, conname, contype,
         pg_get_constraintdef(oid) as definition
       from pg_constraint where connamespace = 'public'::regnamespace
       order by 1, 2`,
    ),
    indexes: await query(
      `select tablename, indexname, indexdef from pg_indexes where schemaname = 'public'
       order by 1, 2`,
    ),
    enums: await query(
      `select t.typname, e.enumlabel from pg_type t join pg_enum e on e.enumtypid = t.oid
       where t.typnamespace = 'public'::regnamespace
       order by 1, e.enumsortorder`,
    ),
  };
}

/**
 * The catalog of a fresh database migrated by the app's one chain, as the service's is, every
 * index included.
 */
async function wholeCatalogOfTheChain(thenRun?: string) {
  const database = openDatabase('pglite:memory', log);
  try {
    await migrateDatabase(database);
    if (thenRun) await database.accounts.execute(sql.raw(thenRun));
    return await catalogOf((text) => rowsOf(database, sql.raw(text)));
  } finally {
    await database.close();
  }
}

/** An index as `catalogOf` reads it. */
type IndexRow = { tablename: string; indexname: string; indexdef: string };

/**
 * The catalog of a fresh database migrated by the chain, as the schema could make it: without
 * the indexes only the chain makes (`ONLY_IN_THE_CHAIN`).
 */
async function catalogOfTheChain(thenRun?: string) {
  const catalog = await wholeCatalogOfTheChain(thenRun);
  return {
    ...catalog,
    indexes: (catalog.indexes as IndexRow[]).filter(
      (index) => !Object.hasOwn(ONLY_IN_THE_CHAIN, index.indexname),
    ),
  };
}

/**
 * A fresh database migrated by the chain only as far as `lastTag`, as one an older build ran
 * holds it, so a migration after it can be run on rows the older build wrote.
 */
async function migratedAsFarAs(lastTag: string) {
  const folder = await mkdtemp(join(tmpdir(), 'cloud-api-chain-'));
  await cp(MIGRATIONS_FOLDER, folder, { recursive: true });
  const journalPath = join(folder, 'meta', '_journal.json');
  const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
    entries: Array<{ tag: string }>;
  };
  const last = journal.entries.findIndex((entry) => entry.tag === lastTag);
  if (last < 0) throw new Error(`The chain has no migration ${lastTag}.`);
  journal.entries = journal.entries.slice(0, last + 1);
  await writeFile(journalPath, JSON.stringify(journal));

  const client = new PGlite();
  await migrate(drizzle(client), { migrationsFolder: folder });
  await rm(folder, { recursive: true, force: true });
  return {
    client,
    /** Runs the rest of the chain, as the newer build does when it starts. */
    migrateTheRest: () => migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER }),
  };
}

/**
 * The catalog of a fresh database whose tables are made straight from `snapshot`, as the parts'
 * store tests make theirs (`database.test-helpers.ts`): drizzle-kit's migration from nothing.
 */
async function catalogBuiltFrom(snapshot: Snapshot) {
  const client = new PGlite();
  try {
    const statements = await generateMigration(generateDrizzleJson({}), snapshot);
    for (const statement of statements) await client.exec(statement);
    return await catalogOf(async (text) => (await client.query(text)).rows);
  } finally {
    await client.close();
  }
}

describe('the one database', () => {
  it("declares both parts' tables in its one schema", () => {
    expect(declaredTables).toEqual(
      expect.arrayContaining(['user', 'organization', 'member', 'team', 'run', 'github_event']),
    );
  });

  it('migrates a fresh database to every table the schema declares, and no other', async () => {
    const database = openDatabase('pglite:memory', log);
    try {
      await migrateDatabase(database);
      expect(await publicTables(database)).toEqual(declaredTables);
    } finally {
      await database.close();
    }
  });

  it('applies every migration in the journal from empty, the latest included', async () => {
    const journal = JSON.parse(
      readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
    ) as { entries: Array<{ tag: string }> };
    const database = openDatabase('pglite:memory', log);
    try {
      await migrateDatabase(database);
      const [applied] = await rowsOf<{ count: number }>(
        database,
        sql`select count(*)::int as count from drizzle.__drizzle_migrations`,
      );
      expect(applied?.count).toBe(journal.entries.length);
    } finally {
      await database.close();
    }
  });

  it('migrating twice changes nothing', async () => {
    const database = openDatabase('pglite:memory', log);
    try {
      await migrateDatabase(database);
      await expect(migrateDatabase(database)).resolves.toBeUndefined();
      expect(await publicTables(database)).toEqual(declaredTables);
    } finally {
      await database.close();
    }
  });

  it('gives both parts the one client: what one writes, the other reads', async () => {
    const database = openDatabase('pglite:memory', log);
    try {
      await migrateDatabase(database);
      await database.accounts.execute(
        sql`insert into "organization" (id, name, slug, region, created_at) values ('ws-1', 'Sprocket', 'sprocket', 'eu', now())`,
      );
      await database.company.execute(
        sql`insert into team (workspace_id, team_id, name, is_first) values ('ws-1', 't-1', 'General', true)`,
      );
      const [row] = await rowsOf<{ name: string }>(
        database,
        sql`select team.name from team join organization on organization.id = team.workspace_id`,
      );
      expect(row?.name).toBe('General');
    } finally {
      await database.close();
    }
  });

  it('keeps data in a pglite folder across reopen', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'cloud-api-db-'));
    const url = `pglite:${join(folder, 'db')}`;
    try {
      const first = openDatabase(url, log);
      await migrateDatabase(first);
      await first.accounts.execute(
        sql`insert into "organization" (id, name, slug, region, created_at) values ('ws-1', 'Acme', 'acme', 'eu', now())`,
      );
      await first.close();

      const second = openDatabase(url, log);
      await migrateDatabase(second);
      const rows = await rowsOf<{ slug: string }>(second, sql`select slug from organization`);
      expect(rows.map((row) => row.slug)).toEqual(['acme']);
      await second.close();
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it('refuses an unknown scheme', () => {
    expect(() => openDatabase('mysql://x', log)).toThrow(/mysql/);
  });

  it('refuses a pglite address with no location', () => {
    expect(() => openDatabase('pglite:', log)).toThrow(/memory/);
  });

  it('refuses to migrate a database it did not open', async () => {
    const opened = openDatabase('pglite:memory', log);
    try {
      await expect(migrateDatabase({ ...opened })).rejects.toThrow(/openDatabase/);
    } finally {
      await opened.close();
    }
  });
});

// The parts' store tests make their tables straight from the schema, and the service migrates
// the chain, so these keep the two the same: a schema change without `db:generate`, or a
// migration edited into another shape, fails here rather than passing every store test.
describe('the migration chain and the schema', () => {
  it('leaves db:generate nothing to write: the latest snapshot is the schema', async () => {
    expect(await generateMigration(latestSnapshot(), generateDrizzleJson(SCHEMA))).toEqual([]);
  });

  it('migrates a fresh database to exactly what the schema makes: columns, keys and indexes', async () => {
    const [chain, built] = await Promise.all([
      catalogOfTheChain(),
      catalogBuiltFrom(generateDrizzleJson(SCHEMA)),
    ]);
    expect(chain.columns.length).toBeGreaterThan(50);
    expect(chain.constraints.length).toBeGreaterThan(20);
    expect(chain.indexes.length).toBeGreaterThan(10);
    expect(chain).toEqual(built);
  });

  it('fails on a schema change that no migration was generated for', async () => {
    const changed = schemaWithAColumnMore();
    expect(await generateMigration(latestSnapshot(), changed)).toEqual([
      'ALTER TABLE "team" ADD COLUMN "extra" text;',
    ]);
    const [chain, built] = await Promise.all([catalogOfTheChain(), catalogBuiltFrom(changed)]);
    const extra = expect.objectContaining({ table_name: 'team', column_name: 'extra' });
    expect(built.columns).toContainEqual(extra);
    expect(chain.columns).not.toContainEqual(extra);
    expect(chain).not.toEqual(built);
  });

  it('holds each index only the chain makes, which the schema does not declare', async () => {
    const [chain, built] = await Promise.all([
      wholeCatalogOfTheChain(),
      catalogBuiltFrom(generateDrizzleJson(SCHEMA)),
    ]);
    const names = (catalog: { indexes: unknown[] }) =>
      (catalog.indexes as IndexRow[]).map((index) => index.indexname);
    for (const name of Object.keys(ONLY_IN_THE_CHAIN)) {
      expect(names(chain), `${name} is in the chain`).toContain(name);
      // One the schema declares belongs in the comparison, not in this list.
      expect(names(built), `${name} is not in the schema`).not.toContain(name);
    }
  });

  it('fails on a migration edited into another shape: an index more, a key less', async () => {
    const [built, indexed, unkeyed] = await Promise.all([
      catalogBuiltFrom(generateDrizzleJson(SCHEMA)),
      catalogOfTheChain('create index "team_extra_idx" on "team" ("name")'),
      catalogOfTheChain('alter table "team_member" drop constraint "team_member_team_fk"'),
    ]);
    expect(indexed.indexes).not.toEqual(built.indexes);
    expect(indexed.constraints).toEqual(built.constraints);
    expect(unkeyed.constraints).not.toEqual(built.constraints);
    expect(unkeyed.indexes).toEqual(built.indexes);
  });
});

describe('member', () => {
  const person = (id: string) =>
    `insert into "user" (id, name, email, email_verified) values ('${id}', '${id}', '${id}@sprocket.test', true)`;
  const workspace = `insert into organization (id, name, slug, region, created_at) values ('ws-1', 'Sprocket', 'sprocket', 'eu', now())`;
  const membership = (id: string, userId: string, role: string, createdAt: string) =>
    `insert into member (id, organization_id, user_id, role, created_at) values ('${id}', 'ws-1', '${userId}', '${role}', '${createdAt}')`;

  it('holds one row per person and workspace', async () => {
    const database = openDatabase('pglite:memory', log);
    try {
      await migrateDatabase(database);
      for (const statement of [person('dana'), workspace]) {
        await database.accounts.execute(sql.raw(statement));
      }
      await database.accounts.execute(sql.raw(membership('m-1', 'dana', 'owner', '2026-11-01')));
      await expect(
        database.accounts.execute(sql.raw(membership('m-2', 'dana', 'member', '2026-11-02'))),
      ).rejects.toThrow();
      const rows = await rowsOf<{ id: string }>(database, sql`select id from member`);
      expect(rows).toEqual([{ id: 'm-1' }]);
    } finally {
      await database.close();
    }
  });

  it('keeps the earliest of the rows a person had twice before, and every other row', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0005_conversation_records');
    try {
      for (const statement of [
        person('dana'),
        person('lee'),
        workspace,
        membership('m-late', 'dana', 'member', '2026-11-03'),
        membership('m-first', 'dana', 'owner', '2026-11-01'),
        // The same moment: the lower id stays.
        membership('m-b', 'lee', 'admin', '2026-11-02'),
        membership('m-a', 'lee', 'member', '2026-11-02'),
      ]) {
        await client.exec(statement);
      }

      await migrateTheRest();

      const { rows } = await client.query<{ id: string; user_id: string; role: string }>(
        'select id, user_id, role from member order by user_id',
      );
      expect(rows).toEqual([
        { id: 'm-first', user_id: 'dana', role: 'owner' },
        { id: 'm-a', user_id: 'lee', role: 'member' },
      ]);
    } finally {
      await client.close();
    }
  });
});

describe('account', () => {
  it('clears the sign-in tokens an older build stored in plain text, and keeps the account', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0019_person_preferences');
    try {
      await client.exec(
        `insert into "user" (id, name, email, email_verified) values ('dana', 'Dana Ortiz', 'dana@sprocket.test', true)`,
      );
      await client.exec(
        `insert into account (id, account_id, provider_id, user_id, access_token, refresh_token, id_token, scope, updated_at)
         values ('a-1', 'google-dana', 'google', 'dana', 'ya29.sprocket-access', '1//sprocket-refresh', 'eyJ.sprocket.id', 'openid,email,profile', now())`,
      );

      await migrateTheRest();

      const { rows } = await client.query(
        'select id, account_id, provider_id, user_id, access_token, refresh_token, id_token, scope from account',
      );
      expect(rows).toEqual([
        {
          id: 'a-1',
          account_id: 'google-dana',
          provider_id: 'google',
          user_id: 'dana',
          access_token: null,
          refresh_token: null,
          id_token: null,
          scope: 'openid,email,profile',
        },
      ]);
    } finally {
      await client.close();
    }
  });
});

describe('invitation', () => {
  const person = `insert into "user" (id, name, email, email_verified) values ('dana', 'dana', 'dana@sprocket.test', true)`;
  const workspace = `insert into organization (id, name, slug, region, created_at) values ('ws-1', 'Sprocket', 'sprocket', 'eu', now())`;
  const invite = (id: string, email: string, status: string) =>
    `insert into invitation (id, organization_id, email, role, status, expires_at, inviter_id, token_hash) values ('${id}', 'ws-1', '${email}', 'member', '${status}', now() + interval '7 days', 'dana', 'hash-${id}')`;

  it('holds one pending invitation per workspace and email, whatever the email case', async () => {
    const database = openDatabase('pglite:memory', log);
    try {
      await migrateDatabase(database);
      for (const statement of [person, workspace, invite('i-1', 'Lee@Sprocket.test', 'pending')]) {
        await database.accounts.execute(sql.raw(statement));
      }
      await expect(
        database.accounts.execute(sql.raw(invite('i-2', 'lee@sprocket.test', 'pending'))),
      ).rejects.toThrow();
      const rows = await rowsOf<{ id: string }>(database, sql`select id from invitation`);
      expect(rows).toEqual([{ id: 'i-1' }]);
    } finally {
      await database.close();
    }
  });

  it('lets an accepted invitation and a pending one share an email', async () => {
    const database = openDatabase('pglite:memory', log);
    try {
      await migrateDatabase(database);
      for (const statement of [
        person,
        workspace,
        invite('i-1', 'lee@sprocket.test', 'accepted'),
        invite('i-2', 'lee@sprocket.test', 'pending'),
      ]) {
        await database.accounts.execute(sql.raw(statement));
      }
      const rows = await rowsOf<{ id: string }>(
        database,
        sql`select id from invitation order by id`,
      );
      expect(rows).toEqual([{ id: 'i-1' }, { id: 'i-2' }]);
    } finally {
      await database.close();
    }
  });
});

describe('factory', () => {
  const team = (workspace: string) =>
    `insert into team (team_id, workspace_id, name, is_first) values ('team-${workspace}', '${workspace}', 'General', true)`;
  // Each made a minute after the one before, in the order given.
  const factories = (workspace: string, names: string[]) =>
    names.map(
      (name, n) =>
        `insert into factory (factory_id, workspace_id, team_id, name, created_at) values ('${workspace}-${n}', '${workspace}', 'team-${workspace}', '${name.replaceAll("'", "''")}', timestamptz '2026-11-01T10:00:00Z' + interval '${n} minutes')`,
    );
  const aliases = async (client: PGlite) =>
    (
      await client.query<{ name: string; alias: string; workspace_id: string }>(
        'select workspace_id, name, alias from factory order by workspace_id, created_at',
      )
    ).rows;

  it('gives every factory an alias from its name, as suggestFactoryAlias does', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0019_person_preferences');
    const long = `${'word '.repeat(12)}and more words past what an alias holds`;
    const sprocket = [
      'Code review team',
      'Café Ops',
      'Straße & Æsir',
      'ALL CAPS',
      "release_bot v2: it's ours",
      long,
      'x'.repeat(64),
      '日本語',
    ];
    try {
      for (const statement of [team('sprocket'), ...factories('sprocket', sprocket)]) {
        await client.exec(statement);
      }
      await migrateTheRest();
      const rows = await aliases(client);
      expect(rows.map((row) => [row.name, row.alias])).toEqual(
        sprocket.map((name) => [name, suggestFactoryAlias(name)]),
      );
      expect(rows.map((row) => row.alias)).toContain('factory');
    } finally {
      await client.close();
    }
  });

  it('takes every name apart before it lowercases it, as suggestFactoryAlias does, whatever its letters', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0019_person_preferences');
    // Each name with the alias both give it. Each in a workspace of its own, so none is numbered.
    const awkward: Array<[string, string]> = [
      ['𝐁old', 'bold'],
      ['℃ heat', 'c-heat'],
      ['ǣ', 'ae'],
      ['ǢON', 'aeon'],
      ['ＦＵＬＬ ｗｉｄｔｈ', 'full-width'],
      ['ẞTRASSE ØL ÐATA ŁÓDŹ ÞING', 'sstrasse-ol-data-lodz-thing'],
      ['Ærø Œuvre ðþ ł đ', 'aero-oeuvre-dth-l-d'],
      ['İstanbul ıi', 'istanbul-ii'],
      ['Åström', 'astrom'],
      ['ﬁle ﬂow', 'file-flow'],
      ['①②③ steps', '123-steps'],
      ['Ⅻ x²', 'xii-x2'],
      ['cafe\u0301 e\u20dd', 'cafe-e'],
      // A mark outside the blocks both take accents from parts the words around it, in both.
      ['a\u0903b a\u05b0b', 'a-b-a-b'],
      ['日本 review', 'review'],
      ['日本語', 'factory'],
    ];
    try {
      const statements = awkward.flatMap(([name], n) => [
        team(`w${n}`),
        ...factories(`w${n}`, [name]),
      ]);
      for (const statement of statements) await client.exec(statement);
      await migrateTheRest();
      const rows = await client.query<{ name: string; alias: string }>(
        'select name, alias from factory order by (substr(workspace_id, 2))::int',
      );
      expect(rows.rows.map((row) => [row.name, row.alias])).toEqual(awkward);
      expect(awkward.map(([name]) => [name, suggestFactoryAlias(name)])).toEqual(awkward);
    } finally {
      await client.close();
    }
  });

  it('numbers the later of factories whose aliases collide, the oldest keeping its own, in each workspace apart', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0019_person_preferences');
    try {
      for (const statement of [
        team('sprocket'),
        team('globex'),
        ...factories('sprocket', [
          'Code review team',
          'Code review team!',
          'Code review team 2',
          'code-review team',
          '日本語',
          '!!!',
          'a'.repeat(63),
          `${'a'.repeat(63)}!`,
          `${'a'.repeat(54)}-b`,
          `${'a'.repeat(54)}-b!`,
        ]),
        ...factories('globex', ['Code review team']),
      ]) {
        await client.exec(statement);
      }
      await migrateTheRest();
      const rows = await aliases(client);
      expect(rows.map((row) => [row.workspace_id, row.alias])).toEqual([
        ['globex', 'code-review-team'],
        ['sprocket', 'code-review-team'],
        ['sprocket', 'code-review-team_2'],
        // Its own alias, which no older factory had, and no number takes.
        ['sprocket', 'code-review-team-2'],
        ['sprocket', 'code-review-team_3'],
        ['sprocket', 'factory'],
        ['sprocket', 'factory_2'],
        ['sprocket', 'a'.repeat(63)],
        ['sprocket', `${'a'.repeat(54)}_2`],
        ['sprocket', `${'a'.repeat(54)}-b`],
        // Cut to the same text as the long one before: numbered after it.
        ['sprocket', `${'a'.repeat(54)}_3`],
      ]);
      for (const { alias } of rows) {
        expect(FACTORY_ALIAS_PATTERN.test(alias), alias).toBe(true);
      }
    } finally {
      await client.close();
    }
  });

  it('holds one factory per alias in a workspace, and an alias on every factory', async () => {
    const database = openDatabase('pglite:memory', log);
    try {
      await migrateDatabase(database);
      const insert = (id: string, workspace: string, name: string, alias: string | null) =>
        database.accounts.execute(
          sql.raw(
            `insert into factory (factory_id, workspace_id, team_id, name, alias) values ('${id}', '${workspace}', 'team-${workspace}', '${name}', ${alias === null ? 'null' : `'${alias}'`})`,
          ),
        );
      await database.accounts.execute(sql.raw(team('sprocket')));
      await database.accounts.execute(sql.raw(team('globex')));
      await insert('f-1', 'sprocket', 'Deploys', 'deploys');
      await expect(insert('f-2', 'sprocket', 'Ship it', 'deploys')).rejects.toThrow();
      await expect(insert('f-3', 'sprocket', 'Ship it', null)).rejects.toThrow();
      await insert('f-4', 'globex', 'Deploys', 'deploys');
      const rows = await rowsOf<{ factory_id: string }>(
        database,
        sql`select factory_id from factory order by factory_id`,
      );
      expect(rows).toEqual([{ factory_id: 'f-1' }, { factory_id: 'f-4' }]);
    } finally {
      await database.close();
    }
  });

  it('migrates a workspace with no factory, and an empty table, as any other', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0019_person_preferences');
    try {
      await migrateTheRest();
      expect(await aliases(client)).toEqual([]);
    } finally {
      await client.close();
    }
  });
});
