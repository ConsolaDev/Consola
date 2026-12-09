import { readdirSync, readFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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

describe('the migrations of MCP servers in runs, sign-ins and plugins', () => {
  it('take a database at 0026: a key, a sign-in and one begun stay as they were, at version 0', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0026_link_checked');
    try {
      const at = "'2026-12-01T09:00:00.000Z'";
      const signIn =
        '{"url":"https://mcp.sprocket.example/mcp","header":"authorization","scheme":"bearer","auth":"oauth","oauth":null}';
      for (const statement of [
        `insert into connection (workspace_id, connection_id, provider, name, display_name, settings, health, connected_by, connected_at)
           values ('ws-1', 'c-1', 'mcp', 'tracker', 'Tracker', '{"url":"https://mcp.sprocket.example/mcp","header":"x-key","scheme":"raw"}', 'ok', 'dana', ${at}),
                  ('ws-1', 'c-2', 'mcp', 'notes', 'Notes', '${signIn}', 'ok', 'dana', ${at})`,
        `insert into connection_secret (workspace_id, connection_id, role, purpose, sealed, key_id, granted_by)
           values ('ws-1', 'c-1', 'bot', 'api_token', 'v2.key', 'key-1', 'dana'),
                  ('ws-1', 'c-2', 'bot', 'access_token', 'v2.access', 'key-1', 'dana'),
                  ('ws-1', 'c-2', 'bot', 'refresh_token', 'v2.refresh', 'key-1', 'dana')`,
        `insert into connection_sign_in (workspace_id, sign_in_id, connection_id, person_id, auth_session_id, url, settings, verifier, created_at, expires_at)
           values ('ws-1', 's-1', 'c-2', 'dana', 'session-1', 'https://mcp.sprocket.example/mcp', '{}', 'v2.verifier', ${at}, ${at})`,
      ]) {
        await client.exec(statement);
      }
      const rows = async (table: string) =>
        (await client.query(`select * from ${table} order by 1, 2, 3, 4`)).rows;
      const tables = ['connection', 'connection_secret', 'connection_sign_in'];
      const before = await Promise.all(tables.map(rows));
      await migrateTheRest();
      const [connections, secrets, signIns] = await Promise.all(tables.map(rows));
      const atZero = (list: unknown[] | undefined) =>
        (list ?? []).map((row) => Object.assign({}, row, { credential_version: 0 }));
      expect(connections).toEqual(atZero(before[0]));
      // And when a token kept before it was known came is not known (0028).
      expect(secrets).toEqual(
        (before[1] ?? []).map((row) => ({ ...Object(row), issued_at: null })),
      );
      expect(signIns).toEqual(atZero(before[2]));
    } finally {
      await client.close();
    }
  });

  it('take a database at 0011 with its rows: each run token goes, and the rest stays as it was', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0011_slack_thread_turns');
    const journal = JSON.parse(
      readFileSync(new URL('../../drizzle/meta/_journal.json', import.meta.url), 'utf8'),
    ) as { entries: Array<{ tag: string; when: number }> };
    try {
      expect(journal.entries.slice(21, 24).map((entry) => entry.tag)).toEqual([
        '0021_relay_token_agents',
        '0022_mcp_sign_in',
        '0023_plugins',
      ]);
      // Drizzle applies what is newer than the last applied, so their times must rise too.
      const times = journal.entries.map((entry) => entry.when);
      expect(times).toEqual([...times].sort((one, other) => one - other));
      const at = "'2026-12-01T09:00:00.000Z'";
      for (const statement of [
        `insert into connection (workspace_id, connection_id, provider, name, display_name, settings, health, connected_by, connected_at)
           values ('ws-1', 'c-1', 'mcp', 'tracker', 'Tracker', '{"url":"https://mcp.sprocket.example/mcp","header":"authorization","scheme":"bearer"}', 'ok', 'dana', ${at})`,
        `insert into connection_secret (workspace_id, connection_id, role, purpose, sealed, key_id, granted_by)
           values ('ws-1', 'c-1', 'bot', 'api_token', 'v2.sealed', 'key-1', 'dana')`,
        `insert into cloud_session (id, workspace_id, harness, status, created_at)
           values ('s-1', 'ws-1', 'claude', 'running', 1796000000)`,
        `insert into relay_token (workspace_id, session_id, token_hash, servers, created_at)
           values ('ws-1', 's-1', 'hash-1', '[]', ${at})`,
        `insert into github_token_mint (workspace_id, installation_id, purpose, repository_ids, permissions, minted_at, expires_at)
           values ('ws-1', 7, 'review-run', '[1]', '{}', now(), now())`,
      ]) {
        await client.exec(statement);
      }
      const mint = (purpose: string) =>
        client.exec(
          `insert into github_token_mint (workspace_id, installation_id, purpose, repository_ids, permissions, minted_at, expires_at)
             values ('ws-1', 7, '${purpose}', '[1]', '{}', now(), now())`,
        );
      await expect(mint('plugin-read')).rejects.toThrow(/purpose_check/);

      await migrateTheRest();

      const rows = async (text: string) => (await client.query(text)).rows;
      // A run's token from before has no agent, so it goes; its session stays.
      expect(await rows('select session_id from relay_token')).toEqual([]);
      expect(await rows('select id, status from cloud_session')).toEqual([
        { id: 's-1', status: 'running' },
      ]);
      expect(await rows('select connection_id, health, reconnect_reason from connection')).toEqual([
        { connection_id: 'c-1', health: 'ok', reconnect_reason: null },
      ]);
      expect(await rows('select purpose, sealed from connection_secret')).toEqual([
        { purpose: 'api_token', sealed: 'v2.sealed' },
      ]);
      expect(await rows('select purpose from github_token_mint')).toEqual([
        { purpose: 'review-run' },
      ]);
      // What each migration brings takes rows.
      for (const agent of ['orchestrator', 'review']) {
        await client.exec(
          `insert into relay_token (workspace_id, session_id, agent, token_hash, servers, created_at)
             values ('ws-1', 's-1', '${agent}', 'hash-${agent}', '[]', ${at})`,
        );
      }
      await client.exec(
        `insert into connection_refresh (workspace_id, connection_id, holder, until)
           values ('ws-1', 'c-1', 'refresh-1', ${at})`,
      );
      await client.exec(
        `insert into plugin_marketplace (workspace_id, marketplace_id, repository, repository_id, private, added_by, added_at)
           values ('ws-1', 'm-1', 'sprocket/claude-code-marketplace', 1, false, 'dana', ${at})`,
      );
      await mint('plugin-read');
    } finally {
      await client.close();
    }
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

describe('plugin sources', () => {
  // Consola's own list and Claude Code's, by their repositories' ids on GitHub, as the migration
  // writes them.
  const CONSOLA = 1_480_281_889;
  const CLAUDE = 1_100_776_768;
  const marketplace = (
    workspace: string,
    id: string,
    repositoryId: number,
    { ref = null, isPrivate = false }: { ref?: string | null; isPrivate?: boolean } = {},
  ) =>
    `insert into plugin_marketplace (workspace_id, marketplace_id, repository, repository_id, ref, private, added_by, added_at) values ('${workspace}', '${id}', 'sprocket/${id}', ${repositoryId}, ${ref === null ? 'null' : `'${ref}'`}, ${isPrivate}, 'dana', '2026-12-01')`;
  const install = (workspace: string, id: string, marketplaceId: string) =>
    `insert into plugin_install (workspace_id, install_id, marketplace_id, name, home, repository, repository_key, commit, path, digest, bytes, marketplace_repository, for_run_digest, carried, entry_digest, facts, entry, plugin, installed_by, installed_at) values ('${workspace}', '${id}', '${marketplaceId}', '${id}', 'public', 'sprocket/x', 'sprocket/x', 'c1', '', 'd1', 1, 'sprocket/${marketplaceId}', 'run-${id}', 1, 'entry-${id}', '{}', '{}', '{}', 'dana', '2026-12-01')`;
  const listing = (repositoryId: number) =>
    `insert into public_plugin_listing (repository_id, ref_key, repository, commit, read_at, marketplace, problems, sync_state) values (${repositoryId}, '', 'sprocket/list', 'c1', '2026-12-01', '{}', '[]', 'ok')`;
  const entry = (repositoryId: number, name: string) =>
    `insert into public_plugin_entry (repository_id, ref_key, name, state, checked_at) values (${repositoryId}, '', '${name}', 'refused', '2026-12-01')`;

  it('keeps every plugin source as it was, with no time its list was checked', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0025_plugin_lists');
    try {
      await client.exec(marketplace('w1', 'link', 5));
      await client.exec(marketplace('w1', 'own', 6, { ref: 'main', isPrivate: true }));
      const before = (await client.query('select * from plugin_marketplace order by 2')).rows;
      await migrateTheRest();
      const { rows } = await client.query('select * from plugin_marketplace order by 2');
      expect(rows).toEqual(before.map((row) => Object.assign({}, row, { checked_at: null })));
    } finally {
      await client.close();
    }
  });

  it('keeps each list’s plugins word for word as rows of their own, and what was read of them', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0024_single_plugins');
    try {
      const plugins = [
        {
          ...{ name: 'notes', description: 'It’s “notes”', keywords: [] },
          ...{ source: { kind: 'path', path: 'plugins/notes' }, manifest: { b: [1.5], a: null } },
        },
        {
          ...{ name: 'atlas', description: '', keywords: ['x'], manifest: {} },
          source: { kind: 'path', path: 'plugins/atlas' },
        },
      ];
      const list = { name: 'sprocket-tools', description: 'Tools', owner: 'Sprocket', plugins };
      const add = (id: number, marketplace: unknown) =>
        client.query(
          `insert into public_plugin_listing (repository_id, ref_key, repository, commit, read_at, marketplace, problems, sync_state, next_sync_at) values ($1, '', 'sprocket/list', 'c1', '2026-12-01', $2, '[]', 'ok', '2026-12-03')`,
          [id, JSON.stringify(marketplace)],
        );
      await add(1, list);
      await add(2, { ...list, owner: undefined, plugins: [] });
      // One that Postgres does not read as JSON is emptied, and read again at once.
      await add(3, { ...list, description: 'a\u0000b' });
      await add(4, { ...list, description: 'a\ud800b' });
      const refused = (id: number, name: string, problem: string) =>
        client.query(
          `insert into public_plugin_entry (repository_id, ref_key, name, state, repository, repository_key, commit, path, bytes, problem, checked_at) values ($1, '', $2, 'refused', 'a/b', 'a/b', 'c1', '', 5, $3, '2026-12-01')`,
          [id, name, problem],
        );
      await refused(1, 'notes', 'GitHub did not answer for it. The next sync tries again.');
      await refused(1, 'atlas', 'This plugin is in a private repository of its own. Add that one.');
      await refused(1, 'large', 'It holds too much.');

      await migrateTheRest();

      const rows = async (text: string) => (await client.query(text)).rows;
      const listed = await rows(
        'select repository_id, name, position, entry from public_plugin_listed order by 1, 3',
      );
      expect(listed).toEqual(
        plugins.map((entry, position) => ({
          ...{ repository_id: 1, name: entry.name, position },
          entry: JSON.stringify(entry),
        })),
      );
      expect(
        await rows(
          'select repository_id, commit, marketplace, plugin_count, next_sync_at is null as due from public_plugin_listing order by 1',
        ),
      ).toEqual([
        {
          ...{ repository_id: 1, commit: 'c1', plugin_count: 2, due: false },
          marketplace: expect.any(String) as string,
        },
        {
          ...{ repository_id: 2, commit: 'c1', plugin_count: 0, due: false },
          marketplace: expect.any(String) as string,
        },
        {
          ...{ repository_id: 3, commit: '', plugin_count: 0, due: true },
          marketplace: expect.any(String) as string,
        },
        {
          ...{ repository_id: 4, commit: '', plugin_count: 0, due: true },
          marketplace: expect.any(String) as string,
        },
      ]);
      const [first, second] = await rows(
        'select marketplace from public_plugin_listing order by repository_id',
      ).then((all) => all.map((row) => JSON.parse(String(Object(row).marketplace)) as unknown));
      const { plugins: _plugins, ...head } = list;
      expect(first).toEqual(head);
      expect(second).toEqual({ name: head.name, description: head.description });
      // What GitHub did not answer for is not read; what is about a repository names no files.
      expect(
        await rows('select name, repository, commit from public_plugin_entry order by name'),
      ).toEqual([
        { name: 'atlas', repository: null, commit: null },
        { name: 'large', repository: 'a/b', commit: 'c1' },
      ]);
    } finally {
      await client.close();
    }
  });

  it('gives the kept lists their own ids, and every install keeps its source', async () => {
    const { client, migrateTheRest } = await migratedAsFarAs('0023_plugins');
    try {
      for (const statement of [
        marketplace('ws-1', 'm-consola', CONSOLA),
        marketplace('ws-1', 'm-claude', CLAUDE),
        marketplace('ws-1', 'm-other', 7),
        marketplace('ws-1', 'm-unused', 8),
        marketplace('ws-1', 'm-private', 9, { isPrivate: true }),
        // The same repository at a branch is another source, not the list.
        marketplace('ws-2', 'm-branch', CLAUDE, { ref: 'next' }),
        marketplace('ws-3', 'm-claude-too', CLAUDE),
        install('ws-1', 'atlas', 'm-consola'),
        install('ws-1', 'figma', 'm-claude'),
        install('ws-1', 'ledger', 'm-claude'),
        install('ws-1', 'rivet', 'm-other'),
        install('ws-1', 'house', 'm-private'),
        install('ws-2', 'figma', 'm-branch'),
        listing(CLAUDE),
        entry(CLAUDE, 'figma'),
      ]) {
        await client.exec(statement);
      }
      const rowsOfInstalls = () =>
        client
          .query<Record<string, unknown>>('select * from plugin_install order by 1, 2')
          .then(({ rows }) => rows);
      const before = await rowsOfInstalls();

      await migrateTheRest();

      const { rows: sources } = await client.query(
        'select workspace_id, marketplace_id, repository, ref, path, private from plugin_marketplace order by 1, 2',
      );
      const at = (workspace_id: string, marketplace_id: string, repository = marketplace_id) => ({
        ...{ workspace_id, marketplace_id, repository: `sprocket/${repository}` },
        ...{ ref: null, path: '', private: false },
      });
      expect(sources).toEqual([
        at('ws-1', 'claude', 'm-claude'),
        at('ws-1', 'consola', 'm-consola'),
        at('ws-1', 'm-other'),
        { ...at('ws-1', 'm-private'), private: true },
        at('ws-1', 'm-unused'),
        { ...at('ws-2', 'm-branch'), ref: 'next' },
        at('ws-3', 'claude', 'm-claude-too'),
      ]);
      // Only where an install came from is written again: its approval is of the same plugin.
      const moved: Record<string, string> = { 'm-consola': 'consola', 'm-claude': 'claude' };
      expect(await rowsOfInstalls()).toEqual(
        before.map((row) => {
          const was = String(row['marketplace_id']);
          return { ...row, marketplace_id: moved[was] ?? was };
        }),
      );
      const { rows: entries } = await client.query(
        'select e.name, l.list_path from public_plugin_entry e join public_plugin_listing l on l.repository_id = e.repository_id and l.ref_key = e.ref_key and l.list_path = e.list_path',
      );
      expect(entries).toEqual([{ name: 'figma', list_path: '' }]);

      // A folder of a linked repository is a source of its own; the same one twice is not.
      const link = (id: string, path: string) =>
        `insert into plugin_marketplace (workspace_id, marketplace_id, repository, repository_id, private, path, added_by, added_at) values ('ws-1', '${id}', 'sprocket/m-other', 7, false, '${path}', 'dana', '2026-12-02')`;
      await client.exec(link('m-folder', 'plugins/rivet'));
      await expect(client.exec(link('m-again', 'plugins/rivet'))).rejects.toThrow();
      await expect(client.exec(link('m-whole', ''))).rejects.toThrow();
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
