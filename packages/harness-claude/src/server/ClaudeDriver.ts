import { ClaudeSettings } from '@consola/harness-core';
import type { ServerProvider } from '@consola/harness-core';
import { ProviderDriverKind } from '@consola/conversation';
import * as Cache from 'effect/Cache';
import type * as Cause from 'effect/Cause';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import type * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import * as Queue from 'effect/Queue';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';
import * as Stream from 'effect/Stream';
import { HttpClient } from 'effect/http';
import { ChildProcessSpawner } from 'effect/process';
import { makeUnavailableUsageLimits } from '@consola/harness-core/server/usageLimits';

import { makeClaudeTextGeneration } from './ClaudeTextGeneration.ts';
import * as ProviderLatestVersions from '@consola/harness-core/server/ProviderLatestVersions';
import * as ProviderHost from '@consola/harness-core/server/ProviderHost';
import { expandHomePath } from '@consola/harness-core/server/pathExpansion';
import type * as ProviderEventLoggers from '@consola/harness-core/server/ProviderEventLoggers';
import { createClaudeAdapterV2, resolveClaudeModeAvailability } from './ClaudeAdapterV2.ts';
import type { ClaudeAdapterV2DriverEnv } from './ClaudeAdapterV2.ts';
import { ProviderDriverError } from '@consola/harness-core/server/errors';
import { claudeUsageReader } from './claudeUsage.ts';
import { makeClaudeScopedLimitNames, recordClaudeUsageResponse } from './claudeUsageLimits.ts';
import * as ClaudeResetCredits from './claudeResetCredits.ts';
import * as ResetCreditCoordinator from '@consola/harness-core/server/resetCreditCoordinator';
import {
  checkClaudeProviderStatus,
  makePendingClaudeProvider,
  probeClaudeCapabilities,
  probeClaudeWorkspaceSnapshot,
} from './ClaudeProvider.ts';
import type { ClaudeCapabilitiesProbe } from './ClaudeProvider.ts';
import { makeManagedServerProvider } from '@consola/harness-core/server/managedProvider';
import * as ModelCatalog from '@consola/harness-core/server/ModelCatalog';
import {
  resolveClaudeModelCatalog,
  scopeClaudeUpgradeMessageToChannel,
} from './ClaudeModelCatalog.ts';
import {
  claudeSettingsFileHasCustomModelRouting,
  hasCustomClaudeModelRoutingEnv,
  makeClaudeCodeModelRoutes,
  NO_MODEL_SETTINGS_KEY,
  resolveClaudeModelSettingsKey,
} from './ClaudeCodeModelRoutes.ts';
import { defaultProviderContinuationIdentity } from '@consola/harness-core/server/driver';
import type { ProviderDriver, ProviderInstance } from '@consola/harness-core/server/driver';
import { withInstanceIdentity } from '@consola/harness-core/server/instanceIdentity';
import { enrichProviderSnapshotWithVersionAdvisory } from '@consola/harness-core/server/maintenanceResolver';
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
} from '@consola/harness-core/server/snapshotSettings';
import type { ProviderSnapshotSettings } from '@consola/harness-core/server/snapshotSettings';
import {
  claudeResolvedSettingSources,
  claudeSettingSources,
  makeClaudeCapabilitiesCacheKey,
  makeClaudeContinuationGroupKey,
  mergeClaudeProcessEnvironment,
  resolveClaudeHomePath,
} from './ClaudeHome.ts';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import { makeClaudeMaintenanceResolution } from './ClaudeMaintenance.ts';
const decodeClaudeSettings = Schema.decodeSync(ClaudeSettings);

const DRIVER_KIND = ProviderDriverKind.make('claudeAgent');
const CAPABILITIES_PROBE_TTL = Duration.minutes(5);
const WORKSPACE_RESCAN_DEFER = Duration.seconds(5);

const withoutUsage = (capabilities: ClaudeCapabilitiesProbe): ClaudeCapabilitiesProbe => {
  const result = { ...capabilities };
  delete result.usage;
  return result;
};

/**
 * Only fresh probes earn the cache TTL. Failures and fallbacks always retry. When usage is
 * missing, retry only if usage access was enabled on a first-party subscription account (not
 * when usage access is disabled, or on API-key / Bedrock / Vertex accounts without OAuth usage).
 */
export function shouldCacheClaudeCapabilitiesProbe(
  exit: Exit.Exit<
    {
      readonly _tag: 'fresh' | 'fallback';
      readonly usageAccessAllowed: boolean;
      readonly capabilities: ClaudeCapabilitiesProbe;
    },
    unknown
  >,
): boolean {
  if (!Exit.isSuccess(exit) || exit.value._tag !== 'fresh') {
    return false;
  }
  const { usageAccessAllowed, capabilities } = exit.value;
  if (capabilities.usage !== undefined) {
    return true;
  }
  if (!usageAccessAllowed) {
    return true;
  }
  const hasApiKey = Boolean(capabilities.apiKeySource) && capabilities.apiKeySource !== 'none';
  const isNonFirstParty =
    capabilities.apiProvider !== undefined && capabilities.apiProvider !== 'firstParty';
  return hasApiKey || isNonFirstParty;
}

export type ClaudeDriverEnv =
  | ClaudeAdapterV2DriverEnv
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | ResetCreditCoordinator.ResetCreditCoordinator
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | ProviderLatestVersions.ProviderLatestVersions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers;

export const ClaudeDriver: ProviderDriver<ClaudeSettings, ClaudeDriverEnv, Path.Path> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: 'Claude',
    supportsMultipleInstances: true,
  },
  configSchema: ClaudeSettings,
  defaultConfig: (): ClaudeSettings => decodeClaudeSettings({}),
  usage: claudeUsageReader,
  create: Effect.fn('ClaudeDriver.create')(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    usageAccess = Effect.succeed(false),
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    // The server cwd is $HOME in packaged desktop builds, and `claude`
    // wrappers that scope themselves to their cwd refuse to run there.
    const { stateDir } = host.paths;
    const httpClient = yield* HttpClient.HttpClient;
    const latestVersions = yield* ProviderLatestVersions.ProviderLatestVersions;
    const resetCreditCoordinator = yield* ResetCreditCoordinator.ResetCreditCoordinator;
    const catalogService = yield* ModelCatalog.ModelCatalog;
    const modelCatalog = catalogService
      .current(DRIVER_KIND)
      .pipe(Effect.map(resolveClaudeModelCatalog));
    const hostEnvironment = yield* HostProcess.Environment;
    const processEnv = yield* mergeClaudeProcessEnvironment(
      { ...config, enabled },
      environment,
      hostEnvironment,
    );
    const fallbackContinuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, homeDirectory),
    } satisfies ClaudeSettings;
    const resolveMaintenance = yield* makeClaudeMaintenanceResolution({
      binaryPath: effectiveConfig.binaryPath,
      env: processEnv,
      npmCacheDir: path.join(host.paths.providerStatusCacheDir, 'npm'),
    }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    const continuationGroupKey = yield* makeClaudeContinuationGroupKey(effectiveConfig, processEnv);
    const configDir = yield* resolveClaudeHomePath(effectiveConfig, processEnv);
    const accountConfigPath = yield* ClaudeResetCredits.claudeAccountConfigPath(
      effectiveConfig.homePath.trim() || processEnv.CLAUDE_CONFIG_DIR?.trim()
        ? configDir
        : undefined,
    );
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey,
    });

    const scopedLimitNames = yield* makeClaudeScopedLimitNames;
    // The SDK's user source is the host's home, not a custom one; same rule as the adapter.
    const customHome =
      effectiveConfig.homePath.trim().length > 0 ||
      processEnv.CLAUDE_CONFIG_DIR !== hostEnvironment.CLAUDE_CONFIG_DIR;
    const resolveModelSettingsKey = (cwd: string | null) =>
      resolveClaudeModelSettingsKey(
        claudeResolvedSettingSources(effectiveConfig, customHome),
        cwd,
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
    // Only a successful probe records routes, so a failed one never sends turns back to slugs
    // the backend rejects. Standard direct first-party usage skips waiting for the first probe.
    const modelRoutes = yield* makeClaudeCodeModelRoutes(resolveModelSettingsKey, stateDir, {
      shouldWaitForFirstProbe: hasCustomClaudeModelRoutingEnv(processEnv)
        ? Effect.succeed(true)
        : Effect.gen(function* () {
            if (customHome && claudeSettingSources(effectiveConfig).includes('user')) {
              const customUserHasRouting = yield* claudeSettingsFileHasCustomModelRouting(
                path.join(configDir, 'settings.json'),
              ).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
              if (customUserHasRouting) return true;
            }
            return (yield* resolveModelSettingsKey(stateDir)) !== NO_MODEL_SETTINGS_KEY;
          }),
    });
    // Retain reports until the registry subscribes; end its listener on teardown.
    const workspaceRescans = yield* Queue.unbounded<string, Cause.Done>();
    yield* Effect.addFinalizer(() => Queue.end(workspaceRescans));
    // Defer and coalesce session-init workspace rescans so a full `claudeQuery()` workspace
    // probe does not spawn right as Turn 1 starts streaming.
    const driverScope = yield* Effect.scope;
    const pendingWorkspaceRescans = new Map<
      string,
      { readonly token: symbol; readonly fiber: Fiber.Fiber<void, never> }
    >();
    const scheduleWorkspaceRescan = (cwd: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const existing = pendingWorkspaceRescans.get(cwd);
        if (existing !== undefined) {
          yield* Fiber.interrupt(existing.fiber);
        }
        const token = Symbol('workspace-rescan');
        const fiber = yield* Effect.sleep(WORKSPACE_RESCAN_DEFER).pipe(
          Effect.andThen(Queue.offer(workspaceRescans, cwd)),
          Effect.asVoid,
          Effect.ensuring(
            Effect.sync(() => {
              if (pendingWorkspaceRescans.get(cwd)?.token === token) {
                pendingWorkspaceRescans.delete(cwd);
              }
            }),
          ),
          Effect.forkIn(driverScope),
        );
        pendingWorkspaceRescans.set(cwd, { token, fiber });
      });
    const orchestrationAdapter = yield* createClaudeAdapterV2(
      {
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config,
      },
      {
        scopedLimitNames,
        onUsageLimits: (update) => snapshot.applyUsageLimits(update),
        onSessionInit: scheduleWorkspaceRescan,
        modelCatalog,
        routeModelCatalog: modelRoutes.route,
        baseEnvironment: processEnv,
      },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: 'Failed to build Claude orchestration adapter.',
            cause,
          }),
      ),
    );
    const textGeneration = yield* makeClaudeTextGeneration(
      effectiveConfig,
      processEnv,
      modelCatalog,
      modelRoutes.route,
    );

    // The organization ID comes from Claude's sign-in file, which Consola reads only with usage access.
    const readOrganizationId = usageAccess.pipe(
      Effect.flatMap((allowed) =>
        allowed ? ClaudeResetCredits.readClaudeOrganizationId(accountConfigPath) : Effect.undefined,
      ),
    );
    // Per-instance capabilities cache: keyed on binary + resolved HOME so
    // account-specific probes never share auth metadata across instances.
    // A transient miss may reuse the last account once, but its usage windows keep their age.
    const lastGoodCapabilities = yield* Ref.make<ClaudeCapabilitiesProbe | undefined>(undefined);
    const capabilitiesProbeCache = yield* Cache.makeWith(
      (cacheKey: string) => {
        const usageAccessAllowed = cacheKey.endsWith('\0true');
        const readCachedOrganizationId = usageAccessAllowed
          ? ClaudeResetCredits.readClaudeOrganizationId(accountConfigPath)
          : Effect.undefined;
        return probeClaudeCapabilities(effectiveConfig, processEnv, stateDir, true, {
          onInitialized: (models) =>
            modelRoutes.record(models).pipe(Effect.ensuring(modelRoutes.settle)),
        }).pipe(
          Effect.flatMap((capabilities) =>
            readCachedOrganizationId.pipe(
              Effect.map((workspaceId) => ({
                _tag: 'fresh' as const,
                usageAccessAllowed,
                capabilities:
                  workspaceId === undefined ? capabilities : { ...capabilities, workspaceId },
              })),
            ),
          ),
          Effect.tap(({ capabilities }) => Ref.set(lastGoodCapabilities, capabilities)),
          Effect.ensuring(modelRoutes.settle),
          Effect.catch((error) =>
            Ref.getAndSet(lastGoodCapabilities, undefined).pipe(
              Effect.flatMap((capabilities) =>
                capabilities === undefined
                  ? Effect.fail(error)
                  : readCachedOrganizationId.pipe(
                      Effect.flatMap((workspaceId) =>
                        workspaceId === capabilities.workspaceId
                          ? Effect.succeed({
                              _tag: 'fallback' as const,
                              usageAccessAllowed,
                              capabilities: withoutUsage(capabilities),
                            })
                          : Effect.fail(error),
                      ),
                    ),
              ),
            ),
          ),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        );
      },
      {
        capacity: 1,
        timeToLive: (exit) =>
          shouldCacheClaudeCapabilitiesProbe(exit) ? CAPABILITIES_PROBE_TTL : Duration.zero,
      },
    );
    const capabilitiesCacheKey = yield* makeClaudeCapabilitiesCacheKey(
      effectiveConfig,
      stateDir,
      processEnv,
    );
    // A probe holds the organization ID only if access was allowed, so a changed answer probes again.
    const resolveCapabilities = usageAccess.pipe(
      Effect.flatMap((allowed) =>
        Cache.get(capabilitiesProbeCache, `${capabilitiesCacheKey}\0${allowed}`),
      ),
      Effect.map((result) => result.capabilities),
    );

    const checkProvider = catalogService.refreshInBackground.pipe(
      Effect.andThen(
        modelCatalog.pipe(
          Effect.flatMap((catalog) =>
            checkClaudeProviderStatus(
              effectiveConfig,
              () => resolveCapabilities,
              processEnv,
              stateDir,
              catalog,
              scopedLimitNames,
              // Reset credits need Claude's sign-in token, which Consola reads only with usage access.
              (version) =>
                usageAccess.pipe(
                  Effect.flatMap((allowed) =>
                    allowed
                      ? ClaudeResetCredits.readClaudeResetCredits(configDir, version)
                      : Effect.undefined,
                  ),
                  Effect.provideService(HttpClient.HttpClient, httpClient),
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                  Effect.provideService(Path.Path, path),
                ),
            ),
          ),
          Effect.tap((provider) =>
            provider.auth.status === 'unauthenticated'
              ? Cache.invalidateAll(capabilitiesProbeCache)
              : Effect.void,
          ),
          Effect.map(stampIdentity),
        ),
      ),
      // Disabled, failed version checks and interruption never reach the probe.
      Effect.ensuring(modelRoutes.settle),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

    let readCurrentSnapshot: Effect.Effect<ServerProvider | undefined> = Effect.undefined;
    const checkUsageLimits = Effect.gen(function* () {
      if (!effectiveConfig.enabled) return undefined;
      const current = yield* readCurrentSnapshot;
      const version = current?.version ?? undefined;
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const probed = yield* probeClaudeCapabilities(
        effectiveConfig,
        processEnv,
        stateDir,
        'usageOnly',
      ).pipe(Effect.result);
      if (probed._tag === 'Failure') {
        return makeUnavailableUsageLimits({ checkedAt, reason: 'probeFailed' });
      }
      const capabilities = probed.success;
      const usesSavedOAuth =
        Boolean(capabilities.subscriptionType) &&
        !capabilities.apiKeySource &&
        !processEnv.CLAUDE_CODE_OAUTH_TOKEN?.trim();
      const workspaceId = usesSavedOAuth ? yield* readOrganizationId : undefined;
      const auth =
        capabilities.email || workspaceId
          ? {
              ...(capabilities.email ? { email: capabilities.email } : {}),
              ...(workspaceId ? { workspaceId } : {}),
            }
          : undefined;
      const switchedAccount =
        (capabilities.email !== undefined &&
          current?.auth.email !== undefined &&
          capabilities.email.toLowerCase() !== current.auth.email.toLowerCase()) ||
        (workspaceId !== undefined &&
          current?.auth.workspaceId !== undefined &&
          workspaceId !== current.auth.workspaceId);
      if (switchedAccount) {
        yield* Ref.set(lastGoodCapabilities, undefined);
        yield* Cache.invalidateAll(capabilitiesProbeCache);
      }
      if (!capabilities.usage) {
        return {
          usageLimits: makeUnavailableUsageLimits({ checkedAt, reason: 'probeFailed' }),
          ...(auth ? { auth } : {}),
        };
      }
      const usageLimits = yield* recordClaudeUsageResponse(scopedLimitNames, {
        response: capabilities.usage,
        checkedAt: capabilities.usageCheckedAt ?? checkedAt,
      });
      // Reset credits need Claude's sign-in token, which Consola reads only with usage access.
      const resetCredits =
        usesSavedOAuth && !usageLimits.unavailable && version && (yield* usageAccess)
          ? yield* ClaudeResetCredits.readClaudeResetCredits(configDir, version)
          : undefined;
      return {
        usageLimits: resetCredits ? { ...usageLimits, resetCredits } : usageLimits,
        ...(auth ? { auth } : {}),
      };
    }).pipe(
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<ClaudeSettings>>({
      resolveMaintenance,
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        modelCatalog.pipe(
          Effect.flatMap((catalog) => makePendingClaudeProvider(settings.provider, catalog)),
          Effect.map(stampIdentity),
        ),
      checkProvider,
      checkUsageLimits,
      invalidateUsageCache: Cache.invalidateAll(capabilitiesProbeCache),
      enrichSnapshot: ({ settings, snapshot, publishSnapshot }) =>
        resolveMaintenance().pipe(
          Effect.flatMap((maintenanceCapabilities) =>
            enrichProviderSnapshotWithVersionAdvisory(snapshot, maintenanceCapabilities, {
              enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
            }),
          ),
          Effect.flatMap((enrichedSnapshot) =>
            modelCatalog.pipe(
              Effect.map((catalog) =>
                scopeClaudeUpgradeMessageToChannel(catalog, enrichedSnapshot),
              ),
            ),
          ),
          Effect.provideService(HttpClient.HttpClient, httpClient),
          Effect.provideService(ProviderLatestVersions.ProviderLatestVersions, latestVersions),
          Effect.flatMap((enrichedSnapshot) => publishSnapshot(enrichedSnapshot)),
        ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: `Failed to build Claude snapshot: ${cause.message ?? String(cause)}`,
            cause,
          }),
      ),
    );
    readCurrentSnapshot = snapshot.getSnapshot;

    // Same rules as Codex: serialised on the config directory that holds the
    // login, one request id kept until Claude answers (a cooldown or rate
    // limit is an answer), then a re-probe.
    const consumeResetCredit: NonNullable<ProviderInstance['consumeResetCredit']> = Effect.fn(
      'ClaudeDriver.consumeResetCredit',
    )(
      function* (creditId) {
        const current = yield* snapshot.getSnapshot;
        const credits = current.usageLimits?.resetCredits;
        const grantId =
          creditId === undefined
            ? credits?.nextCreditId
            : credits?.options?.some((option) => option.creditId === creditId)
              ? creditId
              : undefined;
        if (!grantId || !current.version) return 'noCredit' as const;
        const version = current.version;
        return yield* resetCreditCoordinator.redeem(
          configDir,
          (requestId) =>
            ClaudeResetCredits.consumeClaudeResetCredit({
              configDir,
              accountConfigPath,
              version,
              grantId,
              requestId,
            }),
          ClaudeResetCredits.isSettledClaudeResetCreditFailure,
        );
      },
      Effect.provideService(HttpClient.HttpClient, httpClient),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail:
              cause._tag === 'ClaudeResetCreditError'
                ? cause.message
                : 'Claude could not redeem the reset.',
            cause,
          }),
      ),
      Effect.tap((outcome) =>
        ResetCreditCoordinator.refreshAfterRedemption({
          outcome,
          getSnapshot: snapshot.getSnapshot,
          refresh: Cache.invalidateAll(capabilitiesProbeCache).pipe(
            Effect.andThen(snapshot.refresh),
          ),
        }).pipe(
          Effect.filterOrFail(
            (confirmed) => confirmed,
            () =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail:
                  'The reset was applied, but Claude could not confirm the new limits. Refresh to check.',
              }),
          ),
        ),
      ),
    );

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity: {
        ...fallbackContinuationIdentity,
        continuationKey: continuationGroupKey,
      },
      displayName,
      accentColor,
      enabled,
      snapshot,
      invalidateCaches: Cache.invalidateAll(capabilitiesProbeCache),
      workspaceRescans: Stream.fromQueue(workspaceRescans),
      // Unreadable settings report no limit; the thread's own notice covers a refused mode.
      runtimeModeLimitsForCwd: (cwd: string) =>
        resolveClaudeModeAvailability({
          settings: effectiveConfig,
          homePath: configDir,
          customHome,
          cwd,
          fileSystem,
          path,
        }).pipe(
          Effect.map((availability) =>
            availability.autoDisabledBy === undefined
              ? []
              : [{ mode: 'auto' as const, reason: availability.autoDisabledBy }],
          ),
          Effect.orElseSucceed(() => []),
          Effect.provideService(HostProcess.HomeDirectory, homeDirectory),
        ),
      snapshotForCwd: (cwd: string) =>
        snapshot.getSnapshot.pipe(
          Effect.flatMap((machineSnapshot) =>
            probeClaudeWorkspaceSnapshot(effectiveConfig, machineSnapshot, cwd, processEnv),
          ),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      orchestrationAdapter,
      textGeneration,
      consumeResetCredit,
    } satisfies ProviderInstance;
  }),
};
