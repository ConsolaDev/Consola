// Shared with the client settings form; keep schema code browser-safe.
import {
  CustomModelSetting,
  makeProviderSettingsSchema,
  secretSetting,
  SettingsSecretValue,
} from '@consola/harness-core';
import type {
  ProviderSettingsFormAnnotation,
  ProviderSettingsFormOption,
} from '@consola/harness-core';
import { TrimmedString } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

export const ANTIGRAVITY_AUTH_METHODS = [
  { value: 'oauth-personal', label: 'Google account' },
  { value: 'oauth-business', label: 'Gemini Enterprise' },
  { value: 'gemini-api-key', label: 'Gemini API key' },
  { value: 'agent-platform', label: 'Agent Platform (Vertex AI)' },
] as const satisfies readonly ProviderSettingsFormOption[];
export const AntigravityAuthMethod = Schema.Literals(
  ANTIGRAVITY_AUTH_METHODS.map((method) => method.value),
);
export type AntigravityAuthMethod = typeof AntigravityAuthMethod.Type;
const antigravityGcpFieldVisibility = {
  field: 'authMethod',
  values: ['oauth-business', 'agent-platform'],
} satisfies ProviderSettingsFormAnnotation['visibleWhen'];

export const AntigravitySettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    authMethod: AntigravityAuthMethod.pipe(
      Schema.withDecodingDefault(Effect.succeed('oauth-personal' as const)),
      Schema.annotateKey({
        title: 'Sign-in method',
        description:
          'Google account and Gemini Enterprise use your existing plan. Gemini API key and Agent Platform charge per use to your key or Google Cloud project.',
        providerSettingsForm: {
          control: 'select',
          options: ANTIGRAVITY_AUTH_METHODS,
          clearWhenEmpty: 'omit',
        },
      }),
    ),
    apiKey: SettingsSecretValue.pipe(
      secretSetting,
      Schema.withDecodingDefault(Effect.succeed('')),
      Schema.annotateKey({
        title: 'API key',
        description: 'Gemini or Vertex AI express key. Stored separately on the host.',
        providerSettingsForm: {
          control: 'password',
          placeholder: 'Optional',
          clearWhenEmpty: 'omit',
          visibleWhen: { field: 'authMethod', values: ['gemini-api-key', 'agent-platform'] },
        },
      }),
    ),
    gcpProject: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed('')),
      Schema.annotateKey({
        title: 'GCP project',
        description:
          'Required for Gemini Enterprise. Agent Platform uses it when no API key is set.',
        providerSettingsForm: {
          placeholder: 'my-project-id',
          clearWhenEmpty: 'omit',
          visibleWhen: antigravityGcpFieldVisibility,
        },
      }),
    ),
    gcpLocation: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed('')),
      Schema.annotateKey({
        title: 'GCP location',
        description: 'Region for Gemini Enterprise or Agent Platform.',
        providerSettingsForm: {
          placeholder: 'us-central1',
          clearWhenEmpty: 'omit',
          visibleWhen: antigravityGcpFieldVisibility,
        },
      }),
    ),
    binaryPath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed('')),
      Schema.annotateKey({
        title: 'Binary path',
        description: 'Custom ACP executable. Leave empty to select automatically.',
        providerSettingsForm: { placeholder: 'Automatic', clearWhenEmpty: 'persist' },
      }),
    ),
    /** Run the installed `agy` CLI against its own profile and login instead of a managed profile. */
    useCliProfile: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    /** Optional `GEMINI_HOME` override when `useCliProfile` is enabled (empty uses ambient `~/.gemini`). */
    homePath: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed('')),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    /** Optional extra CLI flags passed to `agy acp` when `useCliProfile` is enabled. */
    launchArgs: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed('')),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  { order: ['authMethod', 'apiKey', 'gcpProject', 'gcpLocation', 'binaryPath'] },
);
export type AntigravitySettings = typeof AntigravitySettings.Type;
