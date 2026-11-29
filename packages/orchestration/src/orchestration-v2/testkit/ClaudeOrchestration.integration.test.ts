// Consola's file (vendor/t3code/UPSTREAM.md, "Forked out of this folder", harness-claude): a case
// of t3's `ClaudeAdapterV2.test.ts` that needs the orchestration, kept with it when Claude's
// adapter left for `@consola/harness-claude`, whose own tests run every other case: it replays
// task-tool frames through the orchestrator and reads the projected plan. A second case, which
// checked Claude's read-only allowlist against t3's MCP toolkits, left with the toolkits (42.14):
// no host serves them.
import * as IdAllocator from '@consola/harness-core/server/IdAllocator';
import { ProviderDriverKind } from '@consola/conversation';
import type { ProviderReplayTranscript } from '@consola/conversation';
import { assert, describe, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';

import { ClaudeOrchestratorReplayHarness } from './ClaudeOrchestratorReplayHarness.ts';
import { provideDeterministicTestRuntime } from './DeterministicRuntime.ts';
import { runOrchestratorV2Scenario } from './OrchestratorScenario.ts';
import { layerProviderReplay } from './ProviderReplayHarness.ts';
import {
  assertBaseProjection,
  assertSemanticProjectionIntegrity,
  CLAUDE_MODEL_SELECTION,
  materializeFixtureInput,
  projectionFor,
} from './fixtures/shared.ts';

describe("Claude's adapter in this server", () => {
  const NATIVE_SESSION = 'native-thread-claude-wake';

  /** A root task tool's call and its result, as Claude Code streams them. */
  const taskToolFrames = (
    tool: {
      readonly name: 'TaskCreate' | 'TaskUpdate';
      readonly input: unknown;
      readonly output: unknown;
    },
    nextUuid: () => string,
  ): ReadonlyArray<unknown> => {
    const uuid = nextUuid();
    const toolUseId = `tool-${uuid}`;
    return [
      {
        type: 'assistant',
        message: {
          id: `msg_${uuid}`,
          model: 'claude-sonnet-4-6',
          type: 'message',
          role: 'assistant',
          content: [{ type: 'tool_use', id: toolUseId, name: tool.name, input: tool.input }],
          stop_reason: 'tool_use',
          stop_sequence: null,
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
          },
        },
        parent_tool_use_id: null,
        uuid,
        session_id: NATIVE_SESSION,
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: toolUseId, content: 'Task tool finished.' },
          ],
        },
        tool_use_result: tool.output,
        parent_tool_use_id: null,
        uuid: nextUuid(),
        session_id: NATIVE_SESSION,
      },
    ];
  };

  const resultFrame = (uuid: string, result: string) => ({
    type: 'result',
    subtype: 'success',
    duration_ms: 10,
    duration_api_ms: 10,
    is_error: false,
    num_turns: 1,
    result,
    stop_reason: 'end_turn',
    total_cost_usd: 0,
    usage: {
      input_tokens: 1,
      output_tokens: 1,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
    modelUsage: {},
    permission_denials: [],
    uuid,
    session_id: NATIVE_SESSION,
    terminal_reason: 'completed',
  });

  it.effect('persists a todo_list from inline Claude task-tool frames', () =>
    Effect.gen(function* () {
      let sequence = 700;
      const nextUuid = () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`;
      const prompt = 'Track a synthetic task.';
      const transcript = yield* ClaudeOrchestratorReplayHarness.decodeTranscript({
        provider: 'claudeAgent',
        protocol: 'claude-agent-sdk.query',
        version: '1',
        scenario: 'claude_task_tools_inline',
        metadata: { nativeSessionId: NATIVE_SESSION },
        entries: [
          {
            type: 'expect_outbound',
            frame: {
              type: 'query.open',
              options: {
                model: 'claude-sonnet-4-6',
                tools: { type: 'preset', preset: 'claude_code' },
                permissionMode: 'bypassPermissions',
                allowDangerouslySkipPermissions: true,
                settings: { showThinkingSummaries: true },
                sessionId: NATIVE_SESSION,
              },
            },
          },
          {
            type: 'expect_outbound',
            frame: {
              type: 'prompt.offer',
              message: {
                type: 'user',
                message: { role: 'user', content: prompt },
                parent_tool_use_id: null,
              },
            },
          },
          ...[
            ...taskToolFrames(
              {
                name: 'TaskCreate',
                input: { subject: 'Requested Inspect', description: 'Work on Inspect.' },
                output: { task: { id: '1', subject: 'Inspect' } },
              },
              nextUuid,
            ),
            ...taskToolFrames(
              {
                name: 'TaskUpdate',
                input: { taskId: '1', status: 'in_progress' },
                output: { success: true, taskId: '1', updatedFields: ['status'] },
              },
              nextUuid,
            ),
            resultFrame(nextUuid(), 'Task recorded.'),
          ].map((frame) => ({ type: 'emit_inbound' as const, frame })),
        ],
      } satisfies ProviderReplayTranscript);
      const materialized = yield* materializeFixtureInput({
        scenario: transcript.scenario,
        fixtureInput: { steps: [{ type: 'message', text: prompt }] },
        driver: ProviderDriverKind.make('claudeAgent'),
        modelSelection: CLAUDE_MODEL_SELECTION,
      }).pipe(Effect.provide(IdAllocator.layer), provideDeterministicTestRuntime);
      const scenario = { name: transcript.scenario, transcript, ...materialized };
      yield* Effect.gen(function* () {
        const result = yield* runOrchestratorV2Scenario(scenario);
        assertBaseProjection({ result, transcript, runCount: 1, runStatuses: ['completed'] });
        const projection = projectionFor(result, transcript.scenario);
        assertSemanticProjectionIntegrity(projection);
        const plans = projection.plans.filter((plan) => plan.kind === 'todo_list');
        assert.lengthOf(plans, 1);
        assert.deepEqual(
          plans[0]?.steps.map(({ id, text, status }) => ({ id, text, status })),
          [{ id: 'task-1', text: 'Inspect', status: 'running' }],
        );
        assert.lengthOf(
          projection.turnItems.filter((item) => item.type === 'todo_list'),
          1,
        );
      }).pipe(
        Effect.provide(layerProviderReplay(scenario, ClaudeOrchestratorReplayHarness)),
        provideDeterministicTestRuntime,
        Effect.scoped,
      );
    }),
  );
});
