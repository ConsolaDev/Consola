import { secretSettingsFields } from '@consola/harness-core';
import type { ProviderClientDefinition } from '@consola/harness-core/client';
import * as Context from 'effect/Context';

/**
 * A harness's settings form, as its client entry defines it (`claudeClient`, `codexClient`, …):
 * its driver kind, the label people see, its settings schema and whether it has a default
 * instance. t3's server listed every harness's itself; the orchestration names no harness, so
 * the host hands in the forms of the harnesses it registers.
 */
export type ProviderSettingsForm = Pick<
  ProviderClientDefinition,
  'driverKind' | 'label' | 'settingsSchema' | 'hasDefaultInstance'
> & {
  /**
   * A secret field and the field naming the address it is sent to (OpenCode's `serverPassword`,
   * sent to its `serverUrl`): a saved secret goes only to the address it was saved for, so a
   * change of address clears it (`withoutRedirectedSecrets`).
   */
  readonly secretDestination?: readonly [secret: string, url: string];
};

/**
 * The settings forms of the harnesses the host registers. Two things read them: which settings
 * fields of an instance are secrets (kept out of the settings file and redacted for clients,
 * `settingsSecrets.ts`), and which drivers a managed policy may name (`policy/managedProviders.ts`).
 * A driver with no form here has no secret fields and is unknown to a policy, so a host must hand
 * in a form for every driver it registers (the host's tests check it does).
 */
export class ProviderSettingsCatalog extends Context.Reference<ReadonlyArray<ProviderSettingsForm>>(
  '@consola/orchestration/provider/ProviderSettingsCatalog',
  { defaultValue: () => [] },
) {}

/** Each driver's secret field and the field naming where it is sent, by driver kind. */
export type ProviderSecretDestinations = ReadonlyMap<
  string,
  readonly [secret: string, url: string]
>;

export const providerSecretDestinationsOf = (
  catalog: ReadonlyArray<ProviderSettingsForm>,
): ProviderSecretDestinations =>
  new Map(
    catalog.flatMap((form) =>
      form.secretDestination === undefined
        ? []
        : [[form.driverKind, form.secretDestination] as const],
    ),
  );

/** Each driver's secret settings fields, by driver kind. */
export type ProviderSecretFields = ReadonlyMap<string, ReadonlyArray<string>>;

export const providerSecretFieldsOf = (
  catalog: ReadonlyArray<ProviderSettingsForm>,
): ProviderSecretFields =>
  new Map(
    catalog.map((form) => [form.driverKind, secretSettingsFields(form.settingsSchema)] as const),
  );
