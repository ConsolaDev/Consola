import type { ServerSettings } from '@t3tools/contracts';
import {
  providerInstanceConfigEnabledFlag,
  resolveProviderInstanceEnabled,
} from '@t3tools/contracts';
import { defaultInstanceIdForDriver } from '@consola/harness-core';
import type { ProviderInstanceConfig, ProviderInstanceConfigMap } from '@consola/harness-core';
import type { ProviderInstanceId } from '@consola/conversation';
import * as NodeUtil from 'node:util';

import type { AnyProviderDriver } from '@consola/harness-core/server/driver';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as ProviderContinuationRequests from '@consola/harness-core/server/ProviderContinuationRequests';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';

import * as ManagedProviders from '../policy/managedProviders.ts';
import * as Settings from '../serverSettings.ts';
import * as SecretResolver from '../secrets/SecretResolver.ts';
import * as ProviderInstanceRegistry from './ProviderInstanceRegistry.ts';
import * as ProviderInstanceRegistryMutator from './ProviderInstanceRegistryMutator.ts';
import * as ProviderOrchestrationAdapterInfrastructure from './ProviderOrchestrationAdapterInfrastructure.ts';
import * as ProviderSettingsCatalog from './ProviderSettingsCatalog.ts';

/**
 * What the hydration reads of a driver the host hands it: its kind and whether it has a default
 * instance. The orchestration names no driver of its own (t3's `builtInDrivers.ts` is gone): the
 * host registers the harnesses and hands their drivers in.
 */
export type HydratedDriver = Pick<AnyProviderDriver<never>, 'driverKind' | 'metadata'>;

export const deriveProviderInstanceConfigMap = (
  settings: ServerSettings,
  drivers: ReadonlyArray<HydratedDriver>,
): ProviderInstanceConfigMap => {
  const merged: Record<string, ProviderInstanceConfig> = { ...settings.providerInstances };

  for (const driver of drivers) {
    if (driver.metadata.hasDefaultInstance === false) continue;
    const instanceId = defaultInstanceIdForDriver(driver.driverKind);
    if (instanceId in merged) continue;
    merged[instanceId] = { driver: driver.driverKind };
  }

  // Probe project-enabled instances even if disabled machine-wide; project threads can still route to them.
  for (const overrides of Object.values(settings.projectSettingsOverrides)) {
    for (const [rawInstanceId, projectOverride] of Object.entries(
      overrides?.providerInstances ?? {},
    )) {
      if (projectOverride.enabled !== true) continue;
      const instanceId = rawInstanceId as ProviderInstanceId;
      const existing = merged[instanceId];
      if (existing === undefined || resolveProviderInstanceEnabled(existing)) continue;
      merged[instanceId] = {
        ...existing,
        enabled: true,
        ...(providerInstanceConfigEnabledFlag(existing.config) === false
          ? { config: { ...(existing.config as Record<string, unknown>), enabled: true } }
          : {}),
      };
    }
  }

  return merged as ProviderInstanceConfigMap;
};

// A label is display-only, so only kind and config can change what a vault returns.
const vaultConfigs = (settings: ServerSettings) =>
  Object.entries(settings.secretProviders).map(([id, { kind, config }]) => [id, kind, config]);

/**
 * The instances the settings derive for `drivers`, less those `includes` leaves out (every one
 * when it is left out): what `layer` hydrates, and what `layerSettingsWatcher` reconciles to.
 */
export const includedProviderInstanceConfigMap = (
  settings: ServerSettings,
  drivers: ReadonlyArray<HydratedDriver>,
  includes?: (instance: ProviderInstanceConfig) => boolean,
): ProviderInstanceConfigMap =>
  Object.fromEntries(
    Object.entries(deriveProviderInstanceConfigMap(settings, drivers)).filter(
      ([, entry]) => includes?.(entry) ?? true,
    ),
  );

/**
 * Re-hydrates the registry from the settings each time they change, keeping to the instances
 * `includes` lets in, as `layer` does. The session host does not compose it (a session's
 * settings are its own and do not change under it); the machine host does, since it writes the
 * person's harnesses into the settings as they come (`packages/host/AGENTS.md`).
 */
export const layerSettingsWatcher = (
  settingsChanges: Stream.Stream<ServerSettings>,
  // The settings the registry was built from: a change queued during startup differs from these.
  initialSettings: ServerSettings | undefined,
  drivers: ReadonlyArray<HydratedDriver>,
  includes?: (instance: ProviderInstanceConfig) => boolean,
) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const mutator = yield* ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator;
      const serverSettings = yield* Settings.ServerSettingsService;
      let secretProviders = initialSettings && vaultConfigs(initialSettings);
      yield* settingsChanges.pipe(
        Stream.runForEach(() =>
          // The subscription predates the seed read, so a queued change can be
          // older than the seed. A failed current read must leave the registry intact.
          serverSettings.getSettings.pipe(
            Effect.flatMap((current) =>
              Effect.gen(function* () {
                yield* mutator.reconcile(
                  includedProviderInstanceConfigMap(current, drivers, includes),
                );
                // Reconcile leaves instances parked on an unreadable secret alone,
                // and a corrected secret provider is what can make them readable.
                const next = vaultConfigs(current);
                if (!NodeUtil.isDeepStrictEqual(secretProviders, next)) {
                  secretProviders = next;
                  yield* mutator.reloadSecrets();
                }
              }),
            ),
            Effect.catchCause((cause) =>
              Effect.logError('ProviderInstanceRegistry reconcile failed', cause),
            ),
          ),
        ),
        Effect.forkScoped,
      );
    }),
  );

export interface ProviderInstanceRegistryHydrationOptions<R, ROut, E, RIn> {
  /** The drivers the host registers. Only their instances run; nothing else can be hydrated. */
  readonly drivers: ReadonlyArray<AnyProviderDriver<R>>;
  /**
   * What the drivers' adapters need that only their harnesses make (Claude's query runner,
   * Codex's app-server client factory, the ACP registry's catalog), built by the host.
   */
  readonly infrastructure: Layer.Layer<ROut, E, RIn>;
  /** Which of the instances the settings derive are hydrated; every one when left out. */
  readonly includes?: (instance: ProviderInstanceConfig) => boolean;
}

/**
 * The provider instances, from the settings, for the drivers the host hands in: t3's hydration,
 * less its built-in driver list. Drivers launch from the host environment, minus launch overrides
 * a managed policy ignores; instances of drivers the policy leaves out stay listed, as
 * unavailable, so their threads explain why instead of losing their provider.
 */
export const layer = <R, ROut, E, RIn>(
  options: ProviderInstanceRegistryHydrationOptions<R, ROut, E, RIn>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const serverSettings = yield* Settings.ServerSettingsService;
      const settings = yield* serverSettings.getSettings;
      const catalog = yield* ProviderSettingsCatalog.ProviderSettingsCatalog;
      const configMap = includedProviderInstanceConfigMap(
        settings,
        options.drivers,
        options.includes,
      );
      const hostEnvironment = ManagedProviders.providerHostEnvironment(
        serverSettings.managedPolicy,
        yield* HostProcess.Environment,
      );
      return ProviderInstanceRegistry.layer({
        drivers: options.drivers,
        configMap,
        blockedReason: (driver) =>
          ManagedProviders.disallowedDriverReason(serverSettings.managedPolicy, driver, catalog),
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            options.infrastructure,
            ProviderOrchestrationAdapterInfrastructure.layerIdAllocator,
            // The same reference the runtime layer uses, so both share one request queue.
            ProviderContinuationRequests.layer,
          ),
        ),
        Layer.provide(Layer.succeed(HostProcess.Environment, hostEnvironment)),
        Layer.provide(SecretResolver.layer),
      );
    }),
  );
