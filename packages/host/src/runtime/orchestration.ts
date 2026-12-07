// @effect-diagnostics nodeBuiltinImport:off - The host's home is read from the OS once per build.
import { homedir } from 'node:os';
import * as NodeCrypto from '@effect/platform-node/NodeCrypto';
import * as NodeServices from '@effect/platform-node/NodeServices';
import type { ProviderInstanceConfig } from '@consola/harness-core';
import * as AcpRegistrySupport from '@consola/harness-acp-registry/server/AcpRegistrySupport';
import { ClaudeAdapterV2 } from '@consola/harness-claude/server';
import type { AnyProviderDriver } from '@consola/harness-core/server/driver';
import * as ProviderContinuationRequests from '@consola/harness-core/server/ProviderContinuationRequests';
import * as ProviderEventLoggers from '@consola/harness-core/server/ProviderEventLoggers';
import * as ProviderLatestVersions from '@consola/harness-core/server/ProviderLatestVersions';
import * as OpenCodeRuntime from '@consola/harness-opencode/server/OpenCodeRuntime';
import * as OpenCodeServerLedger from '@consola/harness-opencode/server/OpenCodeServerLedger';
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
import * as IdleCompactionService from '@consola/orchestration/orchestration-v2/IdleCompactionService.ts';
import * as Orchestrator from '@consola/orchestration/orchestration-v2/Orchestrator.ts';
import * as ProjectionStore from '@consola/orchestration/orchestration-v2/ProjectionStore.ts';
import * as ProjectStore from '@consola/orchestration/orchestration-v2/ProjectStore.ts';
import * as ProviderContinuationService from '@consola/orchestration/orchestration-v2/ProviderContinuationService.ts';
import * as ProviderRuntimeRecoveryService from '@consola/orchestration/orchestration-v2/ProviderRuntimeRecoveryService.ts';
import * as ProviderSessionManager from '@consola/orchestration/orchestration-v2/ProviderSessionManager.ts';
import * as RuntimeLayer from '@consola/orchestration/orchestration-v2/runtimeLayer.ts';
import * as SqlitePersistence from '@consola/orchestration/persistence/Sqlite.ts';
import * as ManagedPolicy from '@consola/orchestration/policy/ManagedPolicy.ts';
import * as PortScanner from '@consola/orchestration/preview/PortScanner.ts';
import * as WorktreeSetupTracker from '@consola/orchestration/project/WorktreeSetupTracker.ts';
import { CodexInstallation } from '@consola/harness-codex/server';
import { CodexManagedTokenBroker } from '@consola/harness-codex/server';
import * as ModelManifest from '@consola/orchestration/provider/ModelManifest.ts';
import * as ProviderHostLive from '@consola/orchestration/provider/ProviderHostLive.ts';
import * as ProviderInstallationGate from '@consola/harness-core/server/ProviderInstallationGate';
import * as ProviderInstanceRegistryHydration from '@consola/orchestration/provider/ProviderInstanceRegistryHydration.ts';
import * as ProviderSettingsCatalog from '@consola/orchestration/provider/ProviderSettingsCatalog.ts';
import * as ProviderTurnFailures from '@consola/orchestration/orchestration-v2/ProviderTurnFailures.ts';
import * as ThreadTitleModel from '@consola/orchestration/orchestration-v2/ThreadTitleModel.ts';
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
import * as WorkspaceEntries from '@consola/orchestration/workspace/WorkspaceEntries.ts';
import * as WorkspacePaths from '@consola/orchestration/workspace/WorkspacePaths.ts';
import * as IdAllocator from '@consola/harness-core/server/IdAllocator';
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
import {
  HOST_DRIVERS,
  HOST_MANIFEST_CHECKS,
  HOST_SETTINGS_FORMS,
  HOST_TURN_FAILURES,
  hostDriverFor,
} from './drivers.ts';
import * as HostStandIns from './standIns.ts';

export interface OrchestrationOptions {
  /** Where t3's server paths live (`userdata/`, `caches/`, `worktrees/`). */
  readonly stateDir: string;
  /** The session's harness: the one provider the composition hydrates (`hostDriverFor`). */
  readonly harness: SessionSpec['harness'];
  /**
   * t3's MCP credentials and provider MCP sessions: a program's addition's
   * (`threadRuntime.ts` `SessionAddition.mcp`: the session host's agent run gives each provider
   * session the host's `/mcp` server); absent, the stand-in that gives none (`standIns.ts`
   * `layerMcp`).
   */
  readonly mcp?: typeof HostStandIns.layerMcp;
}

/** Which provider instances a composition hydrates (`CompositionOptions.instances`). */
export type CompositionInstances =
  /** The default instance of one harness's guarded driver, and no other: the session host's. */
  | { readonly harness: SessionSpec['harness'] }
  /**
   * Every instance the settings name (`providerInstances`) of a harness the host registers, and no
   * default one, hydrated again as the settings change (t3's settings watcher): for a program that
   * writes its instances into the settings itself, as the machine host writes the person's
   * harness records.
   */
  | { readonly fromSettings: true };

/** A composition of the orchestration, for one session or for many. */
export interface CompositionOptions {
  /** Where t3's server paths live (`userdata/`, `caches/`, `worktrees/`). */
  readonly stateDir: string;
  readonly instances: CompositionInstances;
  /**
   * Where the record lives: `memory`, t3's in-memory SQLite, gone with the composition; or
   * `file`, t3's SQLite file in the state folder (`<stateDir>/userdata/statev2.sqlite`, its
   * `ServerConfig.dbPath`), kept from one start to the next.
   */
  readonly record: 'memory' | 'file';
  /**
   * Whether the machine's listening ports are read for the servers its agents start: `scanned` on
   * the machine host, while a client asks to see them; `none` on the session host, whose sandbox
   * is nobody's machine (its agent asks for a link to a port instead: `sandboxLinks.ts`).
   */
  readonly ports: 'scanned' | 'none';
  /** As `OrchestrationOptions.mcp`. */
  readonly mcp?: typeof HostStandIns.layerMcp;
}

/**
 * A driver that has no default instance: an instance of it exists only where the settings name
 * one (t3's `hasDefaultInstance`, which the hydration reads), so a composition that hydrates from
 * the settings never probes a CLI nobody configured.
 */
const withoutDefaultInstance = <R>(driver: AnyProviderDriver<R>): AnyProviderDriver<R> => ({
  ...driver,
  metadata: { ...driver.metadata, hasDefaultInstance: false },
});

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
 * t3's provider instances, hydrated by the orchestration (`ProviderInstanceRegistryHydration.layer`)
 * from `drivers`, the host's, never a built-in list (the orchestration has none, and t3's included
 * Cursor): the instances the settings derive, for those drivers only and never a managed Codex,
 * over what the drivers' adapters need from their harnesses.
 */
const layerProviderInstances = <R>(
  drivers: ReadonlyArray<AnyProviderDriver<R>>,
  followsSettings: boolean,
) => {
  const kinds = new Set(drivers.map((driver) => driver.driverKind));
  const includes = (entry: ProviderInstanceConfig) =>
    kinds.has(entry.driver) && !isManagedCodex(entry);
  const instances = ProviderInstanceRegistryHydration.layer({
    drivers,
    infrastructure: Layer.mergeAll(
      ClaudeAdapterV2.layerQueryRunner,
      CodexAdapterV2.layerAppServerClientFactory,
      AcpRegistrySupport.layerFromHost,
    ),
    includes,
  });
  if (!followsSettings) return instances;
  // t3's settings watcher, held to the same instances: each settings change reconciles the
  // registry with what the settings now derive.
  const watcher = Layer.unwrap(
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const initial = yield* settings.getSettings;
      return ProviderInstanceRegistryHydration.layerSettingsWatcher(
        settings.streamChanges,
        initial,
        drivers,
        includes,
      );
    }),
  );
  return watcher.pipe(Layer.provideMerge(instances));
};

/**
 * What the orchestration asks of the harnesses the host registers (`drivers.ts`), since it names
 * none: their settings forms, what they know of their own failures, and their rules for a fetched
 * model manifest; and where a thread's title goes, its own provider instance
 * (`ThreadTitleModel.ON_THREAD_INSTANCE`), so no thread's first message is titled on another
 * session's instance (another account's, maybe another vendor's: the machine host's sessions in
 * one folder share t3's project, and with it t3's title model).
 */
const layerHarnessKnowledge = Layer.mergeAll(
  Layer.succeed(ProviderSettingsCatalog.ProviderSettingsCatalog, HOST_SETTINGS_FORMS),
  Layer.succeed(ProviderTurnFailures.ProviderTurnFailures, HOST_TURN_FAILURES),
  Layer.succeed(ModelManifest.ModelManifestChecks, HOST_MANIFEST_CHECKS),
  Layer.succeed(ThreadTitleModel.ThreadTitleModel, ThreadTitleModel.ON_THREAD_INSTANCE),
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
 * read. All t3's own, but the secret store (`standIns.ts`), the event loggers (t3's no-op) and,
 * where no ports are scanned, the port scanner (t3's mock).
 */
/** t3's config, persistence, settings and background policy beneath its provider services. */
const layerServerBase = (stateDir: string, record: CompositionOptions['record']) =>
  BackgroundPolicy.layer.pipe(
    // t3's power monitor with no desktop app to report the host's power state: unknown.
    Layer.provideMerge(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
    Layer.provideMerge(ServerSettings.layer.pipe(Layer.provideMerge(ManagedPolicy.layer))),
    Layer.provideMerge(HostStandIns.layerSecretStore),
    // In memory, or t3's SQLite file at the config's `dbPath`, migrated as t3's server opens it.
    Layer.provideMerge(
      record === 'file' ? SqlitePersistence.layerConfig : SqlitePersistence.layerMemory,
    ),
    Layer.provideMerge(ServerConfig.layerEmbedded(stateDir)),
    // The host process's own environment and home, read when the composition is built, so every
    // t3 service agrees with what a CLI it starts inherits (t3 caches its defaults for good).
    Layer.provideMerge(Layer.sync(HostProcess.Environment, () => process.env)),
    Layer.provideMerge(Layer.sync(HostProcess.HomeDirectory, () => homedir())),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(layerHarnessKnowledge),
  );

/**
 * t3's port scanner, which reads the machine's listeners only while a client holds it. t3 also
 * waits for a client to report itself in front, which no client of the host's does, so here being
 * held is enough, while the machine itself allows it (asleep, low on power).
 */
const layerPortScanner = PortScanner.layer.pipe(
  Layer.provide(
    Layer.effect(
      BackgroundPolicy.BackgroundPolicy,
      Effect.map(BackgroundPolicy.BackgroundPolicy, (policy) =>
        BackgroundPolicy.BackgroundPolicy.of({
          ...policy,
          shouldRunOpportunisticWork: policy.shouldRunHostWork,
        }),
      ),
    ),
  ),
  Layer.provide(ProcessRunner.layer),
);

const layerServerInfrastructure = (options: CompositionOptions) =>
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
    // t3's probes the `codex` on the PATH as it is built, so only a composition that may run
    // Codex (a Codex session, or one hydrated from the settings) composes it, and builds it on
    // its first use (`layerLazy`): the host's Codex, never managed, asks only its compatibility,
    // which runs nothing, so a machine host with no Codex harness, or with one, runs no `codex`
    // but a record's own.
    Layer.provideMerge(
      !('harness' in options.instances) || options.instances.harness === 'codex'
        ? CodexInstallation.CodexInstallation.layerLazy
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
    Layer.provideMerge(options.ports === 'scanned' ? layerPortScanner : PortScanner.layerTest),
    Layer.provideMerge(
      Layer.succeed(
        ProviderEventLoggers.ProviderEventLoggers,
        ProviderEventLoggers.NoOpProviderEventLoggers,
      ),
    ),
    Layer.provideMerge(layerServerBase(options.stateDir, options.record)),
  );

/**
 * t3's orchestration core (`runtimeLayer.ts` `layer`) with its event infrastructure, t3's
 * provider-continuation worker and t3's idle compaction, over the infrastructure t3's `server.ts`
 * gives it, less the HTTP server, with provider instances hydrated from `drivers`. Every service is
 * t3's own but those in `standIns.ts`.
 */
const makeOrchestration = <R>(
  options: CompositionOptions,
  given: ReadonlyArray<AnyProviderDriver<R>>,
) => {
  const fromSettings = !('harness' in options.instances);
  const drivers = fromSettings ? given.map(withoutDefaultInstance) : given;
  return Layer.mergeAll(
    RuntimeLayer.layer,
    // t3's worker for the requests adapters queue (a background task's wake-up), as
    // `layerProduction` runs it.
    ProviderContinuationService.layer.pipe(
      Layer.provide(ProviderContinuationRequests.layer),
      Layer.provide(RuntimeLayer.layer),
    ),
    // t3's idle compaction, which t3's `server.ts` starts as a worker layer and `startOrchestration`
    // starts here: a Claude thread whose instance compacts before the cache expires sends
    // `/compact` shortly before it does.
    IdleCompactionService.layer.pipe(
      Layer.provide(Layer.merge(RuntimeLayer.layer, ProjectionStore.layer)),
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
    // Merged: `projects.searchEntries` searches the session's folder with it (t3's `ws.ts`
    // handler), over the fff index `WorkspaceSearchIndex.ts` loads.
    Layer.provideMerge(WorkspaceEntries.layer),
    Layer.provide(WorkspacePaths.layer),
    // Merged, not only provided: the server-config RPCs read t3's provider list from it.
    Layer.provideMerge(ProviderRegistry.layer),
    Layer.provideMerge(layerProviderInstances(drivers, fromSettings)),
    Layer.provide(options.mcp ?? HostStandIns.layerMcp),
    Layer.provide(HostStandIns.layerTerminals),
    Layer.provideMerge(Layer.mergeAll(IdAllocator.layer, VcsProcess.layer, ProcessRunner.layer)),
    Layer.provideMerge(layerServerInfrastructure(options)),
  );
};

/** A session host's composition: in memory, its one harness's default instance alone. */
const sessionComposition = (options: OrchestrationOptions): CompositionOptions => ({
  stateDir: options.stateDir,
  instances: { harness: options.harness },
  record: 'memory',
  ports: 'none',
  ...(options.mcp === undefined ? {} : { mcp: options.mcp }),
});

/**
 * The host's orchestration: one provider instance, hydrated from the guarded driver of the
 * session's harness only (`hostDriverFor`).
 */
export const layerOrchestration = (options: OrchestrationOptions) =>
  makeOrchestration(sessionComposition(options), [hostDriverFor(options.harness)]);

/**
 * A composition of the orchestration for many sessions: every instance the settings name of a
 * harness the host registers (`HOST_DRIVERS`, each guarded, none with a default instance), over
 * the record `options` names. `threadRuntime.ts` `buildComposition` builds and starts it.
 */
export const layerComposition = (options: CompositionOptions) =>
  makeOrchestration(
    options,
    'harness' in options.instances ? [hostDriverFor(options.instances.harness)] : HOST_DRIVERS,
  );

/**
 * The orchestration over other drivers, for tests only (t3's replay adapter in place of a CLI):
 * `boundary.test.ts` refuses every name ending in `ForTests` outside tests and other seams.
 */
export const layerOrchestrationForTests = <R>(
  options: OrchestrationOptions,
  drivers: ReadonlyArray<AnyProviderDriver<R>>,
) => makeOrchestration(sessionComposition(options), drivers);

/** `layerComposition` over other drivers, for tests only, as `layerOrchestrationForTests`. */
export const layerCompositionForTests = <R>(
  options: CompositionOptions,
  drivers: ReadonlyArray<AnyProviderDriver<R>>,
) => makeOrchestration(options, drivers);

/**
 * t3's shutdown of the orchestration, as closing `startOrchestration`'s scope runs it: prepare
 * providers for shutdown, stop their sessions (each released `server_shutdown`), then reconcile
 * (runs cut off, requests left open). What t3 stores as it does is stored by the time it returns.
 * A session host's stop runs it early (`ThreadHandle.stop`, `OpenPolicy.stop` `composition`), so
 * its record holds what it stores; run again as the scope closes, it finds nothing left to stop.
 */
export const shutdownOrchestration = Effect.gen(function* () {
  const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  yield* recovery.prepareForShutdown.pipe(
    Effect.ensuring(providerSessions.shutdown),
    Effect.andThen(recovery.reconcile('shutdown')),
    Effect.catchCause((cause) =>
      Effect.logWarning('Orchestration shutdown reconciliation failed', cause),
    ),
  );
});

/**
 * t3's startup and shutdown of the orchestration, in the order `serverRuntimeStartup.ts` runs
 * them (less keybindings, legacy imports and the HTTP server): start the settings runtime,
 * recover provider runtimes, recover delegated tasks, then fork the effect worker that starts
 * turns. Last, it starts idle compaction (`IdleCompactionService`), which t3's `server.ts` starts
 * as a worker layer (`layerIdleCompactionWorker`). Closing the scope runs `shutdownOrchestration`.
 */
export const startOrchestration = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const recovery = yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const idleCompaction = yield* IdleCompactionService.IdleCompactionService;

  yield* Effect.addFinalizer(() => shutdownOrchestration);
  yield* settings.start;
  yield* recovery.recover;
  yield* orchestrator.recoverDelegatedTasks;
  yield* EffectWorker.runDaemon.pipe(Effect.forkScoped);
  yield* idleCompaction.start();
});
