import type { EnvironmentId, ProviderInstanceId, ThreadId } from '@consola/conversation';
import type * as Effect from 'effect/Effect';

/**
 * Sent by MCP clients that cannot defer tools themselves. `"deferred"` lists a core set plus
 * `tool_search` (for clients that reload on `notifications/tools/list_changed`); `"deferred-proxy"`
 * keeps a fixed core set plus `tool_search` (with schemas) and `tool_call` (for clients that
 * freeze their toolbox per turn).
 */
export const MCP_TOOL_EXPOSURE_HEADER = 'consola-tool-exposure';

export type McpToolExposureMode = 'deferred' | 'deferred-proxy';

/** The tool a deferring client searches T3's tools with, in either mode. */
export const TOOL_SEARCH = 'tool_search';
/** The tool a `"deferred-proxy"` client calls one of T3's tools through, by its name. */
export const TOOL_CALL = 'tool_call';

export function parseMcpToolExposureMode(
  value: string | undefined,
): McpToolExposureMode | undefined {
  const trimmed = value?.trim();
  return trimmed === 'deferred' || trimmed === 'deferred-proxy' ? trimmed : undefined;
}

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  readonly capabilities?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
}

/**
 * Whether a session's MCP server serves t3's orchestration tools (`delegate_task`,
 * `t3_background_wait`, `link_pull_request`, ...), so instructions that name them may be given.
 * t3's own server states no capabilities and serves them all. Consola's states what it serves,
 * and only an agent run's says `orchestration`: every other session's serves Consola's apps alone.
 */
export function servesOrchestration(
  config: Pick<McpProviderSessionConfig, 'capabilities'> | undefined,
): boolean {
  if (config === undefined) return false;
  return config.capabilities === undefined || config.capabilities.has('orchestration');
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, 'agentDeviceEnvironment'> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ':';
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
