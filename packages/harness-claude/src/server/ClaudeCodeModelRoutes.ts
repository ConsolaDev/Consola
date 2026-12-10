import type {
  ModelInfo as ClaudeModelInfo,
  SettingSource,
  Settings as ClaudeSdkSettings,
} from '@anthropic-ai/claude-agent-sdk';
import { fromLenientJson } from '@consola/harness-core/shared/schemaJson';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Ref from 'effect/Ref';
import * as Schema from 'effect/Schema';

import { loadClaudeAgentSdk } from './claudeAgentSdk.ts';
import { claudeLocalSettingsDirectory } from './ClaudeHome.ts';
import { withClaudeCodeModelRoutes } from './ClaudeModelCatalog.ts';
import type { ClaudeModelCatalog } from './ClaudeModelCatalog.ts';

// Env names that pick the backend, its region, or the model a family alias resolves to.
const MODEL_SETTINGS_ENV_PREFIXES = [
  'ANTHROPIC_',
  'CLAUDE_CODE_USE_',
  'AWS_',
  'CLOUD_ML_',
  'VERTEX_',
];

// Process env vars that can route Claude Code to a non-first-party backend (Bedrock, Vertex,
// Foundry, custom gateway) or remap family model aliases. Standard first-party usage
// (including ANTHROPIC_API_KEY and unrelated AWS_* shell vars) does not trigger backend routes.
const CUSTOM_MODEL_ROUTING_ENV_PREFIXES = [
  'CLAUDE_CODE_USE_',
  'ANTHROPIC_DEFAULT_',
  'ANTHROPIC_BEDROCK_',
  'ANTHROPIC_VERTEX_',
  'ANTHROPIC_FOUNDRY_',
  'VERTEX_REGION_',
] as const;

const CUSTOM_MODEL_ROUTING_ENV_EXACT = new Set([
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_CUSTOM_MODEL_OPTION',
  'CLOUD_ML_REGION',
]);

function isDisabledUseBackendFlag(name: string, value: string): boolean {
  if (!name.startsWith('CLAUDE_CODE_USE_')) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '0' || normalized === 'false';
}

function isDefaultAnthropicBaseUrl(name: string, value: string): boolean {
  if (name !== 'ANTHROPIC_BASE_URL') return false;
  return URL.parse(value)?.hostname.toLowerCase() === 'api.anthropic.com';
}

/**
 * Whether `environment` configures a non-first-party backend or model-alias override that could
 * cause Claude Code's capability probe to report backend-decorated model routes.
 */
export function hasCustomClaudeModelRoutingEnv(
  environment: Readonly<Record<string, string | undefined>> | undefined,
): boolean {
  if (!environment) return false;
  for (const [name, raw] of Object.entries(environment)) {
    const value = raw?.trim();
    if (!value) continue;
    if (
      CUSTOM_MODEL_ROUTING_ENV_EXACT.has(name) ||
      CUSTOM_MODEL_ROUTING_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))
    ) {
      if (!isDisabledUseBackendFlag(name, value) && !isDefaultAnthropicBaseUrl(name, value)) {
        return true;
      }
    }
  }
  return false;
}

const decodeClaudeModelRoutingSettings = Schema.decodeUnknownEffect(
  fromLenientJson(
    Schema.StructWithRest(
      Schema.Struct({
        availableModels: Schema.optionalKey(Schema.Unknown),
        modelOverrides: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
        env: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
      }),
      [Schema.Record(Schema.String, Schema.Unknown)],
    ),
  ),
);

function hasCustomClaudeModelRoutingSettings(
  settings:
    | {
        readonly availableModels?: unknown;
        readonly modelOverrides?: Readonly<Record<string, unknown>> | undefined;
        readonly env?: Readonly<Record<string, unknown>> | undefined;
      }
    | undefined,
): boolean {
  if (!settings) return false;
  if (settings.availableModels !== undefined && settings.availableModels !== null) return true;
  if (settings.modelOverrides && Object.keys(settings.modelOverrides).length > 0) return true;
  if (settings.env) {
    for (const name of Object.keys(settings.env)) {
      if (MODEL_SETTINGS_ENV_PREFIXES.some((prefix) => name.startsWith(prefix))) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Reads a custom-home `settings.json` file (which the SDK's `resolveSettings` skips) and reports
 * whether it may configure custom model routing. Missing files return `false`; unreadable present
 * files conservatively return `true`.
 */
export const claudeSettingsFileHasCustomModelRouting = Effect.fn(
  'claudeSettingsFileHasCustomModelRouting',
)(function* (filePath: string): Effect.fn.Return<boolean, never, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const exists = yield* fileSystem.exists(filePath).pipe(Effect.orElseSucceed(() => false));
  if (!exists) return false;
  return yield* fileSystem.readFileString(filePath).pipe(
    Effect.flatMap(decodeClaudeModelRoutingSettings),
    Effect.map(hasCustomClaudeModelRoutingSettings),
    Effect.orElseSucceed(() => true),
  );
});

/** Equal keys mean Claude Code resolves model ids the same way under both settings. */
function claudeModelSettingsKey(settings: ClaudeSdkSettings): string {
  const sortedEntries = (record: Readonly<Record<string, string | undefined>> | undefined) =>
    Object.entries(record ?? {}).toSorted(([a], [b]) => a.localeCompare(b));
  return JSON.stringify([
    settings.availableModels ?? null,
    sortedEntries(settings.modelOverrides),
    sortedEntries(settings.env).filter(([name]) =>
      MODEL_SETTINGS_ENV_PREFIXES.some((prefix) => name.startsWith(prefix)),
    ),
  ]);
}

export const NO_MODEL_SETTINGS_KEY = claudeModelSettingsKey({});

class ClaudeModelSettingsReadError extends Schema.TaggedError<ClaudeModelSettingsReadError>()(
  'ClaudeModelSettingsReadError',
  { cause: Schema.Defect() },
) {}

export const resolveClaudeModelSettingsKey = Effect.fn('resolveClaudeModelSettingsKey')(function* (
  settingSources: readonly SettingSource[],
  cwd: string | null,
) {
  // The SDK reads the local file from cwd, Claude Code from the main checkout's root. No key, so
  // no routes, when that root file touches model settings. An instance that loads no local
  // source reads neither.
  const localDirectory =
    cwd === null || !settingSources.includes('local')
      ? null
      : yield* claudeLocalSettingsDirectory(cwd);
  if (localDirectory !== null && localDirectory !== cwd) {
    const rootLocal = yield* Effect.tryPromise({
      try: async () =>
        (await loadClaudeAgentSdk()).resolveSettings({
          cwd: localDirectory,
          settingSources: ['local'],
        }),
      catch: (cause) => new ClaudeModelSettingsReadError({ cause }),
    }).pipe(
      Effect.map(({ sources }) => sources.find(({ source }) => source === 'local')?.settings),
      Effect.orElseSucceed(() => undefined),
    );
    if (claudeModelSettingsKey(rootLocal ?? {}) !== NO_MODEL_SETTINGS_KEY) return undefined;
  }
  return yield* Effect.tryPromise({
    try: async () =>
      (await loadClaudeAgentSdk()).resolveSettings({
        ...(cwd === null ? {} : { cwd }),
        settingSources: [...settingSources],
      }),
    catch: (cause) => new ClaudeModelSettingsReadError({ cause }),
  }).pipe(
    Effect.map(({ effective }) => claudeModelSettingsKey(effective)),
    Effect.orElseSucceed(() => undefined),
  );
});

type ReportedModel = Pick<ClaudeModelInfo, 'value' | 'resolvedModel'>;

/**
 * Claude Code's reported model ids, applied to a turn only where its cwd resolves model settings
 * as the probe's cwd did. `settle` releases turns waiting for the first probe, whatever its outcome.
 */
export const makeClaudeCodeModelRoutes = Effect.fn('makeClaudeCodeModelRoutes')(function* (
  settingsKey: (cwd: string | null) => Effect.Effect<string | undefined>,
  probeCwd: string,
  options?: {
    /**
     * When `false`, turns that start before the first probe finishes fast-path directly to the
     * base catalog instead of blocking on `firstProbeSettled`. Once the probe settles, any
     * recorded routes are still applied automatically. Defaults to waiting (`true`).
     */
    readonly shouldWaitForFirstProbe?: Effect.Effect<boolean>;
  },
) {
  const firstProbeSettled = yield* Deferred.make<void>();
  const reported = yield* Ref.make<{
    readonly models: readonly ReportedModel[];
    readonly settingsKey: string | undefined;
  }>({ models: [], settingsKey: undefined });
  return {
    record: Effect.fn('ClaudeCodeModelRoutes.record')(function* (models: readonly ReportedModel[]) {
      yield* Ref.set(reported, { models, settingsKey: yield* settingsKey(probeCwd) });
    }),
    settle: Deferred.succeed(firstProbeSettled, undefined).pipe(Effect.asVoid),
    route: Effect.fn('ClaudeCodeModelRoutes.route')(function* (
      base: ClaudeModelCatalog,
      cwd: string | null,
      launchSettings?: ClaudeSdkSettings,
    ) {
      if (claudeModelSettingsKey(launchSettings ?? {}) !== NO_MODEL_SETTINGS_KEY) return base;
      if (!(yield* Deferred.isDone(firstProbeSettled))) {
        const shouldWait =
          options?.shouldWaitForFirstProbe === undefined
            ? true
            : yield* options.shouldWaitForFirstProbe;
        if (!shouldWait) {
          return base;
        }
        // Leave room for the version and capability probes before falling back once;
        // an expired wait counts as settled so later calls do not wait again.
        yield* Deferred.await(firstProbeSettled).pipe(
          Effect.timeoutOption('2 minutes'),
          Effect.andThen(Deferred.succeed(firstProbeSettled, undefined)),
        );
      }
      const { models, settingsKey: probeKey } = yield* Ref.get(reported);
      const routed = withClaudeCodeModelRoutes(base, models);
      // Project settings can point an alias at another model, so routes hold only where the
      // cwd resolves the same model settings as the probe's.
      if (routed === base || probeKey === undefined) return base;
      return (yield* settingsKey(cwd)) === probeKey ? routed : base;
    }),
  };
});
