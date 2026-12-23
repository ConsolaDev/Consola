import * as NodeServices from '@effect/platform-node/NodeServices';
import { assert, it } from '@effect/vitest';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Logger from 'effect/Logger';
import * as Scope from 'effect/Scope';
import * as SqlClient from 'effect/sql/SqlClient';
import * as TestClock from 'effect/testing/TestClock';

import * as ServerConfig from '../config.ts';
import * as ProjectionMaintenance from '../orchestration-v2/ProjectionMaintenance.ts';
import * as DatabaseStorage from './DatabaseStorage.ts';
import * as Sqlite from './Sqlite.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const NOTHING_PRUNED = {
  deletedEventCount: 0,
  deletedReceiptCount: 0,
  purgedRowCount: 0,
  reclaimableBytes: 0,
};

type Prune = ProjectionMaintenance.ProjectionMaintenanceV2['Service']['pruneEventStore'];

/** Real file reads and writes finish off the test clock, so each step waits for them. */
const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 10; turn += 1) {
    yield* TestClock.withLive(Effect.sleep(2));
    yield* Effect.yieldNow;
  }
});

const advance = (millis: number) =>
  settle.pipe(Effect.andThen(TestClock.adjust(millis)), Effect.andThen(settle));

/** The schedule over `prune` in a state folder, started; closing the scope answered stops it. */
const start = Effect.fn('start')(function* (baseDir: string, prune: Prune) {
  const scope = yield* Scope.make();
  yield* Layer.build(
    DatabaseStorage.layer.pipe(
      Layer.provide(
        Layer.succeed(ProjectionMaintenance.ProjectionMaintenanceV2, {
          pruneEventStore: prune,
          purgeDeletedThread: () => Effect.succeed(0),
        }),
      ),
      Layer.provide(Sqlite.layerMemory),
      Layer.provide(ServerConfig.layerEmbedded(baseDir)),
    ),
  ).pipe(Scope.provide(scope));
  return scope;
});

/** The times passes began at, and a prune that notes them. */
const recordPasses = () => {
  const passes: number[] = [];
  const prune: Prune = () =>
    Clock.currentTimeMillis.pipe(
      Effect.tap((now) => Effect.sync(() => passes.push(now))),
      Effect.as(NOTHING_PRUNED),
    );
  return { passes, prune };
};

const withFolder = <A, E, R>(use: (baseDir: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    return yield* use(yield* fs.makeTempDirectoryScoped({ prefix: 'database-storage-' }));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect('prunes a minute after it starts, then every six hours, until its scope closes', () =>
  withFolder((baseDir) =>
    Effect.gen(function* () {
      const { passes, prune } = recordPasses();
      const scope = yield* start(baseDir, prune);
      yield* advance(MINUTE - 1);
      assert.deepEqual(passes, []);
      yield* advance(1);
      assert.deepEqual(passes, [MINUTE]);
      yield* advance(6 * HOUR);
      assert.deepEqual(passes, [MINUTE, MINUTE + 6 * HOUR]);

      yield* Scope.close(scope, Exit.void);
      yield* advance(24 * HOUR);
      assert.lengthOf(passes, 2);
    }),
  ),
);

it.effect('a restart waits for what is left of the six hours, never less than a minute', () =>
  withFolder((baseDir) =>
    Effect.gen(function* () {
      const { passes, prune } = recordPasses();
      const first = yield* start(baseDir, prune);
      yield* advance(MINUTE);
      assert.deepEqual(passes, [MINUTE]);
      yield* Scope.close(first, Exit.void);

      yield* advance(2 * HOUR);
      const second = yield* start(baseDir, prune);
      yield* advance(4 * HOUR - 1);
      assert.lengthOf(passes, 1);
      yield* advance(1);
      assert.deepEqual(passes, [MINUTE, MINUTE + 6 * HOUR]);
      yield* Scope.close(second, Exit.void);

      yield* advance(30 * HOUR);
      const third = yield* start(baseDir, prune);
      yield* advance(MINUTE - 1);
      assert.lengthOf(passes, 2);
      yield* advance(1);
      assert.lengthOf(passes, 3);
      yield* Scope.close(third, Exit.void);
    }),
  ),
);

it.effect.each(['fails', 'dies'] as const)(
  'a pass that %s is logged, and the next one still runs',
  (how) =>
    withFolder((baseDir) =>
      Effect.gen(function* () {
        const warnings: unknown[] = [];
        const logger = Logger.make(({ logLevel, message }) => {
          if (logLevel === 'Warn') warnings.push(message);
        });
        const { passes, prune } = recordPasses();
        let first = true;
        const scope = yield* start(baseDir, (betweenPages) =>
          Effect.suspend(() => {
            if (!first) return prune(betweenPages);
            first = false;
            return how === 'dies'
              ? Effect.die('sprocket')
              : Effect.fail(
                  new ProjectionMaintenance.ProjectionMaintenanceError({
                    operation: 'prune event store',
                  }),
                );
          }),
        ).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
        yield* advance(MINUTE);
        assert.lengthOf(warnings, 1);
        assert.deepEqual(passes, []);

        yield* advance(6 * HOUR);
        assert.lengthOf(warnings, 1);
        assert.deepEqual(passes, [MINUTE + 6 * HOUR]);
        yield* Scope.close(scope, Exit.void);
      }),
    ),
);

it.effect('a pass rests nine times as long as it worked, once it worked 25 ms', () =>
  withFolder((baseDir) =>
    Effect.gen(function* () {
      const pages: number[] = [];
      const scope = yield* start(baseDir, (betweenPages = Effect.void) =>
        Effect.gen(function* () {
          for (const work of [10, 10, 10, 0]) {
            yield* Effect.sleep(work);
            yield* betweenPages;
            pages.push((yield* Clock.currentTimeMillis) - MINUTE);
          }
          return NOTHING_PRUNED;
        }),
      );
      yield* advance(MINUTE);
      yield* advance(1000);
      // The third page ends 30 ms of work, so it rests 270 ms; the slice after it starts afresh.
      assert.deepEqual(pages, [10, 20, 300, 300]);
      yield* Scope.close(scope, Exit.void);
    }),
  ),
);

it.effect('gives freed pages back to the disk, at most 1024 a minute, and loses no data', () =>
  withFolder((baseDir) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const freePages = sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`.pipe(
        Effect.map((rows) => rows[0]?.freelist_count ?? 0),
      );
      yield* sql`CREATE TABLE retained (value TEXT)`;
      yield* sql`INSERT INTO retained VALUES ('keep')`;
      yield* sql`CREATE TABLE discarded (value BLOB)`;
      yield* sql`INSERT INTO discarded VALUES (zeroblob(6291456))`;
      yield* sql`DROP TABLE discarded`;
      const before = yield* freePages;
      assert.isAbove(before, 1024);

      const scope = yield* Scope.make();
      yield* Layer.build(
        DatabaseStorage.layer.pipe(
          Layer.provide(
            Layer.succeed(ProjectionMaintenance.ProjectionMaintenanceV2, {
              pruneEventStore: () => Effect.succeed(NOTHING_PRUNED),
              purgeDeletedThread: () => Effect.succeed(0),
            }),
          ),
          Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
          Layer.provide(ServerConfig.layerEmbedded(baseDir)),
        ),
      ).pipe(Scope.provide(scope));
      yield* advance(MINUTE - 1);
      assert.equal(yield* freePages, before);
      yield* advance(1);
      yield* advance(10_000);
      assert.equal(before - (yield* freePages), 1024);
      yield* advance(MINUTE);
      assert.equal(yield* freePages, 0);
      assert.deepEqual(yield* sql`SELECT value FROM retained`, [{ value: 'keep' }]);
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
  ),
);
