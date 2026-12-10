import { TerminalNotRunningError } from '@consola/orchestration/serverWire.ts';
import { EnvironmentId } from '@consola/conversation';
import * as McpProviderSessions from '@consola/harness-core/server/McpProviderSessions';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as PubSub from 'effect/PubSub';
import * as Ref from 'effect/Ref';
import * as Stream from 'effect/Stream';
import * as ServerSecretStore from '@consola/orchestration/auth/ServerSecretStore.ts';
import * as McpSessionRegistry from '@consola/orchestration/mcp/McpSessionRegistry.ts';
import * as ProjectEnrichmentService from '@consola/orchestration/project/ProjectEnrichmentService.ts';
import * as RepositoryIdentityResolver from '@consola/orchestration/project/RepositoryIdentityResolver.ts';
import * as ServerLifecycleEvents from '@consola/orchestration/serverLifecycleEvents.ts';
import * as TerminalManager from '@consola/orchestration/terminal/Manager.ts';

/**
 * The services of t3's server that need what only its HTTP server or its own login store
 * provides, standing in for them in a host. Each is the smallest version that keeps the
 * services built on it working; `packages/host/AGENTS.md` lists why each exists.
 */

const NEVER_STORED = 'The Consola host never stores credentials; a CLI keeps its own login.';

/**
 * t3's server secret store keeps logins and API keys on disk (`secretsDir`). The host keeps none:
 * reading a secret finds nothing, and writing or creating one fails. Removing one succeeds, as
 * there is none to keep: every t3 settings write removes the secrets its empty fields name, so a
 * refused removal would refuse every settings write (the host's title model, `threadRuntime.ts`).
 * The random values t3 makes for itself (`getOrCreateRandom`: an environment id, a signing key)
 * live in memory only, and a removal drops one there.
 */
export const layerSecretStore = Layer.effect(
  ServerSecretStore.ServerSecretStore,
  Effect.gen(function* () {
    const random = yield* SecureRandom.SecureRandom;
    const generated = yield* Ref.make(new Map<string, Uint8Array>());
    const refuse = (resource: string) =>
      new ServerSecretStore.SecretStorePersistError({ resource, cause: NEVER_STORED });
    return ServerSecretStore.ServerSecretStore.of({
      get: Effect.fn('HostSecretStore.get')((name) =>
        Ref.get(generated).pipe(Effect.map((values) => Option.fromUndefinedOr(values.get(name)))),
      ),
      set: Effect.fn('HostSecretStore.set')((name) => Effect.fail(refuse(name))),
      create: Effect.fn('HostSecretStore.create')((name) => Effect.fail(refuse(name))),
      remove: Effect.fn('HostSecretStore.remove')((name) =>
        Ref.update(generated, (values) => {
          const next = new Map(values);
          next.delete(name);
          return next;
        }),
      ),
      getOrCreateRandom: Effect.fn('HostSecretStore.getOrCreateRandom')(function* (name, bytes) {
        const existing = (yield* Ref.get(generated)).get(name);
        if (existing !== undefined) return existing;
        const value = yield* random.randomBytes(bytes);
        yield* Ref.update(generated, (values) => new Map(values).set(name, value));
        return value;
      }),
    });
  }),
);

/**
 * t3 gives each provider session an MCP server of its own tools, served by its HTTP server
 * (`McpHttpServer`, `McpSessionRegistry.layer` needs `HttpServer`). The host has no such server,
 * so it issues credentials nothing reads and records no provider MCP session: an adapter finds
 * none, and starts its CLI without t3's MCP server.
 */
export const layerMcp = Layer.mergeAll(
  Layer.succeed(
    McpSessionRegistry.McpSessionRegistry,
    McpSessionRegistry.McpSessionRegistry.of({
      issue: Effect.fn('HostMcpSessionRegistry.issue')(({ threadId, providerInstanceId }) =>
        Effect.succeed({
          config: {
            environmentId: EnvironmentId.make('environment:consola-host'),
            threadId,
            providerSessionId: `consola-host:${threadId}`,
            providerInstanceId,
            endpoint: 'about:blank',
            authorizationHeader: '',
            browserToolsAvailable: false,
          },
        }),
      ),
      resolve: Effect.fn('HostMcpSessionRegistry.resolve')(() => Effect.undefined),
      touch: Effect.fn('HostMcpSessionRegistry.touch')(() => Effect.void),
      revokeProviderSession: Effect.fn('HostMcpSessionRegistry.revokeProviderSession')(
        () => Effect.void,
      ),
      revokeThread: Effect.fn('HostMcpSessionRegistry.revokeThread')(() => Effect.void),
      revokeAll: Effect.void,
    }),
  ),
  Layer.effect(
    McpProviderSessions.McpProviderSessions,
    Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      return McpProviderSessions.McpProviderSessions.of({
        ...sessions,
        set: Effect.fn('HostMcpProviderSessions.set')(() => Effect.void),
        read: Effect.fn('HostMcpProviderSessions.read')(() => Effect.undefined),
      });
    }),
  ).pipe(Layer.provide(McpProviderSessions.layer)),
);

const notRunning = (input: { readonly threadId: string; readonly terminalId?: string }) =>
  new TerminalNotRunningError({ threadId: input.threadId, terminalId: input.terminalId ?? '' });

/**
 * t3's terminals are PTYs (`node-pty`), which the host does not carry: its CLI runs through the
 * provider adapter, never in a terminal, and it runs no project setup script (its project has
 * none). Opening, reading or writing a terminal fails as one that is not running; nothing ever
 * runs, so closing and subscribing do nothing.
 */
export const layerTerminals = Layer.succeed(
  TerminalManager.TerminalManager,
  TerminalManager.TerminalManager.of({
    open: Effect.fn('HostTerminals.open')((input) => Effect.fail(notRunning(input))),
    getShell: Effect.fn('HostTerminals.getShell')((input) => Effect.fail(notRunning(input))),
    attachStream: Effect.fn('HostTerminals.attachStream')((input) =>
      Effect.fail(notRunning(input)),
    ),
    attachOutputStream: (input) => Stream.fail(notRunning(input)),
    observeStream: Effect.fn('HostTerminals.observeStream')((input) =>
      Effect.fail(notRunning(input)),
    ),
    resyncStream: Effect.fn('HostTerminals.resyncStream')((input) =>
      Effect.fail(notRunning(input)),
    ),
    write: Effect.fn('HostTerminals.write')((input) => Effect.fail(notRunning(input))),
    resize: Effect.fn('HostTerminals.resize')((input) => Effect.fail(notRunning(input))),
    clear: Effect.fn('HostTerminals.clear')((input) => Effect.fail(notRunning(input))),
    close: Effect.fn('HostTerminals.close')(() => Effect.void),
    closeOnSettle: Effect.fn('HostTerminals.closeOnSettle')(() => Effect.void),
    closeIdle: Effect.fn('HostTerminals.closeIdle')(() => Effect.void),
    hasActiveSubprocess: Effect.fn('HostTerminals.hasActiveSubprocess')(() =>
      Effect.succeed(false),
    ),
    subscribe: Effect.fn('HostTerminals.subscribe')(() => Effect.succeed(() => {})),
    subscribeMetadata: Effect.fn('HostTerminals.subscribeMetadata')(() => Effect.succeed(() => {})),
  }),
);

const EMPTY_ENRICHMENT: ProjectEnrichmentService.ProjectEnrichment = {
  repositoryIdentity: null,
  faviconPath: null,
  repositoryIdentityResolved: false,
};

/**
 * t3's project enrichment forks background workers to resolve repository identities (spawning
 * git) and project favicons for the sidebar. The host advertises `repositoryIdentity: false` and
 * serves neither, so it skips the workers and answers empty enrichment immediately.
 */
export const layerNoProjectEnrichment = Layer.mergeAll(
  Layer.effect(
    ProjectEnrichmentService.ProjectEnrichmentService,
    Effect.map(PubSub.unbounded<ProjectEnrichmentService.ProjectEnrichmentChange>(), (pubsub) =>
      ProjectEnrichmentService.ProjectEnrichmentService.of({
        peek: Effect.fn('HostProjectEnrichment.peek')(() => Effect.succeed(EMPTY_ENRICHMENT)),
        request: Effect.fn('HostProjectEnrichment.request')(() => Effect.void),
        getAvailable: Effect.fn('HostProjectEnrichment.getAvailable')(() =>
          Effect.succeed(EMPTY_ENRICHMENT),
        ),
        readRepositoryIdentity: Effect.fn('HostProjectEnrichment.readRepositoryIdentity')(() =>
          Effect.succeed(null),
        ),
        invalidate: Effect.fn('HostProjectEnrichment.invalidate')(() => Effect.void),
        refreshRepositoryIdentity: Effect.fn('HostProjectEnrichment.refreshRepositoryIdentity')(
          () => Effect.void,
        ),
        subscribeChanges: PubSub.subscribe(pubsub),
      }),
    ),
  ),
  Layer.succeed(
    RepositoryIdentityResolver.RepositoryIdentityResolver,
    RepositoryIdentityResolver.RepositoryIdentityResolver.of({
      resolve: Effect.fn('HostRepositoryIdentityResolver.resolve')(() => Effect.succeed(null)),
    }),
  ),
);

/**
 * Signals to `ProviderHostLive` when the host has finished booting and printed `ready`, so
 * background provider CLI probes wait until startup work is out of the way instead of contending
 * for CPU and I/O during `Layer.build` and session open.
 */
export const layerServerLifecycleEvents = (awaitReady: Effect.Effect<void>) =>
  Layer.succeed(
    ServerLifecycleEvents.ServerLifecycleEvents,
    ServerLifecycleEvents.ServerLifecycleEvents.of({
      publish: Effect.fn('HostServerLifecycleEvents.publish')((event) =>
        Effect.succeed({ ...event, sequence: 1 }),
      ),
      snapshot: Effect.succeed({ sequence: 0, events: [] }),
      stream: Stream.empty,
      awaitReady,
    }),
  );
