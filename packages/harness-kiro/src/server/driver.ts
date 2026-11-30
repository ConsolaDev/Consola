import { TextGenerationError } from '@consola/harness-core';
import { ProviderDriverKind } from '@consola/conversation';
import { KiroSettings } from '../settings.ts';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';

import type * as ProviderHost from '@consola/harness-core/server/ProviderHost';
import { defaultProviderContinuationIdentity } from '@consola/harness-core/server/driver';
import type { ProviderDriver, ProviderInstance } from '@consola/harness-core/server/driver';
import { ProviderDriverError } from '@consola/harness-core/server/errors';
import { mergeProviderInstanceEnvironment } from '@consola/harness-core/server/instanceEnvironment';
import { expandHomePath } from '@consola/harness-core/server/pathExpansion';
import { withInstanceIdentity } from '@consola/harness-core/server/instanceIdentity';
import { makeManualOnlyProviderMaintenanceCapabilities } from '@consola/harness-core/server/maintenanceResolver';
import { makeManagedServerProvider } from '@consola/harness-core/server/managedProvider';
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
} from '@consola/harness-core/server/snapshotSettings';
import type { ProviderSnapshotSettings } from '@consola/harness-core/server/snapshotSettings';
import type { ProviderTextGeneration } from '@consola/harness-core/server/textGeneration';
import { makeKiroAdapterV2Driver } from './adapter.ts';
import type { KiroAdapterV2DriverEnv } from './adapter.ts';
import {
  buildInitialKiroProviderSnapshot,
  checkKiroProviderStatus,
  kiroDefaultModelId,
} from './status.ts';

const DRIVER_KIND = ProviderDriverKind.make('kiro');
const decodeKiroSettings = Schema.decodeSync(KiroSettings);
// Kiro updates itself in the background (`kiro-cli update` reports only), so
// Consola offers no one-click update.
const MAINTENANCE = makeManualOnlyProviderMaintenanceCapabilities({
  provider: DRIVER_KIND,
  packageName: null,
});

const unsupportedTextGeneration: ProviderTextGeneration = (() => {
  const unsupported = (operation: string) =>
    Effect.fail(
      new TextGenerationError({
        operation,
        detail: 'Kiro does not provide application text generation.',
      }),
    );
  return {
    generateCommitMessage: () => unsupported('generateCommitMessage'),
    generatePrContent: () => unsupported('generatePrContent'),
    generateBranchName: () => unsupported('generateBranchName'),
    generateThreadTitle: () => unsupported('generateThreadTitle'),
    generateReviewGuide: () => unsupported('generateReviewGuide'),
    generateTranscriptionPostProcessing: () => unsupported('generateTranscriptionPostProcessing'),
  };
})();

export type KiroDriverEnv =
  | KiroAdapterV2DriverEnv
  | ChildProcessSpawner.ChildProcessSpawner
  | SecureRandom.SecureRandom
  | ProviderHost.ProviderHost;

export const KiroDriver: ProviderDriver<KiroSettings, KiroDriverEnv> = {
  driverKind: DRIVER_KIND,
  metadata: {
    displayName: 'Kiro',
    supportsMultipleInstances: true,
  },
  configSchema: KiroSettings,
  defaultConfig: (): KiroSettings => decodeKiroSettings({}),
  create: Effect.fn('KiroDriver.create')(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const crypto = yield* SecureRandom.SecureRandom;
    const processEnv = yield* mergeProviderInstanceEnvironment(
      environment,
      yield* HostProcess.Environment,
    );
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const effectiveConfig = {
      ...config,
      enabled,
      binaryPath: expandHomePath(config.binaryPath, yield* HostProcess.HomeDirectory),
    } satisfies KiroSettings;
    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(effectiveConfig);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<KiroSettings>>({
      resolveMaintenance: () => Effect.succeed(MAINTENANCE),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: (settings) =>
        buildInitialKiroProviderSnapshot(settings.provider).pipe(Effect.map(stampIdentity)),
      checkProvider: checkKiroProviderStatus(effectiveConfig, processEnv).pipe(
        Effect.map(stampIdentity),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.provideService(SecureRandom.SecureRandom, crypto),
      ),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            // The cause keeps the failure; the detail reaches the snapshot, so it stays fixed.
            detail: 'Failed to build Kiro snapshot.',
            cause,
          }),
      ),
    );

    // "Kiro default" selects the default the snapshot read from Kiro's model list.
    const orchestrationAdapter = yield* makeKiroAdapterV2Driver(
      snapshot.getSnapshot.pipe(Effect.map((current) => kiroDefaultModelId(current.models))),
    )
      .create({
        instanceId,
        displayName,
        accentColor,
        environment,
        enabled,
        config: effectiveConfig,
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new ProviderDriverError({
              driver: DRIVER_KIND,
              instanceId,
              detail: 'Failed to build Kiro orchestration adapter.',
              cause,
            }),
        ),
      );

    return {
      instanceId,
      driverKind: DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration: unsupportedTextGeneration,
    } satisfies ProviderInstance;
  }),
};
