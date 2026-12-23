import * as IdAllocator from '@consola/harness-core/server/IdAllocator';
import { checkpointWorkspace } from '@consola/harness-testing/replayWorkspace';
import { CommandId, MessageId, ThreadId } from '@consola/conversation';
import { assert, it } from '@effect/vitest';
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as SqlClient from 'effect/sql/SqlClient';
import * as Stream from 'effect/Stream';
import * as TestClock from 'effect/testing/TestClock';

import * as SqlitePersistence from '../../persistence/Sqlite.ts';
import * as EventStore from '../EventStore.ts';
import * as ProjectionMaintenance from '../ProjectionMaintenance.ts';
import * as ProjectionStore from '../ProjectionStore.ts';
import { ClaudeOrchestratorReplayHarness } from './ClaudeOrchestratorReplayHarness.ts';
import { provideDeterministicTestRuntime } from './DeterministicRuntime.ts';
import type { OrchestratorV2ScenarioStep } from './OrchestratorScenario.ts';
import { findReplayFixture, readReplayFixtureTranscript } from './ProviderReplayFixtures.ts';
import { runOrchestratorV2ProviderReplayScenario } from './ProviderReplayHarness.ts';
import { materializeReplayTranscriptRuntimeInstructions } from './ReplayRuntimeInstructions.ts';
import { materializeFixtureInput } from './fixtures/shared.ts';

/** `turn_interrupt`'s steps with a message queued behind the turn, which its stop then holds. */
const holdingAQueue = (
  steps: readonly OrchestratorV2ScenarioStep[],
): readonly OrchestratorV2ScenarioStep[] =>
  steps.flatMap((step): readonly OrchestratorV2ScenarioStep[] => {
    // The queue never empties, so the thread never goes idle.
    if (step.type === 'await_thread_idle') return [];
    if (step.type !== 'dispatch' || step.command.type !== 'run.interrupt') return [step];
    const { threadId, runId } = step.command;
    return [
      {
        type: 'dispatch',
        command: {
          type: 'message.dispatch',
          createdBy: 'user',
          creationSource: 'web',
          commandId: CommandId.make('command:held:queued'),
          threadId,
          messageId: MessageId.make('message:held:queued'),
          text: 'Then run the tests.',
          attachments: [],
          dispatchMode: { type: 'queue_after_active' },
        },
      },
      { ...step, command: { ...step.command, holdQueue: true } },
      { type: 'await_run_status', threadId, runId, status: 'interrupted' },
    ];
  });

/** Replays Claude's recording of a fixture into the record `sql` holds. */
const replayInto = Effect.fn('replayInto')(function* (
  sql: SqlClient.SqlClient,
  name: string,
  randomSeed: number,
  rewrite: typeof holdingAQueue = (steps) => steps,
) {
  const fixture = findReplayFixture(name);
  const driver = fixture?.providers.find((provider) => provider.driver === 'claudeAgent');
  if (fixture === undefined || driver === undefined) return yield* Effect.die(name);
  const fixtureInput = fixture.buildInput();
  const transcript = yield* ClaudeOrchestratorReplayHarness.decodeTranscript(
    materializeReplayTranscriptRuntimeInstructions(
      yield* readReplayFixtureTranscript(driver.transcriptFile),
      { driver: driver.driver, model: driver.modelSelection.model },
    ),
  );
  const cwd = yield* checkpointWorkspace(name, fixtureInput.workspaceFiles);
  const { commands, steps, projectionThreadIds } = yield* materializeFixtureInput({
    scenario: name,
    fixtureInput,
    driver: driver.driver,
    modelSelection: driver.modelSelection,
  }).pipe(Effect.provide(IdAllocator.layer), (effect) =>
    provideDeterministicTestRuntime(effect, { randomSeed }),
  );
  yield* runOrchestratorV2ProviderReplayScenario(
    {
      name: `prune/${name}`,
      transcript,
      commands,
      steps: rewrite(steps),
      projectionThreadIds,
      runtimePolicyOverride: { ...driver.runtimePolicyOverride, cwd },
    },
    ClaudeOrchestratorReplayHarness,
    {
      databaseLayer: Layer.succeed(SqlClient.SqlClient, sql),
      runContinuationWorker: driver.runContinuationWorker === true,
    },
  ).pipe((effect) => provideDeterministicTestRuntime(effect, { randomSeed }));
});

const layerRecord = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  ProjectionMaintenance.layer,
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

it.effect('a prune changes no conversation: several, with subagents and a held queue', () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const eventStore = yield* EventStore.EventStoreV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;

    yield* replayInto(sql, 'subagent', 1);
    yield* replayInto(sql, 'claude_nested_background_subagent_wake', 2);
    yield* replayInto(sql, 'queued_turn', 3);
    yield* replayInto(sql, 'multi_turn', 4);
    yield* replayInto(sql, 'turn_interrupt', 5, holdingAQueue);

    const threads = yield* sql<{ readonly thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads ORDER BY thread_id
    `;
    const readAll = Effect.gen(function* () {
      const snapshots = yield* Effect.forEach(threads, ({ thread_id }) =>
        projections.getThreadSnapshot(ThreadId.make(thread_id)),
      );
      return { snapshots, shell: yield* projections.getShellSnapshot() };
    });
    const before = yield* readAll;
    const all = before.snapshots.map(({ projection }) => projection);
    // What the record holds, so the comparison below means what its name says.
    assert.isAbove(all.length, 7);
    assert.isTrue(all.some(({ subagents }) => subagents.length > 0));
    assert.isTrue(all.some(({ thread }) => thread.lineage.relationshipToParent === 'subagent'));
    assert.isTrue(
      all.some(({ runs }) => runs.some((run) => run.status === 'queued' && run.queueHeld === true)),
    );

    yield* TestClock.adjust('1 hour');
    assert.equal((yield* maintenance.pruneEventStore()).deletedEventCount, 0);
    yield* TestClock.adjust('1 day');
    const pass = yield* maintenance.pruneEventStore();
    const left = Array.from(yield* eventStore.read().pipe(Stream.runCollect));
    // Most of the log is gone, and what stays still reads.
    assert.isAbove(pass.deletedEventCount, left.length);
    assert.equal(pass.purgedRowCount, 0);
    assert.deepEqual(yield* readAll, before);
  }).pipe(Effect.provide(layerRecord), Effect.scoped),
);
