/**
 * t3's server wire beyond the thread, which a host serves its clients with: the RPC group t3's
 * client speaks to a server (`WsRpcGroup`, every method of t3's server, the thread's among them)
 * and its method names, the server config and its stream events, the environment and auth
 * descriptors, the HTTP routes' contract (`EnvironmentHttpApi`, which a host's tests call its
 * routes through) and the answers of t3's auth routes, the client capabilities a socket's URL
 * carries, and the terminal's refusal a host without terminals answers with. The thread's own wire
 * is `@consola/conversation`'s; this is the rest of t3's server's, which no conversation package
 * keeps.
 *
 * They are still t3's `contracts`' own, which the orchestration imports until 42.54 (CON-222) cuts
 * what the fork leaves behind (`AGENTS.md`, "What it cut, and what is left for 42.54"). A host
 * names them here, never `@t3tools/contracts`, so that cut moves what is behind this module and
 * changes no host.
 */
export {
  AuthSessionState,
  AuthWebSocketTicketResult,
  authScopeResponse,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  EnvironmentAuthInvalidError,
  EnvironmentHttpApi,
  EnvironmentResourceNotFoundError,
  ExecutionEnvironmentDescriptor,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  ServerAuthDescriptor,
  ServerConfig,
  ServerConfigStreamEvent,
  serverProviderDeltas,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  TerminalNotRunningError,
  WS_METHODS,
  WsRpcGroup,
} from './contracts/index.ts';
