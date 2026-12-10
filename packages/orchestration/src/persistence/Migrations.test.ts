import * as NodeSqliteClient from '@consola/harness-core/server/nodeSqliteClient';
import { assert, describe, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';
import * as SqlClient from 'effect/sql/SqlClient';

import { FRESH_SCHEMA_SNAPSHOT_VERSION } from './FreshSchemaSnapshot.ts';
import { hasPendingMigrations, migrationManifest, runMigrations } from './Migrations.ts';

type SchemaObject = {
  readonly type: string;
  readonly name: string;
  readonly tbl_name: string;
  readonly sql: string;
};

const inspectDatabase = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const masterRows = yield* sql<{
    readonly type: string;
    readonly name: string;
    readonly tbl_name: string;
    readonly sql: string | null;
  }>`
    SELECT type, name, tbl_name, sql
    FROM sqlite_master
    WHERE sql IS NOT NULL
    ORDER BY rowid ASC
  `;
  const schemaObjects: SchemaObject[] = masterRows.map((row) => ({
    type: row.type,
    name: row.name,
    tbl_name: row.tbl_name,
    sql: row.sql ?? '',
  }));
  const migrations = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name
    FROM effect_sql_migrations
    ORDER BY migration_id ASC
  `;
  const metadata = yield* sql<{
    readonly projection_name: string;
    readonly schema_version: number;
    readonly last_sequence: number;
  }>`
    SELECT projection_name, schema_version, last_sequence
    FROM orchestration_v2_projection_metadata
    ORDER BY projection_name ASC
  `;
  return { schemaObjects, migrations, metadata };
});

const runInFreshMemoryDb = <A, E>(effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
  effect.pipe(Effect.provide(NodeSqliteClient.layer({ filename: ':memory:' })));

describe('Migrations', () => {
  it.effect(
    'fresh-DB squashed schema snapshot matches sequential 1..N migrations identically',
    () =>
      Effect.gen(function* () {
        const [sequential, snapshot] = yield* Effect.all([
          runInFreshMemoryDb(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`PRAGMA foreign_keys = ON`;
              const executed = yield* runMigrations({ disableSnapshot: true });
              const state = yield* inspectDatabase;
              return { executed, ...state };
            }),
          ),
          runInFreshMemoryDb(
            Effect.gen(function* () {
              const sql = yield* SqlClient.SqlClient;
              yield* sql`PRAGMA foreign_keys = ON`;
              const executed = yield* runMigrations();
              const state = yield* inspectDatabase;
              return { executed, ...state };
            }),
          ),
        ]);

        assert.deepStrictEqual(snapshot.schemaObjects, sequential.schemaObjects);
        assert.deepStrictEqual(snapshot.migrations, sequential.migrations);
        assert.deepStrictEqual(snapshot.metadata, sequential.metadata);
        assert.deepStrictEqual(snapshot.executed, sequential.executed);
        assert.equal(snapshot.migrations.length, migrationManifest.length);
        assert.isAtLeast(
          Math.max(...migrationManifest.map(([id]) => id)),
          FRESH_SCHEMA_SNAPSHOT_VERSION,
        );
      }),
  );

  it.effect('warm-DB check reports no pending migrations and runMigrations is a no-op', () =>
    runInFreshMemoryDb(
      Effect.gen(function* () {
        assert.isTrue(yield* hasPendingMigrations());
        const initial = yield* runMigrations();
        assert.equal(initial.length, migrationManifest.length);

        assert.isFalse(yield* hasPendingMigrations());
        const second = yield* runMigrations();
        assert.deepStrictEqual(second, []);
      }),
    ),
  );

  it.effect('incremental upgrade from a partial schema matches the fresh snapshot', () =>
    Effect.gen(function* () {
      const [incremental, snapshot] = yield* Effect.all([
        runInFreshMemoryDb(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`PRAGMA foreign_keys = ON`;
            const firstHalf = yield* runMigrations({ toMigrationInclusive: 55 });
            assert.equal(firstHalf.length, 55);
            assert.isTrue(yield* hasPendingMigrations());
            const secondHalf = yield* runMigrations();
            assert.equal(secondHalf.length, migrationManifest.length - 55);
            assert.isFalse(yield* hasPendingMigrations());
            return yield* inspectDatabase;
          }),
        ),
        runInFreshMemoryDb(
          Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            yield* sql`PRAGMA foreign_keys = ON`;
            yield* runMigrations();
            return yield* inspectDatabase;
          }),
        ),
      ]);

      assert.deepStrictEqual(incremental.schemaObjects, snapshot.schemaObjects);
      assert.deepStrictEqual(incremental.migrations, snapshot.migrations);
      assert.deepStrictEqual(incremental.metadata, snapshot.metadata);
    }),
  );

  it.effect('rejects migration history that would skip a required V2 migration', () =>
    runInFreshMemoryDb(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          CREATE TABLE "effect_sql_migrations" (
            migration_id integer PRIMARY KEY NOT NULL,
            created_at datetime NOT NULL DEFAULT current_timestamp,
            name VARCHAR(255) NOT NULL
          )
        `;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (56, 'UnexpectedMigration')`;
        const exit = yield* Effect.exit(runMigrations());
        assert.isTrue(exit._tag === 'Failure');
      }),
    ),
  );
});
