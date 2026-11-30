// Consola's file (42.14, CON-182). A managed policy acts on the drivers the host registers, read
// from their settings forms (`ProviderSettingsCatalog`). A policy written for a machine with more
// harnesses names drivers the host never hydrates: what it says of them is skipped with a
// warning, as a saved instance of such a driver is, and the rest still applies.
import { assert, describe, it } from '@effect/vitest';
import { ProviderDriverKind } from '@consola/conversation';
import { ManagedPolicyDocument } from '../contracts/index.ts';
import type { ManagedProviderLimits } from '../contracts/index.ts';
import * as Effect from 'effect/Effect';
import * as Logger from 'effect/Logger';
import * as Schema from 'effect/Schema';

import * as ProviderSettingsCatalog from '../provider/ProviderSettingsCatalog.ts';
import type { ProviderSettingsForm } from '../provider/ProviderSettingsCatalog.ts';
import { fromDocument } from './ManagedPolicy.ts';
import { makeManagedProviders } from './managedProviders.ts';

const SPROCKET = ProviderDriverKind.make('sprocketAgent');
const CURSOR = ProviderDriverKind.make('cursor');

/** The one harness this host registers, a form of the shape a harness's client entry gives. */
const CATALOG: readonly ProviderSettingsForm[] = [
  {
    driverKind: SPROCKET,
    label: 'Sprocket',
    settingsSchema: Schema.Struct({
      binaryPath: Schema.optional(Schema.String),
      launchArgs: Schema.optional(Schema.String),
    }),
  },
];

const limits = (value: unknown): ManagedProviderLimits =>
  Schema.decodeUnknownSync(ManagedPolicyDocument)({
    schemaVersion: 1,
    organization: 'Sprocket',
    limits: { providers: value },
  }).limits?.providers ?? {};

describe('makeManagedProviders', () => {
  it('skips an allowed driver the host does not register, and still allows only the listed ones', () => {
    const result = makeManagedProviders(
      limits({ allowedDrivers: ['sprocketAgent', 'cursor'] }),
      undefined,
      'darwin',
      CATALOG,
    );
    assert.strictEqual(result._tag, 'Valid');
    if (result._tag !== 'Valid') return;
    assert.deepStrictEqual(result.skipped, [
      '"cursor" in allowedDrivers is not a provider this host registers',
    ]);
    assert.isTrue(result.providers.isDriverAllowed(SPROCKET));
    assert.isFalse(result.providers.isDriverAllowed(ProviderDriverKind.make('codex')));
  });

  it("allows none of the host's drivers when the list names only drivers it does not register", () => {
    const result = makeManagedProviders(
      limits({ allowedDrivers: ['cursor'] }),
      undefined,
      'darwin',
      CATALOG,
    );
    assert.strictEqual(result._tag, 'Valid');
    if (result._tag !== 'Valid') return;
    assert.isFalse(result.providers.isDriverAllowed(SPROCKET));
  });

  it('skips a pin of a driver the host does not register, and applies the others', () => {
    const result = makeManagedProviders(
      limits({
        instances: {
          cursor: { locked: true, binaryPath: '/opt/sprocket/cursor-agent' },
          sprocketAgent: { locked: true, binaryPath: '/opt/sprocket/agent' },
        },
      }),
      undefined,
      'darwin',
      CATALOG,
    );
    assert.strictEqual(result._tag, 'Valid');
    if (result._tag !== 'Valid') return;
    assert.deepStrictEqual(result.skipped, [
      '"cursor" in instances is not a provider this host registers',
    ]);
    assert.deepStrictEqual(result.providers.lockedInstanceFields, {
      sprocketAgent: ['config.binaryPath'],
    });
    // No default instance is added for the skipped driver, which no hydration could run.
    const applied = result.providers.applyLimits({ providerInstances: {} } as never);
    assert.deepStrictEqual(Object.keys(applied.providerInstances), ['sprocketAgent']);
    assert.notProperty(applied.providerInstances, CURSOR);
  });

  it("still refuses a pin the host's own driver cannot hold", () => {
    const result = makeManagedProviders(
      limits({
        instances: {
          sprocketAgent: {
            locked: true,
            environment: [
              { name: 'A', value: '1' },
              { name: 'A', value: '2' },
            ],
          },
        },
      }),
      undefined,
      'darwin',
      CATALOG,
    );
    assert.deepStrictEqual(result, {
      _tag: 'Invalid',
      reason: 'instances.sprocketAgent.environment repeats a variable',
    });
  });
});

/** A policy written for a machine with Cursor's harness too, which this host does not register. */
const POLICY_FOR_MORE_HARNESSES = Schema.decodeSync(ManagedPolicyDocument)({
  schemaVersion: 1,
  organization: 'Sprocket',
  limits: {
    providers: {
      allowedDrivers: [SPROCKET, CURSOR],
      instances: { [CURSOR]: { locked: true, binaryPath: '/opt/sprocket/cursor-agent' } },
    },
  },
});

describe('fromDocument', () => {
  it.effect(
    'starts with a policy naming drivers the host does not register, and warns of each',
    () =>
      Effect.gen(function* () {
        const warnings: Array<{ readonly level: string; readonly message: unknown }> = [];
        const policy = yield* fromDocument(
          '/etc/sprocket/policy.json',
          POLICY_FOR_MORE_HARNESSES,
        ).pipe(
          Effect.provideService(ProviderSettingsCatalog.ProviderSettingsCatalog, CATALOG),
          Effect.provide(
            Logger.layer([
              Logger.make(({ logLevel, message }) => {
                warnings.push({ level: logLevel, message });
              }),
            ]),
          ),
        );
        assert.isTrue(policy.providers.isDriverAllowed(SPROCKET));
        assert.deepStrictEqual(
          warnings.map(({ level }) => level),
          ['Warn', 'Warn'],
        );
        const said = JSON.stringify(warnings.map(({ message }) => message));
        assert.include(
          said,
          String.raw`\"cursor\" in allowedDrivers is not a provider this host registers`,
        );
        assert.include(
          said,
          String.raw`\"cursor\" in instances is not a provider this host registers`,
        );
        assert.include(said, '/etc/sprocket/policy.json');
      }),
  );
});
