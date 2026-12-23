import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Path from 'effect/Path';
import * as Schedule from 'effect/Schedule';
import * as SqlClient from 'effect/sql/SqlClient';

import * as ServerConfig from '../config.ts';
import * as ProjectionMaintenance from '../orchestration-v2/ProjectionMaintenance.ts';
import { forkParked } from '../serverActivation.ts';

// Bound each reclaim pass to one minute of churn.
const RECLAIM_PAGES_PER_PASS = 1024;
const RECLAIM_BATCH_SIZE = 4;
const COMPACTION_INTERVAL = Duration.hours(6);

// A pass that fails or dies must not end its loop; only closing the scope does.
const logFailure =
  (message: string) =>
  <A, E, R>(pass: Effect.Effect<A, E, R>) =>
    pass.pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) => Effect.logWarning(message, { cause }),
      ),
    );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  // Waiting for the writer is interruptible; a batch already posted to it finishes first.
  const reclaimBatch = Effect.fnUntraced(function* (pages: number) {
    const writer = yield* sql.reserve;
    const freed = yield* writer
      .execute(`PRAGMA incremental_vacuum(${pages})`, [], undefined)
      .pipe(Effect.uninterruptible);
    return freed.length;
  }, Effect.scoped);
  const reclaim = Effect.gen(function* () {
    const mode = yield* sql<{ readonly auto_vacuum: number }>`PRAGMA auto_vacuum`;
    if (mode[0]?.auto_vacuum !== 2) return;
    const free = yield* sql<{ readonly freelist_count: number }>`PRAGMA freelist_count`;
    const limit = Math.min(free[0]?.freelist_count ?? 0, RECLAIM_PAGES_PER_PASS);
    for (let reclaimed = 0; reclaimed < limit; ) {
      // Immediately rejoining the writer queue increases foreground write latency.
      if (reclaimed > 0) yield* Effect.sleep(2);
      const batch = Math.min(RECLAIM_BATCH_SIZE, limit - reclaimed);
      const freed = yield* reclaimBatch(batch);
      // A foreground write can reuse free pages between batches.
      if (freed < batch) break;
      reclaimed += freed;
    }
  }).pipe(logFailure('Database space reclamation failed'));

  // Even a pass that deletes nothing scans the event store. Persist completion
  // so restarting does not trigger another scan before the six-hour interval.
  const compactedAtPath = path.join(path.dirname(config.dbPath), 'compacted-at');
  const compact = Effect.gen(function* () {
    let sliceStarted = yield* Clock.monotonicTimeNanos;
    const betweenPages = Effect.gen(function* () {
      const elapsed = (yield* Clock.monotonicTimeNanos) - sliceStarted;
      if (elapsed < 25_000_000n) return;
      // Keep background maintenance at 10% duty, including pages that exceed the budget.
      yield* Effect.sleep((Number(elapsed) / 1_000_000) * 9);
      sliceStarted = yield* Clock.monotonicTimeNanos;
    });
    const result = yield* maintenance.pruneEventStore(betweenPages);
    const completedAt = yield* Clock.currentTimeMillis;
    yield* fs.writeFileString(compactedAtPath, String(completedAt)).pipe(Effect.ignore);
    if (
      result.deletedEventCount > 0 ||
      result.deletedReceiptCount > 0 ||
      result.purgedRowCount > 0
    ) {
      yield* Effect.logInfo('Compacted orchestration history', result);
    }
  }).pipe(logFailure('Orchestration history compaction failed'));
  const lastCompactedAt = yield* fs.readFileString(compactedAtPath).pipe(
    Effect.map(Number),
    Effect.orElseSucceed(() => Number.NaN),
  );
  const intervalMs = Duration.toMillis(COMPACTION_INTERVAL);
  const untilDueMs = Number.isFinite(lastCompactedAt)
    ? lastCompactedAt + intervalMs - (yield* Clock.currentTimeMillis)
    : 0;
  const firstCompactionDelay = Duration.millis(
    Math.min(intervalMs, Math.max(Duration.toMillis(Duration.minutes(1)), untilDueMs)),
  );

  yield* forkParked(
    Effect.sleep(firstCompactionDelay).pipe(
      Effect.andThen(compact.pipe(Effect.repeat(Schedule.spaced(COMPACTION_INTERVAL)))),
    ),
  );
  yield* forkParked(
    Effect.sleep('1 minute').pipe(
      Effect.andThen(reclaim.pipe(Effect.repeat(Schedule.spaced('1 minute')))),
    ),
  );
});

/**
 * Keeps a record on disk from growing for good: prunes the event log a minute after it starts,
 * then every six hours, and gives the pages that frees back to the disk a little each minute.
 */
export const layer = Layer.effectDiscard(make);
