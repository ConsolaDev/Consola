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

/**
 * An MCP server beside Consola's own that a thread's CLI is given, reached over HTTP: a cloud
 * agent run's server, through the relay. `headers` hold a credential (the run's token), so they
 * are never logged, put on a command line or in an environment.
 */
export interface McpExtraServer {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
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
  /**
   * The MCP servers the thread's CLI is given beside Consola's own, by the name its tools are
   * called under (never one of Consola's own: `@consola/conversation`'s `isOwnServerName`).
   */
  readonly servers?: Readonly<Record<string, McpExtraServer>>;
  /**
   * The thread's CLI loads no MCP server but Consola's own and `servers`: none from a project's
   * `.mcp.json`, a user's config or the account's connectors. A cloud agent run's threads, every
   * turn.
   */
  readonly onlyTheseServers?: boolean;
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
