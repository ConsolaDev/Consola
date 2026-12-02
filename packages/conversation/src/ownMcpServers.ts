/**
 * Consola's own MCP server names, `@consola/runner-protocol`'s one list, for the harnesses, which
 * may import no workspace package but this one: each registers Consola's server under
 * `CONSOLA_MCP_SERVER` (Codex's direct tools under `CONSOLA_MCP_DIRECT_SERVER`), and a server of
 * any other name `isOwnServerName` reserves is never one a connection or a run may have.
 */
export {
  CONSOLA_MCP_DIRECT_SERVER,
  CONSOLA_MCP_SERVER,
  isOwnServerName,
  OWN_SERVER_NAMES,
  OWN_SERVER_PREFIXES,
} from '@consola/runner-protocol';
