import type { ProviderInteractionMode } from '@consola/conversation';
import { servesOrchestration } from '@consola/harness-core/server/mcpSession';
import type {
  McpProviderSessionConfig,
  McpToolExposureMode,
} from '@consola/harness-core/server/mcpSession';
import type { ConsolaAcpInstructionState } from '@consola/harness-core/server/orchestrationInstructions';

/**
 * What an ACP prompt's instructions may say of Consola's MCP server. t3's (the browser's, the
 * orchestration's, the deferred proxy's, `t3_feedback`) go only to a session whose server serves
 * t3's tools: t3's own or an agent run's, never one of Consola's apps alone.
 */
export function acpConsolaInstructionState(input: {
  readonly interactionMode: ProviderInteractionMode;
  readonly mcpSession: Pick<McpProviderSessionConfig, 'capabilities'> | undefined;
  readonly toolExposure: McpToolExposureMode | undefined;
}): ConsolaAcpInstructionState {
  return {
    interactionMode: input.interactionMode,
    hasConsolaMcp: servesOrchestration(input.mcpSession),
    hasDeviceTools: input.mcpSession?.capabilities?.has('device') === true,
    ...(input.toolExposure === undefined ? {} : { toolExposure: input.toolExposure }),
  };
}
