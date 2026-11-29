// @effect-diagnostics nodeBuiltinImport:off - The host's home is read from the OS once per build.
import { homedir } from 'node:os';
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as NodeServices from '@effect/platform-node/NodeServices';
import type { ProviderInstanceConfig, ProviderInstanceConfigMap } from '@consola/harness-core';
import * as AcpRegistrySupport from '@consola/harness-acp-registry/server/AcpRegistrySupport';
import { ClaudeAdapterV2 } from '@consola/harness-claude/server';
import type { AnyProviderDriver } from '@consola/harness-core/server/driver';
import * as ProviderContinuationRequests from '@consola/harness-core/server/ProviderContinuationRequests';
import * as ProviderEventLoggers from '@consola/harness-core/server/ProviderEventLoggers';
import * as ProviderLatestVersions from '@consola/harness-core/server/ProviderLatestVersions';
import * as OpenCodeRuntime from '@consola/harness-opencode/server/OpenCodeRuntime';
import * as OpenCodeServerLedger from '@consola/harness-opencode/server/OpenCodeServerLedger';
import * as OtelEnvironment from '@t3tools/shared/otelEnvironment';
import { DEFAULT_SIGNAL_EXPORT } from '@t3tools/shared/observability';
import * as FeatureFlags from '@t3tools/shared/FeatureFlags';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as Effect from 'effect/Effect';
import * as FetchHttpClient from 'effect/http/FetchHttpClient';
import * as Layer from 'effect/Layer';
import * as CheckpointStore from '@consola/orchestration/checkpointing/CheckpointStore.ts';
import * as ServerConfig from '@consola/orchestration/config.ts';
import * as BackgroundPolicy from '@consola/orchestration/background/BackgroundPolicy.ts';
import * as HostPowerMonitor from '@consola/orchestration/background/HostPowerMonitor.ts';
import * as ServerEnvironment from '@consola/orchestration/environment/ServerEnvironment.ts';
import * as GitManager from '@consola/orchestration/git/GitManager.ts';
import * as GitWorkflowService from '@consola/orchestration/git/GitWorkflowService.ts';
import { CodexAdapterV2 } from '@consola/harness-codex/server';
import * as EffectWorker from '@consola/orchestration/orchestration-v2/EffectWorker.ts';
import * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import * as ProjectionStore from '@consola/orchestration/orchestration-v2/ProjectionStore.ts';
import * as ProjectStore from '@consola/orchestration/orchestration-v2/ProjectStore.ts';
import * as ProviderContinuationService from '@consola/orchestration/orchestration-v2/ProviderContinuationService.ts';
import * as ProviderRuntimeRecoveryService from '@consola/orchestration/orchestration-v2/ProviderRuntimeRecoveryService.ts';
import * as ProviderSessionManager from '@consola/orchestration/orchestration-v2/ProviderSessionManager.ts';
import * as RuntimeLayer from '@consola/orchestration/orchestration-v2/runtimeLayer.ts';
import * as SqlitePersistence from '@consola/orchestration/persistence/Sqlite.ts';
import * as ManagedPolicy from '@consola/orchestration/policy/ManagedPolicy.ts';
import * as ManagedProviders from '@consola/orchestration/policy/managedProviders.ts';
import * as PortScanner from '@consola/orchestration/preview/PortScanner.ts';
import * as WorktreeSetupTracker from '@consola/orchestration/project/WorktreeSetupTracker.ts';
import { CodexInstallation } from '@consola/harness-codex/server';
import { CodexManagedTokenBroker } from '@consola/harness-codex/server';
import * as ModelManifest from '@consola/orchestration/provider/ModelManifest.ts';
import * as ProviderHostLive from '@consola/orchestration/provider/ProviderHostLive.ts';
import * as ProviderInstallationGate from '@consola/harness-core/server/ProviderInstallationGate';
import * as ProviderInstanceRegistry from '@consola/orchestration/provider/ProviderInstanceRegistry.ts';
import * as ProviderInstanceRegistryHydration from '@consola/orchestration/provider/ProviderInstanceRegistryHydration.ts';
import * as ProviderOrchestrationAdapterInfrastructure from '@consola/orchestration/provider/ProviderOrchestrationAdapterInfrastructure.ts';
import * as ResetCreditCoordinator from '@consola/harness-core/server/resetCreditCoordinator';
import * as PullRequestFilesViewed from '@consola/orchestration/persistence/PullRequestFilesViewed.ts';
import * as ProcessRunner from '@consola/harness-core/server/processRunner';
import * as ProjectEnrichmentService from '@consola/orchestration/project/ProjectEnrichmentService.ts';
import * as ProjectFaviconResolver from '@consola/orchestration/project/ProjectFaviconResolver.ts';
import * as T3ProjectFileLoader from '@consola/orchestration/project/T3ProjectFileLoader.ts';
import * as RepositoryIdentityResolver from '@consola/orchestration/project/RepositoryIdentityResolver.ts';
import * as ProviderRegistry from '@consola/orchestration/provider/ProviderRegistry.ts';
import * as PullRequestProviderRegistry from '@consola/orchestration/pullRequest/PullRequestProviderRegistry.ts';
import * as PullRequestReadCache from '@consola/orchestration/pullRequest/PullRequestReadCache.ts';
import * as PullRequestService from '@consola/orchestration/pullRequest/PullRequestService.ts';
import * as WorkspacePaths from '@consola/orchestration/workspace/WorkspacePaths.ts';
import * as SourceControlRateLimit from '@t3tools/source-control-core/server/SourceControlRateLimit';
import * as IdAllocator from '@consola/harness-core/server/IdAllocator';
import * as SecretResolver from '@consola/orchestration/secrets/SecretResolver.ts';
import * as ServerSettings from '@consola/orchestration/serverSettings.ts';
import * as SourceControlBuiltInDrivers from '@consola/orchestration/sourceControl/builtInDrivers.ts';
import * as SourceControlProviderRegistry from '@consola/orchestration/sourceControl/SourceControlProviderRegistry.ts';
import * as TextGeneration from '@consola/orchestration/textGeneration/TextGeneration.ts';
import * as GitVcsDriver from '@consola/orchestration/vcs/GitVcsDriver.ts';
import * as VcsDriverRegistry from '@consola/orchestration/vcs/VcsDriverRegistry.ts';
import * as VcsProcess from '@consola/orchestration/vcs/VcsProcess.ts';
import * as VcsProjectConfig from '@consola/orchestration/vcs/VcsProjectConfig.ts';
import * as LayoutCommandApprovals from '@consola/orchestration/workspace/LayoutCommandApprovals.ts';
import * as TaskFolders from '@consola/orchestration/workspace/TaskFolders.ts';
import * as TaskFolderStore from '@consola/orchestration/workspace/TaskFolderStore.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { hostDriverFor } from './drivers.ts';
import * as HostStandIns from './standIns.ts';

export interface OrchestrationOptions {
  /** Where t3's server paths live (`userdata/`, `caches/`, `worktrees/`). */
  readonly stateDir: string;
  /** The session's harness: the one provider the composition hydrates (`hostDriverFor`). */
  readonly harness: SessionSpec['harness'];
  /**
   * t3's MCP credentials and provider MCP sessions: an agent run's (`agentRunMcp.ts`), which give
   * each provider session the host's `/mcp` server; absent, the stand-in that gives none
   * (`standIns.ts` `layerMcp`).
   */
  readonly mcp?: typeof HostStandIns.layerMcp;
}

/** t3's `ServerConfig` for a host: t3's own paths under `stateDir`, and no HTTP server. */
const layerServerConfig = (stateDir: string) =>
  Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const paths = yield* ServerConfig.deriveServerPaths(stateDir, undefined, {
        baseDirIsExplicit: true,
      });
      yield* ServerConfig.ensureServerDirectories(paths);
      return ServerConfig.ServerConfig.of({
        logLevel: 'Info',
        traceMinLevel: 'Info',
        traceTimingEnabled: false,
        traceBatchWindowMs: 200,
        traceMaxBytes: 10 * 1024 * 1024,
        traceMaxFiles: 10,
        otlpTracesUrl: undefined,
        otlpMetricsUrl: undefined,
        otlpLogsUrl: undefined,
        otlpTracesExport: DEFAULT_SIGNAL_EXPORT,
        otlpMetricsExport: DEFAULT_SIGNAL_EXPORT,
        otlpLogsExport: DEFAULT_SIGNAL_EXPORT,
        otelEnvironment: OtelEnvironment.none,
        mode: 'web',
        port: 0,
        host: undefined,
        cwd: stateDir,
        baseDir: stateDir,
        ...paths,
        staticDir: undefined,
        devUrl: undefined,
        devAllowedOrigins: [],
        noBrowser: true,
        startupPresentation: 'browser',
        desktopBootstrapToken: undefined,
        autoBootstrapProjectFromCwd: false,
        logWebSocketEvents: false,
        tailscaleServeEnabled: false,
        tailscaleServePort: 443,
      });
    }),
  );

/**
 * A Codex instance in t3's managed mode: t3 signs a ChatGPT account in itself, keeps its tokens in
 * its secret store and calls OpenAI with them (`CodexManagedProvider.ts`, `CodexChatGptAuth.ts`).
 * The host runs only the person's own `codex` with its own login, so it never hydrates one.
 */
const isManagedCodex = (entry: ProviderInstanceConfig): boolean =>
  entry.driver === 'codex' &&
  typeof entry.config === 'object' &&
  entry.config !== null &&
  (entry.config as { readonly setupMode?: unknown }).setupMode === 'managed';

/**
 * t3's provider instances, hydrated as `ProviderInstanceRegistryHydration.layer` does, but from
 * `drivers` rather than t3's `BUILT_IN_DRIVERS` (which include Cursor): the instances t3 derives
 * from the settings, for those drivers only, over the adapters' own infrastructure.
 */
const layerProviderInstances = <R>(drivers: ReadonlyArray<AnyProviderDriver<R>>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const settings = yield* serverSettings.getSettings;
      const kinds = new Set(drivers.map((driver) => driver.driverKind));
      const configMap: ProviderInstanceConfigMap = Object.fromEntries(
        Object.entries(
          ProviderInstanceRegistryHydration.deriveProviderInstanceConfigMap(settings),
        ).filter(([, entry]) => kinds.has(entry.driver) && !isManagedCodex(entry)),
      );
      const hostEnvironment = ManagedProviders.providerHostEnvironment(
        serverSettings.managedPolicy,
        yield* HostProcess.Environment,
      );
      return ProviderInstanceRegistry.layer({
        drivers,
        configMap,
        blockedReason: (driver) =>
          ManagedProviders.disallowedDriverReason(serverSettings.managedPolicy, driver),
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            ClaudeAdapterV2.layerQueryRunner,
            CodexAdapterV2.layerAppServerClientFactory,
            ProviderOrchestrationAdapterInfrastructure.layerIdAllocator,
            // The same reference the runtime layer uses, so both share one request queue.
            ProviderContinuationRequests.layer,
          ),
        ),
        // Drivers launch from the host's environment less what a managed policy ignores, as in
        // t3's hydration.
        Layer.provide(Layer.succeed(HostProcess.Environment, hostEnvironment)),
        Layer.provide(AcpRegistrySupport.layerFromHost),
        Layer.provide(SecretResolver.layer),
      );
    }),
  );

const layerVcsDriverRegistry = VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer));

const layerSourceControlProviderRegistry = SourceControlProviderRegistry.layer.pipe(
  Layer.provideMerge(SourceControlBuiltInDrivers.layer),
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(layerVcsDriverRegistry),
);

const layerPullRequestService = PullRequestService.layer.pipe(
  Layer.provide(PullRequestProviderRegistry.layer),
  Layer.provide(PullRequestFilesViewed.layer),
  Layer.provide(PullRequestReadCache.layer),
  Layer.provide(layerSourceControlProviderRegistry),
  Layer.provide(SourceControlRateLimit.layer),
);

const layerGitWorkflow = GitWorkflowService.layer.pipe(
  Layer.provideMerge(layerVcsDriverRegistry),
  Layer.provideMerge(
    GitManager.layer.pipe(
      Layer.provide(Layer.merge(ProjectionStore.layer, ProjectStore.layer)),
      Layer.provide(layerPullRequestService.pipe(Layer.provide(RuntimeLayer.layerProjectService))),
      Layer.provideMerge(RuntimeLayer.layerProjectSetupScriptRunner),
      Layer.provideMerge(WorktreeSetupTracker.layer),
      Layer.provideMerge(GitVcsDriver.layer),
      Layer.provideMerge(layerSourceControlProviderRegistry),
      Layer.provideMerge(
        TextGeneration.layer.pipe(Layer.provide(layerSourceControlProviderRegistry)),
      ),
    ),
  ),
);

const layerTaskFolders = TaskFolders.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      TaskFolderStore.layer,
      LayoutCommandApprovals.layer,
      ManagedPolicy.layer,
      ProjectStore.layer,
      ProjectionStore.layer,
      VcsProcess.layer,
    ),
  ),
  Layer.provide(layerGitWorkflow),
);

/**
 * What t3's `server.ts` builds beneath the runtime for its providers and settings: the server's
 * config, in-memory SQLite, settings, t3's provider host and the services the provider drivers
 * read. All t3's own, but the secret store (`standIns.ts`), the event loggers (t3's no-op) and
 * the port scanner (t3's mock).
 */
/** t3's config, persistence, settings and background policy beneath its provider services. */
const layerServerBase = (stateDir: string) =>
  BackgroundPolicy.layer.pipe(
    // t3's power monitor with no desktop app to report the host's power state: unknown.
    Layer.provideMerge(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
    Layer.provideMerge(ServerSettings.layer.pipe(Layer.provideMerge(ManagedPolicy.layer))),
    Layer.provideMerge(HostStandIns.layerSecretStore),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provideMerge(layerServerConfig(stateDir)),
    // t3's feature flags, read from the host's environment as t3's server reads them
    // (`T3CODE_FEATURE_FLAGS`); with none set, every flag is off.
    Layer.provideMerge(FeatureFlags.layer),
    // The host process's own environment and home, read when the composition is built, so every
    // t3 service agrees with what a CLI it starts inherits (t3 caches its defaults for good).
    Layer.provideMerge(Layer.sync(HostProcess.Environment, () => process.env)),
    Layer.provideMerge(Layer.sync(HostProcess.HomeDirectory, () => homedir())),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const layerServerInfrastructure = (stateDir: string, harness: SessionSpec['harness']) =>
  OpenCodeRuntime.layer.pipe(
    Layer.provide(
      Layer.unwrap(
        Effect.gen(function* () {
          const config = yield* ServerConfig.ServerConfig;
          return OpenCodeServerLedger.layer({ stateDir: config.stateDir });
        }),
      ),
    ),
    Layer.provideMerge(CodexManagedTokenBroker.layer),
    // t3's probes the machine's `codex` as it is built; only a Codex session runs Codex.
    Layer.provideMerge(
      harness === 'codex'
        ? CodexInstallation.CodexInstallation.layer
        : HostStandIns.layerNoCodexInstallation,
    ),
    // t3's own provider host, over the same config, settings and (refusing) secret store.
    Layer.provideMerge(ProviderHostLive.layer),
    Layer.provideMerge(ServerEnvironment.layerIdentity),
    Layer.provideMerge(ModelManifest.layerModelCatalog),
    Layer.provideMerge(ModelManifest.layer),
    Layer.provideMerge(ResetCreditCoordinator.layer),
    Layer.provideMerge(ProviderLatestVersions.layer),
    Layer.provideMerge(ProviderInstallationGate.layer),
    // The host previews no ports, so it tracks no agent's listeners.
    Layer.provideMerge(PortScanner.layerTest),
    Layer.provideMerge(
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
    Layer.provideMerge(layerServerBase(stateDir)),
  );

/**
 * t3's orchestration core (`runtimeLayer.ts` `layer`) with its event infrastructure and t3's
 * provider-continuation worker, over the infrastructure t3's `server.ts` gives it, less the HTTP
 * server, with provider instances hydrated from `drivers`. Every service is t3's own but those in
 * `standIns.ts`.
 */
const makeOrchestration = <R>(
  options: OrchestrationOptions,
  drivers: ReadonlyArray<AnyProviderDriver<R>>,
) =>
  Layer.mergeAll(
    RuntimeLayer.layer,
    // t3's worker for the requests adapters queue (a background task's wake-up), as
    // `layerProduction` runs it.
    ProviderContinuationService.layer.pipe(
      Layer.provide(ProviderContinuationRequests.layer),
      Layer.provide(RuntimeLayer.layer),
    ),
  ).pipe(
    Layer.provideMerge(RuntimeLayer.layerProjectService),
    Layer.provideMerge(RuntimeLayer.layerEventInfrastructure),
    Layer.provide(CheckpointStore.layer.pipe(Layer.provide(layerVcsDriverRegistry))),
    Layer.provide(layerTaskFolders),
    Layer.provide(layerGitWorkflow),
    Layer.provide(layerSourceControlProviderRegistry),
    Layer.provide(ProjectEnrichmentService.layer),
    Layer.provide(
      Layer.mergeAll(
        RepositoryIdentityResolver.layer,
        ProjectFaviconResolver.layer.pipe(Layer.provide(T3ProjectFileLoader.layer)),
      ),
    ),
    Layer.provide(WorkspacePaths.layer),
    // Merged, not only provided: the server-config RPCs read t3's provider list from it.
    Layer.provideMerge(ProviderRegistry.layer),
    Layer.provideMerge(layerProviderInstances(drivers)),
    Layer.provide(options.mcp ?? HostStandIns.layerMcp),
    Layer.provide(HostStandIns.layerTerminals),
    Layer.provideMerge(Layer.mergeAll(IdAllocator.layer, VcsProcess.layer, ProcessRunner.layer)),
    Layer.provideMerge(layerServerInfrastructure(options.stateDir, options.harness)),
  );

/**
 * The host's orchestration: one provider instance, hydrated from the guarded driver of the
 * session's harness only (`hostDriverFor`).
 */
export const layerOrchestration = (options: OrchestrationOptions) =>
  makeOrchestration(options, [hostDriverFor(options.harness)]);

/**
 * The orchestration over other drivers, for tests only (t3's replay adapter in place of a CLI):
 * `boundary.test.ts` refuses every name ending in `ForTests` outside tests and other seams.
 */
export const layerOrchestrationForTests = <R>(
  options: OrchestrationOptions,
  drivers: ReadonlyArray<AnyProviderDriver<R>>,
) => makeOrchestration(options, drivers);

/**
 * t3's startup and shutdown of the orchestration, in the order `serverRuntimeStartup.ts` runs
 * them (less keybindings, legacy imports and the HTTP server): start the settings runtime,
 * recover provider runtimes, recover delegated tasks, then fork the effect worker that starts
 * turns. Closing the scope prepares providers for shutdown, stops their sessions and reconciles.
 */
export const startOrchestration = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  yield* Effect.addFinalizer(() =>
    recovery.prepareForShutdown.pipe(
      Effect.ensuring(providerSessions.shutdown),
      Effect.andThen(recovery.reconcile('shutdown')),
      Effect.catchCause((cause) =>
        Effect.logWarning('Orchestration shutdown reconciliation failed', cause),
      ),
    ),
  );
  yield* settings.start;
  yield* recovery.recover;
  yield* orchestrator.recoverDelegatedTasks;
  yield* EffectWorker.runDaemon.pipe(Effect.forkScoped);
});
