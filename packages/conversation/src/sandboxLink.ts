/**
 * Consola's sandbox link tool (42.49, CON-217), as the conversation names it: the tool the agent
 * calls on Consola's own MCP server for a link to a server it runs in a cloud session's sandbox,
 * and how a view finds that tool's row. The host lists the tool by this name; the view draws Consola's
 * own card in its row's place, from what the cloud app says of the session's links, never from what
 * the row says beyond the port (an agent can write any row).
 */

/** The MCP server Consola's tools are served as, to Claude and Codex (t3's name, kept). */
export const CONSOLA_MCP_SERVER = 't3-code';

/** The tool's name on that server. */
export const SANDBOX_LINK_TOOL = 'consola_sandbox_link';

/**
 * The names a row of the tool carries, as each harness writes a server's tool: Claude's
 * `mcp__<server>__<tool>` and Codex's `<server>.<tool>`, Codex's direct server's included.
 */
const SANDBOX_LINK_TOOL_NAMES: ReadonlySet<string> = new Set([
  `mcp__${CONSOLA_MCP_SERVER}__${SANDBOX_LINK_TOOL}`,
  `${CONSOLA_MCP_SERVER}.${SANDBOX_LINK_TOOL}`,
  `${CONSOLA_MCP_SERVER}-direct.${SANDBOX_LINK_TOOL}`,
]);

/** A port the tool takes: a whole number from 1 to 65535. */
const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535;

/**
 * The port a tool row asked a link for, when the row is Consola's sandbox link tool and its input
 * names a port; null for any other row. Only the port is read: which link it is, who may open it
 * and when it ends are the cloud app's to say.
 */
export function sandboxLinkPortOf(item: {
  readonly toolName: string | null | undefined;
  readonly input?: unknown;
}): number | null {
  if (typeof item.toolName !== 'string' || !SANDBOX_LINK_TOOL_NAMES.has(item.toolName)) return null;
  const input = item.input;
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const port = (input as { readonly port?: unknown }).port;
  return isPort(port) ? port : null;
}
