/**
 * t3's server wire beyond the thread, which a host serves its clients with: the RPC group t3's
 * client speaks to a server (`WsRpcGroup`, every method of t3's server, the thread's among them)
 * and its method names, the server config and its stream events, a workspace search's refusal
 * (`ProjectSearchEntriesError`, which `projects.searchEntries` fails with), the environment and auth
 * descriptors, the HTTP routes' contract (`EnvironmentHttpApi`, which a host's tests call its
 * routes through) and the socket ticket's answer, the client capabilities a socket's URL carries,
 * and the terminal's refusal a host without terminals answers with. The thread's own wire is
 * `@consola/conversation`'s; this is the rest of t3's server's, which no conversation package
 * keeps.
 *
 * They are t3's `contracts`' own, which the orchestration holds what it uses of since 42.54
 * (CON-222, `src/contracts/`). A host names them here, never a path inside `contracts/`.
 */
export {
  AuthWebSocketTicketResult,
  CLIENT_CAPABILITIES_QUERY_PARAM,
  EnvironmentAuthInvalidError,
  EnvironmentHttpApi,
  ExecutionEnvironmentDescriptor,
  HTTP_USAGE_LIMIT_SOURCES_CAPABILITY,
  ProjectSearchEntriesError,
  ServerAuthDescriptor,
  ServerConfig,
  ServerConfigStreamEvent,
  serverProviderDeltas,
  SETTINGS_SECRET_REFERENCES_CAPABILITY,
  TerminalNotRunningError,
  WS_METHODS,
  WsRpcGroup,
} from './contracts/index.ts';
