/**
 * The MCP server names that are Consola's own, in one list every side shares: the cloud app (a
 * connection may not take one), this protocol's reader (a run's server may not have one), the
 * session host (a relay server never replaces its own), and the harness adapters, which take the
 * name they register Consola's server under from here (`@consola/conversation` re-exports it, as
 * the harnesses may import no other workspace package). A server of such a name would take the
 * place of Consola's own in an agent's CLI, or have its tools shown as Consola's.
 */

/**
 * The name every harness gives Consola's own MCP server in its CLI: t3's (`t3-code`), which
 * models are taught and threads store in their tool rows (root `AGENTS.md`, "Their names are
 * Consola's").
 */
export const CONSOLA_MCP_SERVER = 't3-code';

/** Codex's second name for it, for the tools it must call directly, never from Code Mode. */
export const CONSOLA_MCP_DIRECT_SERVER = 't3-code-direct';

/**
 * The names that are Consola's own, exactly: its product's, its server's, and the spelling of it
 * without a dash, which the tool rows read as Consola's too.
 */
export const OWN_SERVER_NAMES: readonly string[] = ['consola', CONSOLA_MCP_SERVER, 't3code'];

/** Every name that starts with one of these is Consola's own too: `t3-code-direct`, and any later. */
export const OWN_SERVER_PREFIXES: readonly string[] = ['consola-', `${CONSOLA_MCP_SERVER}-`];

/** Whether `name` is one of Consola's own server names (`OWN_SERVER_NAMES`, `OWN_SERVER_PREFIXES`). */
export function isOwnServerName(name: string): boolean {
  return (
    OWN_SERVER_NAMES.includes(name) || OWN_SERVER_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}
