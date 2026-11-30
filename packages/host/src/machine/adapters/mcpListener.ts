/**
 * The machine host's MCP port (42.47, CON-215): Consola's MCP server for its sessions' CLIs, on
 * `127.0.0.1` and a port the system picks, beside the Unix socket desktop main talks to. A CLI's
 * MCP connection is HTTP to an address (Claude's and Codex's both), never a Unix socket, so this
 * is the one port the machine host opens, and it serves `/mcp` alone: every other path, the RPC
 * socket included, is refused (`404`, and a socket upgraded and closed with `4401`), and no call
 * before the socket is answered (`httpSession: null`).
 *
 * Any program or page on the Mac can reach a loopback port, so `/mcp` admits only a thread's bearer
 * token, refuses anything a browser sends (an `Origin`) or that names another `Host` than
 * `127.0.0.1:<port>` (a name rebound to loopback), answers no CORS, and lets a thread have
 * `MCP_IN_FLIGHT_PER_THREAD` requests in flight (`adapters/mcpHttp.ts`). The token goes to its CLI
 * over a channel no other account on the Mac can read, never a command line, which `ps` shows
 * every account: Claude's over its stdin (the `mcp_set_servers` control request; t3's query runner
 * keeps `mcpServers` out of the SDK's `--mcp-config`), Codex's in `thread/start` and an ACP agent's
 * in `session/new` (both over stdin), OpenCode's through its loopback API (`mcp.add`), and Pi's in
 * its environment (`ps` shows no other account's). What a token reaches is its own session's:
 * Consola's app tools, which read its checkout and change nothing.
 */
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import { MCP_PATH, serveMcp } from '../../adapters/mcpHttp.ts';
import { listenHost } from '../../adapters/rpcServer.ts';
import type { HostAccess, HostListenError, HostListening } from '../../adapters/rpcServer.ts';
import type { McpToolServer } from '../../runtime/consolaMcp.ts';

/** The one address it listens on: loopback, never a name, never every interface. */
export const MACHINE_MCP_HOST = '127.0.0.1';

const MCP_ONLY_AUTH: HostAccess['auth'] = {
  policy: 'desktop-managed-local',
  bootstrapMethods: [],
  sessionMethods: [],
  sessionCookieName: 't3_session',
};

/** Listens for `/mcp` on loopback in the caller's scope; closing it stops the server. */
export const listenMachineMcp = (
  server: McpToolServer,
): Effect.Effect<HostListening, HostListenError, Scope.Scope> => {
  const access: HostAccess = {
    auth: MCP_ONLY_AUTH,
    verify: () => Effect.fail({ missing: true }),
    issueTicket: () => Effect.die(new Error('The MCP port issues no tickets.')),
    admitSocket: () =>
      Effect.succeed({ admitted: false, reason: 'This port serves no conversation.' }),
    redactedUrlParams: [],
    route: (url) => (url.pathname === MCP_PATH ? serveMcp(server) : null),
  };
  return listenHost({
    address: { host: MACHINE_MCP_HOST, port: 0 },
    access,
    httpSession: null,
  });
};
