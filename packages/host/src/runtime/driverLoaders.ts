import { acpRegistryClient } from '@consola/harness-acp-registry/client';
import { claudeClient } from '@consola/harness-claude/client';
import { codexClient } from '@consola/harness-codex/client';
import { openCodeClient } from '@consola/harness-opencode/client';
import { piClient } from '@consola/harness-pi/client';
import type {
  AnyProviderDriver,
  ProviderDriverMetadata,
} from '@consola/harness-core/server/driver';
import * as ServerConfig from '@consola/orchestration/config.ts';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import * as Scope from 'effect/Scope';
import * as Semaphore from 'effect/Semaphore';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { withoutCliCredentialsDriver } from './credentials.ts';
import {
  DRIVER_KIND_BY_HARNESS,
  HARNESS_BY_DRIVER_KIND,
  registerAcpKnowledge,
  registerClaudeKnowledge,
  registerCodexKnowledge,
} from './harnessKnowledge.ts';

/**
 * Loads one harness's guarded driver on demand via a string-literal dynamic import so esbuild
 * wraps each harness's `/server` module in a lazy thunk and unused harnesses are never evaluated
 * at startup. Also registers the harness's failure and manifest hooks.
 */
export const loadHostDriver = (
  harness: SessionSpec['harness'],
): Effect.Effect<AnyProviderDriver<never>> =>
  Effect.promise(async (): Promise<AnyProviderDriver<never>> => {
    switch (harness) {
      case 'claude': {
        const mod = await import('@consola/harness-claude/server');
        registerClaudeKnowledge({
          refusedBeforePrompt: mod.claudeRefusedBeforePrompt,
          hasValidManifestAdapters: mod.hasValidClaudeManifestAdapters,
        });
        return withoutCliCredentialsDriver(mod.ClaudeDriver) as unknown as AnyProviderDriver<never>;
      }
      case 'codex': {
        const mod = await import('@consola/harness-codex/server');
        registerCodexKnowledge({
          outcomeUnknown: mod.codexOutcomeUnknown,
          failureCode: mod.codexFailureCode,
        });
        return withoutCliCredentialsDriver(mod.CodexDriver) as unknown as AnyProviderDriver<never>;
      }
      case 'opencode': {
        const mod = await import('@consola/harness-opencode/server');
        return withoutCliCredentialsDriver(
          mod.OpenCodeDriver,
        ) as unknown as AnyProviderDriver<never>;
      }
      case 'pi': {
        const mod = await import('@consola/harness-pi/server');
        return withoutCliCredentialsDriver(mod.PiDriver) as unknown as AnyProviderDriver<never>;
      }
      case 'acp': {
        const mod = await import('@consola/harness-acp-registry/server');
        registerAcpKnowledge({
          nativeSessionLoadFailed: mod.acpNativeSessionLoadFailed,
        });
        return withoutCliCredentialsDriver(
          mod.AcpRegistryDriver,
        ) as unknown as AnyProviderDriver<never>;
      }
    }
  });

const NO_MANAGED_CODEX = 'The host never runs managed Codex.';

/**
 * The infrastructure layer a single harness's driver needs, loaded on demand via string-literal
 * dynamic imports so unused harnesses never load or initialize their runtime services.
 *
 * - `claude`: `ClaudeAdapterV2.layerQueryRunner`
 * - `codex`: `CodexAdapterV2.layerAppServerClientFactory`, `CodexInstallation.layerLazy`, and a
 *   no-op `CodexManagedTokenBroker` (the host never runs managed Codex, avoiding temp dir and
 *   Unix socket creation on every boot)
 * - `opencode`: `OpenCodeRuntime.layer` over `OpenCodeServerLedger.layer`
 * - `acp`: `AcpRegistrySupport.layerFromHost`
 * - `pi`: empty
 */
export const layerHarnessInfrastructure = (
  harness: SessionSpec['harness'],
): Layer.Layer<never, never, never> => {
  switch (harness) {
    case 'claude':
      return Layer.unwrap(
        Effect.promise(async () => {
          const mod = await import('@consola/harness-claude/server');
          return Layer.orDie(mod.ClaudeAdapterV2.layerQueryRunner) as unknown as Layer.Layer<
            never,
            never,
            never
          >;
        }),
      );
    case 'codex':
      return Layer.unwrap(
        Effect.promise(async () => {
          const mod = await import('@consola/harness-codex/server');
          const layerNoManagedTokenBroker = Layer.succeed(
            mod.CodexManagedTokenBroker.CodexManagedTokenBroker,
            mod.CodexManagedTokenBroker.CodexManagedTokenBroker.of({
              endpoint: Effect.die(new Error(NO_MANAGED_CODEX)),
              awaitIdle: Effect.void,
            }),
          );
          return Layer.orDie(
            Layer.mergeAll(
              mod.CodexAdapterV2.layerAppServerClientFactory,
              mod.CodexInstallation.CodexInstallation.layerLazy,
              layerNoManagedTokenBroker,
            ),
          ) as unknown as Layer.Layer<never, never, never>;
        }),
      );
    case 'opencode':
      return Layer.unwrap(
        Effect.promise(async () => {
          const [runtimeMod, ledgerMod] = await Promise.all([
            import('@consola/harness-opencode/server/OpenCodeRuntime'),
            import('@consola/harness-opencode/server/OpenCodeServerLedger'),
          ]);
          return Layer.orDie(
            runtimeMod.layer.pipe(
              Layer.provide(
                Layer.unwrap(
                  Effect.gen(function* () {
                    const config = yield* ServerConfig.ServerConfig;
                    return ledgerMod.layer({ stateDir: config.stateDir });
                  }),
                ),
              ),
            ),
          ) as unknown as Layer.Layer<never, never, never>;
        }),
      );
    case 'acp':
      return Layer.unwrap(
        Effect.promise(async () => {
          const mod = await import('@consola/harness-acp-registry/server/AcpRegistrySupport');
          return Layer.orDie(mod.layerFromHost) as unknown as Layer.Layer<never, never, never>;
        }),
      );
    case 'pi':
      return Layer.empty;
  }
};

/**
 * Infrastructure for an explicit driver list (used by test seams): loads only the harnesses named
 * by `drivers`.
 */
export const layerInfrastructureForDrivers = (
  drivers: ReadonlyArray<AnyProviderDriver<never>>,
): Layer.Layer<never, never, never> => {
  const harnesses = new Set<SessionSpec['harness']>();
  for (const driver of drivers) {
    const harness = HARNESS_BY_DRIVER_KIND[driver.driverKind];
    if (harness !== undefined) harnesses.add(harness);
  }
  const layers = [...harnesses].map(layerHarnessInfrastructure);
  if (layers.length === 0) return Layer.empty;
  return Layer.mergeAll(
    ...(layers as [Layer.Layer<never, never, never>, ...Array<Layer.Layer<never, never, never>>]),
  );
};

interface LazyDriverSpec {
  readonly harness: SessionSpec['harness'];
  readonly client: {
    readonly label: string;
    readonly settingsSchema: Schema.Codec<unknown, unknown>;
  };
  readonly metadata?: Partial<ProviderDriverMetadata>;
}

const LAZY_DRIVER_SPECS: readonly LazyDriverSpec[] = [
  { harness: 'codex', client: codexClient },
  { harness: 'claude', client: claudeClient },
  { harness: 'opencode', client: openCodeClient },
  { harness: 'pi', client: piClient },
  { harness: 'acp', client: acpRegistryClient, metadata: { snapshotOmitsDisplayName: true } },
];

/**
 * Lightweight driver proxies for multi-harness compositions (`fromSettings: true`, such as the
 * machine host). Metadata and settings schemas come solely from each harness's `/client` entry so
 * booting with no configured instances evaluates zero harness `/server` modules. On the first
 * `create` for a harness, its guarded driver and infrastructure layer are loaded and built once
 * into `compositionScope`.
 */
export const makeLazyHostDrivers = (
  compositionScope: Scope.Scope,
): Effect.Effect<ReadonlyArray<AnyProviderDriver<never>>> =>
  Effect.gen(function* () {
    const loaded = new Map<
      SessionSpec['harness'],
      {
        readonly driver: AnyProviderDriver<never>;
        readonly infra: Context.Context<never>;
      }
    >();
    const locks: Record<SessionSpec['harness'], Semaphore.Semaphore> = {
      codex: yield* Semaphore.make(1),
      claude: yield* Semaphore.make(1),
      opencode: yield* Semaphore.make(1),
      pi: yield* Semaphore.make(1),
      acp: yield* Semaphore.make(1),
    };

    const ensureLoaded = (harness: SessionSpec['harness'], baseContext: Context.Context<never>) => {
      const existing = loaded.get(harness);
      if (existing !== undefined) return Effect.succeed(existing);
      const lock = locks[harness];
      return lock.withPermits(1)(
        Effect.gen(function* () {
          const cached = loaded.get(harness);
          if (cached !== undefined) return cached;
          const driver = yield* loadHostDriver(harness);
          const infraLayer = layerHarnessInfrastructure(harness);
          const infra = yield* Layer.build(infraLayer).pipe(
            Effect.provideContext(baseContext),
            Scope.provide(compositionScope),
          );
          const entry = { driver, infra };
          loaded.set(harness, entry);
          return entry;
        }),
      );
    };

    return LAZY_DRIVER_SPECS.map((spec): AnyProviderDriver<never> => {
      const decodeDefault = Schema.decodeUnknownSync(spec.client.settingsSchema);
      return {
        driverKind: DRIVER_KIND_BY_HARNESS[spec.harness],
        metadata: {
          displayName: spec.client.label,
          supportsMultipleInstances: true,
          hasDefaultInstance: false,
          ...spec.metadata,
        },
        configSchema: spec.client.settingsSchema as AnyProviderDriver<never>['configSchema'],
        defaultConfig: () => decodeDefault({}),
        create: Effect.fn(`HostLazyDriver.${spec.harness}.create`)(function* (input) {
          const callerContext = yield* Effect.context<Scope.Scope>();
          const { driver, infra } = yield* ensureLoaded(spec.harness, callerContext);
          return yield* driver
            .create(input)
            .pipe(Effect.provideContext(Context.merge(callerContext, infra)));
        }),
      };
    });
  });
