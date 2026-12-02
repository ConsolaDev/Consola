// @effect-diagnostics nodeBuiltinImport:off - Tokens are random bytes, compared by their hashes in constant time.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { EnvironmentId } from '@consola/conversation';
import type { ThreadId } from '@consola/conversation';
import * as McpProviderSessions from '@consola/harness-core/server/McpProviderSessions';
import type { McpExtraServer } from '@consola/harness-core/server/mcpSession';
import * as Clock from 'effect/Clock';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import type * as McpInvocationContext from '@consola/orchestration/mcp/McpInvocationContext.ts';
import * as McpSessionRegistry from '@consola/orchestration/mcp/McpSessionRegistry.ts';
import {
  CONSOLA_APP_RESOURCES,
  CONSOLA_APP_TOOLS,
  isConsolaAppTool,
  readConsolaAppResource,
  SHOW_CHANGES_TOOL,
  showChangesAnswer,
  writeArtifactAnswer,
} from '../core/consolaApps.ts';
import { toolError } from '../core/mcpProtocol.ts';
import type {
  ResourceContents,
  ResourceListing,
  ToolAnswer,
  ToolListing,
} from '../core/mcpProtocol.ts';
import { readCheckoutChanges } from './checkoutChanges.ts';

/** The path the host serves Consola's MCP server at, on a port of its own (`adapters/mcpHttp.ts`). */
export const MCP_PATH = '/mcp';

/**
 * The capability an interactive session's credential says it serves: Consola's own app tools
 * (`core/consolaApps.ts`) and nothing of t3's orchestration, so no adapter adds t3's orchestration
 * instructions for tools this server does not have: each adds them only where harness-core's
 * `servesOrchestration` finds `orchestration`.
 */
export const CONSOLA_APPS_CAPABILITY = 'consola-apps';
/** An agent run's: its tools (`delegate_task`, ...) and Consola's app tools. */
export const AGENT_RUN_CAPABILITIES: ReadonlySet<string> = new Set([
  'orchestration',
  CONSOLA_APPS_CAPABILITY,
]);
/** Every other session's. */
export const SESSION_CAPABILITIES: ReadonlySet<string> = new Set([CONSOLA_APPS_CAPABILITY]);

/**
 * A program's MCP credentials (t3's `McpSessionRegistry`, standing in for t3's own, which needs
 * t3's HTTP server): every provider session of the composition's threads gets Consola's server as
 * t3's `t3-code` MCP server, at `http://127.0.0.1:<port>/mcp` with a bearer token of its own, and
 * the `/mcp` endpoint learns from a token which thread is calling. Tokens live in memory only, are
 * never logged, and are compared by their SHA-256 in constant time. The session host serves it on
 * its own port (an agent run's tools beside Consola's apps); the machine host on a loopback port
 * of its own (`machine/bin.ts`).
 */
export type ConsolaMcp = {
  /** t3's `McpSessionRegistry` and its real `McpProviderSessions`, for the orchestration. */
  readonly layer: Layer.Layer<
    McpSessionRegistry.McpSessionRegistry | McpProviderSessions.McpProviderSessions
  >;
  /** The port `/mcp` is served on, once the host listens: every credential waits for it. */
  readonly setPort: (port: number) => Effect.Effect<void>;
  /** The thread a bearer token was issued to, or null for none (no token, or a wrong one). */
  readonly threadForToken: (token: string) => ThreadId | null;
  /** The `Host` a request must name (`127.0.0.1:<port>`, as the endpoint was issued), once known. */
  readonly expectedHost: () => string | null;
};

/**
 * What `/mcp` serves (`adapters/mcpHttp.ts`): its tools and documents, who is calling, and each
 * call's answer, for the calling thread.
 */
export interface McpToolServer {
  readonly tools: readonly ToolListing[];
  readonly resources: readonly ResourceListing[];
  readonly readResource: (uri: string) => ResourceContents | null;
  readonly threadForToken: (token: string) => ThreadId | null;
  readonly expectedHost: () => string | null;
  readonly callTool: (caller: ThreadId, name: string, args: unknown) => Effect.Effect<ToolAnswer>;
}

type Credential = {
  readonly tokenHash: Buffer;
  readonly scope: McpInvocationContext.McpThreadInvocationScope;
};

/**
 * How long a credential waits for the port `/mcp` is served on. A host sets it as it listens,
 * within moments of opening its sessions; one that never does (a test that opens a session and
 * serves nothing) fails the provider session in words rather than hanging it.
 */
export const PORT_WAIT = Duration.seconds(30);
const PORT_WAIT_WORDS = '30 seconds';

const hashOf = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

/**
 * The MCP servers a program's threads are given beside Consola's own: a cloud agent run's, each
 * agent's own through the relay (`session/runtime/agentRunSession.ts`). Each credential carries
 * the servers of its thread, read as it is issued, and says the thread's CLI loads no other
 * server (`onlyTheseServers`: no `.mcp.json`, user config or account connector), on every turn.
 */
export type ThreadServers = {
  readonly serversOf: (threadId: ThreadId) => Readonly<Record<string, McpExtraServer>>;
};

/**
 * Consola's MCP credentials, each saying it serves `capabilities` (`AGENT_RUN_CAPABILITIES`, ...),
 * and, with `threadServers`, carrying each thread's other servers and nothing else to load.
 */
export const makeConsolaMcp = Effect.fn('makeConsolaMcp')(function* (
  capabilities: ReadonlySet<string>,
  threadServers?: ThreadServers,
) {
  const port = yield* Deferred.make<number>();
  const environmentId = EnvironmentId.make('environment:consola-host');
  let credentials: readonly Credential[] = [];
  const revokeWhere = (drop: (credential: Credential) => boolean) =>
    Effect.sync(() => {
      credentials = credentials.filter((credential) => !drop(credential));
    });

  const threadForToken = (token: string): ThreadId | null => {
    if (token === '') return null;
    const presented = hashOf(token);
    let found: ThreadId | null = null;
    // Every credential is compared, so the time says nothing of which one matched.
    for (const credential of credentials) {
      if (timingSafeEqual(presented, credential.tokenHash)) {
        found = credential.scope.thread.threadId;
      }
    }
    return found;
  };

  const registry = McpSessionRegistry.McpSessionRegistry.of({
    issue: Effect.fn('ConsolaMcp.issue')(function* (request) {
      const listening = yield* Deferred.await(port).pipe(
        Effect.timeoutOrElse({
          duration: PORT_WAIT,
          orElse: () =>
            Effect.die(
              new Error(
                `Consola's MCP server has no port ${PORT_WAIT_WORDS} after a session asked for its credentials: the host never listened for /mcp (setPort was not called).`,
              ),
            ),
        }),
      );
      const token = randomBytes(32).toString('base64url');
      const providerSessionId = randomUUID();
      // What was asked, so t3's check of a live credential (`ProviderSessionManager`) finds it
      // unchanged and keeps it, rather than revoking a token a running CLI still holds.
      const asked = new Set<McpInvocationContext.McpCapability>([
        ...(capabilities as ReadonlySet<McpInvocationContext.McpCapability>),
        ...(request.capabilities ?? []),
      ]);
      const scope: McpInvocationContext.McpThreadInvocationScope = {
        environmentId,
        requestNamespace: providerSessionId,
        thread: {
          threadId: request.threadId,
          providerSessionId,
          providerInstanceId: request.providerInstanceId,
          subagent: request.subagent === true,
        },
        client: undefined,
        capabilities: asked,
        issuedAt: yield* Clock.currentTimeMillis,
      };
      credentials = [...credentials, { tokenHash: hashOf(token), scope }];
      return {
        config: {
          environmentId,
          threadId: request.threadId,
          providerSessionId,
          providerInstanceId: request.providerInstanceId,
          endpoint: `http://127.0.0.1:${listening}${MCP_PATH}`,
          authorizationHeader: `Bearer ${token}`,
          browserToolsAvailable: false,
          capabilities,
          ...(threadServers === undefined
            ? {}
            : { servers: threadServers.serversOf(request.threadId), onlyTheseServers: true }),
        },
      };
    }),
    resolve: Effect.fn('ConsolaMcp.resolve')((token) => {
      if (token === '') return Effect.undefined;
      const presented = hashOf(token);
      let scope: McpInvocationContext.McpThreadInvocationScope | undefined;
      for (const credential of credentials) {
        if (timingSafeEqual(presented, credential.tokenHash)) scope = credential.scope;
      }
      return Effect.succeed(scope);
    }),
    touch: Effect.fn('ConsolaMcp.touch')(() => Effect.void),
    revokeProviderSession: Effect.fn('ConsolaMcp.revokeProviderSession')((providerSessionId) =>
      revokeWhere((credential) => credential.scope.thread.providerSessionId === providerSessionId),
    ),
    revokeThread: Effect.fn('ConsolaMcp.revokeThread')((threadId) =>
      revokeWhere((credential) => credential.scope.thread.threadId === threadId),
    ),
    revokeAll: revokeWhere(() => true),
  });

  let listeningPort: number | null = null;
  const mcp: ConsolaMcp = {
    layer: Layer.merge(
      Layer.succeed(McpSessionRegistry.McpSessionRegistry, registry),
      McpProviderSessions.layer,
    ),
    setPort: (listening) =>
      Effect.sync(() => {
        listeningPort = listening;
      }).pipe(Effect.andThen(Deferred.succeed(port, listening)), Effect.asVoid),
    threadForToken,
    expectedHost: () => (listeningPort === null ? null : `127.0.0.1:${listeningPort}`),
  };
  return mcp;
});

/**
 * The tools a program adds beside Consola's apps (an agent run's: `delegate_task`, ...), answered
 * by the program.
 */
export type ExtraTools = {
  readonly tools: readonly ToolListing[];
  readonly callTool: (caller: ThreadId, name: string, args: unknown) => Effect.Effect<ToolAnswer>;
};

/**
 * Consola's own app tools answered for the calling thread: `consola_show_changes` reads the
 * checkout of the thread's session (`folderOf`: its folder, or null for a thread no session of the
 * program's is on), `consola_write_artifact` answers from its arguments alone. `extra`'s tools are
 * listed after them and answered by the program.
 */
export const consolaToolServer = (options: {
  readonly mcp: Pick<ConsolaMcp, 'threadForToken' | 'expectedHost'>;
  readonly folderOf: (threadId: ThreadId) => string | null;
  readonly extra?: ExtraTools;
}): McpToolServer => ({
  tools: [...CONSOLA_APP_TOOLS, ...(options.extra?.tools ?? [])],
  resources: CONSOLA_APP_RESOURCES,
  readResource: readConsolaAppResource,
  threadForToken: options.mcp.threadForToken,
  expectedHost: options.mcp.expectedHost,
  callTool: (caller, name, args) => {
    if (!isConsolaAppTool(name)) {
      return options.extra === undefined
        ? Effect.succeed(
            toolError(
              `There is no tool ${name.slice(0, 64)} here. The tools are: ${CONSOLA_APP_TOOLS.map((tool) => tool.name).join(', ')}.`,
            ),
          )
        : options.extra.callTool(caller, name, args);
    }
    if (name !== SHOW_CHANGES_TOOL) return Effect.succeed(writeArtifactAnswer(args));
    const folder = options.folderOf(caller);
    if (folder === null) {
      return Effect.succeed(toolError('This conversation has no checkout to show the changes of.'));
    }
    return readCheckoutChanges(folder).pipe(
      Effect.map((read) => (read.ok ? showChangesAnswer(read.changes) : toolError(read.reason))),
    );
  },
});
