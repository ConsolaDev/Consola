import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as SqlClient from 'effect/sql/SqlClient';

import * as IdAllocator from '@consola/harness-core/server/IdAllocator';

// What the orchestration gives every adapter: its id allocator. What an adapter needs from its own
// harness (Claude's query runner, Codex's app-server client factory, Cursor's SDK in t3) is the
// host's to build and hand in with the drivers (`ProviderInstanceRegistryHydration.layer`'s
// `infrastructure`), so no import here reaches a harness or its SDK.

// Subagent threads created before short ids keep their stored id when an adapter resumes them.
export const layerIdAllocator = Layer.unwrap(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly threadId: string }>`
      SELECT thread_id AS "threadId" FROM orchestration_v2_projection_threads
      WHERE thread_id LIKE 'thread:provider:%'
    `.pipe(
      Effect.catch((cause) =>
        Effect.logWarning('orchestration-v2.legacy-subagent-thread-ids-unavailable', {
          cause,
        }).pipe(Effect.as([])),
      ),
    );
    return IdAllocator.layerWithLegacySubagentThreads(new Set(rows.map((row) => row.threadId)));
  }),
);
