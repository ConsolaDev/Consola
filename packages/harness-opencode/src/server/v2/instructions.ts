import type { AgentFeedbackMode } from '@consola/harness-core';
import { servesOrchestration } from '@consola/harness-core/server/mcpSession';
import type { McpProviderSessionConfig } from '@consola/harness-core/server/mcpSession';
import { consolaOrchestrationSystemPrompt } from '@consola/harness-core/server/orchestrationInstructions';
import type { ProviderAdapterV2RuntimePolicy } from '@consola/harness-core/server/ProviderAdapter';
import { buildRuntimeInstructions } from '@consola/harness-core/server/runtimeInstructions';

/**
 * The instructions an OpenCode session is given. Those naming t3's tools (the orchestration's,
 * `t3_background_wait`, `t3_feedback`) go only to a session whose server serves them: one added
 * to OpenCode (`mcpAvailable`) that is t3's own or an agent run's, never one of Consola's apps
 * alone.
 */
export function openCodeInstructions(input: {
  readonly mcpAvailable: boolean;
  readonly mcpSession: Pick<McpProviderSessionConfig, 'capabilities'> | undefined;
  readonly agentFeedback: AgentFeedbackMode | undefined;
  readonly model: string;
  readonly runtimePolicy: Pick<ProviderAdapterV2RuntimePolicy, 'cwd' | 'workspace'>;
}): string {
  const t3Tools = input.mcpAvailable && servesOrchestration(input.mcpSession);
  return [
    buildRuntimeInstructions({
      agentFeedback: t3Tools ? (input.agentFeedback ?? 'off') : 'off',
      harness: 'OpenCode',
      model: input.model,
      runtimePolicy: input.runtimePolicy,
    }),
    consolaOrchestrationSystemPrompt(
      t3Tools,
      input.mcpSession?.capabilities?.has('device') === true,
    ),
    t3Tools
      ? 'To wait for a background shell you started (tests, a build), call `t3_background_wait` with its shell ID before you end your turn. Do not mark work you leave running, or PRs.'
      : undefined,
  ]
    .filter((part) => part !== undefined && part.length > 0)
    .join('\n\n');
}
