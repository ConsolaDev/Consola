import { resolveProviderProbeTimeoutMs } from '@consola/harness-core/server/snapshotProbe';
import { pipe } from 'effect/Function';
import * as Context from 'effect/Context';
import * as DateTime from 'effect/DateTime';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Equal from 'effect/Equal';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Path from 'effect/Path';
import * as RcMap from 'effect/RcMap';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as Schedule from 'effect/Schedule';
import * as Scope from 'effect/Scope';
import type * as Types from 'effect/Types';
import * as ChildProcess from 'effect/process/ChildProcess';
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';
import * as CodexClient from '@consola/codex-protocol/client';
import type * as CodexSchema from '@consola/codex-protocol/schema';
import * as CodexErrors from '@consola/codex-protocol/errors';

import type {
  CodexSettings,
  CustomModelSetting,
  ServerProvider,
  ServerProviderState,
  ModelCapabilities,
  ProviderOptionDescriptor,
  ServerProviderModel,
  ServerProviderSkill,
  ServerSettingsError,
} from '@consola/harness-core';
import { PREFERRED_DEFAULT_CODEX_MODELS } from '@consola/harness-core';

import { codexModelFamily, formatCodexModelName } from '@consola/harness-core/shared/model';
import { createModelCapabilities } from '@consola/harness-core/shared/model';
import { resolveCommandPath, resolveSpawnCommand } from '@consola/harness-core/server/shell';
import {
  codexAppServerArgs,
  codexUsesStrictConfig,
  resolveCodexLaunchArgs,
} from './codexLaunchArgs.ts';
import {
  buildServerProvider,
  COMPACT_SLASH_COMMAND,
  DEFAULT_TIMEOUT_MS,
  providerModelsFromSettings,
  providerProbeEnvironment,
  spawnAndCollect,
} from '@consola/harness-core/server/snapshotProbe';
import type { ServerProviderDraft } from '@consola/harness-core/server/snapshotProbe';
import { expandHomePath } from '@consola/harness-core/server/pathExpansion';
import { makeUnavailableUsageLimits } from '@consola/harness-core/server/usageLimits';
import { codexRateLimitsFailureMessage, codexRateLimitsToLimits } from './codexUsageLimits.ts';
import type { CodexRateLimitSnapshot, CodexResetCreditsSummary } from './codexUsageLimits.ts';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
const isCodexAppServerSpawnError = Schema.is(CodexErrors.CodexAppServerSpawnError);

type CodexRateLimitsProbe =
  | {
      readonly snapshot: CodexRateLimitSnapshot;
      readonly rateLimitsByLimitId?:
        | Readonly<Record<string, CodexRateLimitSnapshot>>
        | null
        | undefined;
      readonly resetCredits: CodexResetCreditsSummary | null | undefined;
      readonly accountId?: string | null | undefined;
    }
  | { readonly failure: string };

const CodexRoutingConfig = Schema.Struct({
  model_provider: Schema.optionalKey(Schema.NullOr(Schema.String)),
  openai_base_url: Schema.optionalKey(Schema.NullOr(Schema.String)),
  model_providers: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ base_url: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
    ),
  ),
});
const decodeCodexRoutingConfig = Schema.decodeUnknownOption(CodexRoutingConfig);

const CodexCyberAccessConfig = Schema.Struct({
  daybreak: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
  features: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        api_key_cyber_access_programs: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
      }),
    ),
  ),
});
const decodeCodexCyberAccessConfig = Schema.decodeUnknownOption(CodexCyberAccessConfig);

// Null is Codex's auth-dependent OpenAI default; undefined is a route that cannot be read.
function codexRouteBaseUrl(config: unknown): string | null | undefined {
  const decoded = decodeCodexRoutingConfig(config);
  if (Option.isNone(decoded)) return undefined;
  const routing = decoded.value;
  const providerId = routing.model_provider ?? 'openai';
  if (providerId === 'openai') return routing.openai_base_url || null;
  const provider = routing.model_providers?.[providerId];
  return provider ? (provider.base_url ?? null) : undefined;
}

function routesToNativeOpenai(config: unknown): boolean {
  const baseUrl = codexRouteBaseUrl(config);
  if (baseUrl === undefined) return false;
  if (baseUrl === null) return true;
  if (!URL.canParse(baseUrl)) return false;
  const url = new URL(baseUrl);
  return (
    url.protocol === 'https:' &&
    (url.hostname === 'api.openai.com' || url.hostname === 'chatgpt.com')
  );
}

/** The origin of the custom endpoint Codex sends model requests to, if it uses one. */
export function codexCustomEndpoint(config: unknown): string | undefined {
  const baseUrl = codexRouteBaseUrl(config);
  const url = baseUrl ? URL.parse(baseUrl) : null;
  return url && /^https?:$/.test(url.protocol) && !routesToNativeOpenai(config)
    ? url.origin
    : undefined;
}

// A stored login does not mean this provider's traffic spends that login's quota.
export const codexRoutesSpendNativeQuota = (
  account: CodexSchema.V2GetAccountResponse,
  config: unknown,
): boolean =>
  account.requiresOpenaiAuth && account.account?.type !== 'apiKey' && routesToNativeOpenai(config);

const CODEX_APP_SERVER_PROBE_FORCE_KILL_AFTER = '2 seconds' as const;
const CODEX_CATALOG_REFRESH_TIMEOUT_MS = 3000;
const CODEX_CATALOG_REFRESH_WARM_TIMEOUT_MS = 1000;
const CODEX_CONFIG_PROBE_TIMEOUT_MS = 3000;
const CODEX_CATALOG_REFRESH_POLL = '50 millis' as const;
const CODEX_CLIENT_NAME = 'Consola';
/**
 * The originator Codex's backend is told, set at spawn (`CODEX_INTERNAL_ORIGINATOR_OVERRIDE`) so
 * the catalog refresh before `initialize` reads it too: t3's, which 42.51 (CON-219) kept while
 * `clientInfo` says Consola. The backend tailors the model catalog it lists to the originator
 * (below), and every catalog Consola has read so far was read under this one; renaming it waits
 * for a live `model/list` under "Consola" (it needs a ChatGPT sign-in) showing the same catalog.
 */
const CODEX_ORIGINATOR = 'T3 Code';
/**
 * The client version Codex is told at `initialize`, beside Consola's name: t3's server version at
 * the last copy of t3 (`c1bc3845`), which it read from its own manifest, the release of t3's code
 * Consola runs.
 */
export const CODEX_CLIENT_VERSION = '0.1.13';
// Handshake plus account/models/skills requests can exceed the shared 10s probe budget.
const CODEX_AUTH_PROBE_TIMEOUT_MS = 20_000;
const CODEX_DISCOVERY_MARGIN_MS = 250;
// `codex-cli 0.159.0`, `codex-cli 0.160.0-alpha.1` or the npm CLI's bare `0.1.4161006`.
// Keep a prerelease suffix so compatibility stays unknown for it, as it does for `initialize`.
const CODEX_CLI_VERSION_PATTERN = /(?:^|\s)v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?=\s|$)/u;

const CODEX_PRESENTATION = {
  displayName: 'Codex',
  showInteractionModeToggle: true,
  reportsContextWindow: true,
} as const;

export interface CodexAppServerProviderSnapshot {
  readonly account: CodexSchema.V2GetAccountResponse;
  readonly endpoint?: string | undefined;
  readonly nativeUsage?: boolean;
  readonly rateLimits?: CodexRateLimitsProbe;
  readonly version: string | undefined;
  readonly models: readonly ServerProviderModel[] | undefined;
  readonly serviceTier?: string | undefined;
  /** Undefined when `config/read` failed, so Consola cannot know Codex's default program. */
  readonly daybreakEnabled?: boolean | undefined;
  readonly cyberAccessProgramsUnavailable?: boolean | undefined;
  readonly skills: readonly ServerProviderSkill[];
}

const REASONING_EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra High',
  max: 'Max',
  ultra: 'Ultra',
};

const DEFAULT_SERVICE_TIER_ID = 'default';

/**
 * Words a tier shows in place of the catalog's, so Fast and Ultrafast say what they use in one
 * word, the one Codex's speed page (`learn.chatgpt.com/docs/agent-configuration/speed`) uses:
 * "Both use more of your plan's allowance or credits". Fast's is the page's own, "1.5x speed,
 * more usage", where the catalog says "1.5x speed, increased usage"; it is `priority` in the
 * catalog, `fast` in older ones. Ultrafast's is OpenAI's own sentence for it (the catalog's and
 * the page's) with that word added. Checked on 2026-12-01; the page names no cost or multiplier
 * for Ultrafast, so neither does this.
 */
const SERVICE_TIER_DESCRIPTIONS: Readonly<Record<string, string>> = {
  priority: '1.5x speed, more usage.',
  fast: '1.5x speed, more usage.',
  ultrafast: 'The fastest available responses for latency-sensitive work, with more usage.',
};

const CYBER_ACCESS_PROGRAM_LABELS: Readonly<Record<string, string>> = {
  standard: 'Standard',
  daybreakBlue: 'Daybreak Blue',
  daybreakRed: 'Daybreak Red',
};

function reasoningEffortLabel(reasoningEffort: string): string {
  return REASONING_EFFORT_LABELS[reasoningEffort] ?? reasoningEffort;
}

function codexAccountAuthLabel(
  account: CodexSchema.V2GetAccountResponse['account'],
  usagePlanType: string | null | undefined,
) {
  if (!account) return undefined;
  if (account.type === 'apiKey') return 'OpenAI API Key';
  if (account.type === 'amazonBedrock') return 'Amazon Bedrock';
  if (account.type !== 'chatgpt') return undefined;
  // account/read takes the plan from the cached login token; the usage read asks the backend.
  const usageLabel = usagePlanType === 'unknown' ? undefined : codexPlanLabel(usagePlanType);
  return usageLabel ?? codexPlanLabel(account.planType);
}

export function codexPlanLabel(planType: string | null | undefined): string | undefined {
  switch (planType) {
    case 'free':
      return 'ChatGPT Free Subscription';
    case 'go':
      return 'ChatGPT Go Subscription';
    case 'plus':
      return 'ChatGPT Plus Subscription';
    case 'pro':
      return 'ChatGPT Pro 200 Subscription';
    case 'prolite':
      return 'ChatGPT Pro 100 Subscription';
    case 'promax':
      return 'ChatGPT Pro 500 Subscription';
    case 'self_serve_business_prolite':
      return 'ChatGPT Business Premium Subscription';
    case 'team':
    case 'self_serve_business_usage_based':
    case 'business':
      return 'ChatGPT Business Subscription';
    case 'ent26':
    case 'enterprise_cbp_automation':
    case 'enterprise_cbp_usage_based':
    case 'enterprise':
      return 'ChatGPT Enterprise Subscription';
    case 'edu':
    case 'edu_plus':
    case 'edu_pro':
      return 'ChatGPT Edu Subscription';
    case 'unknown':
      return 'ChatGPT Subscription';
    default:
      return undefined;
  }
}

function codexAccountEmail(account: CodexSchema.V2GetAccountResponse['account']) {
  if (!account || account.type !== 'chatgpt') return undefined;
  return account.email;
}

export function codexDefaultReasoningEffortOverride(model: string): 'medium' | undefined {
  return codexModelFamily(model) === 'gpt-6-astra' ? 'medium' : undefined;
}

export function mapCodexModelCapabilities(
  model: CodexSchema.V2ModelListResponse__Model,
): ModelCapabilities {
  const reasoningOptions = model.supportedReasoningEfforts.map(({ reasoningEffort }) =>
    reasoningEffort ===
    (codexDefaultReasoningEffortOverride(model.model) ?? model.defaultReasoningEffort)
      ? {
          id: reasoningEffort,
          label: reasoningEffortLabel(reasoningEffort),
          isDefault: true,
        }
      : {
          id: reasoningEffort,
          label: reasoningEffortLabel(reasoningEffort),
        },
  );
  const defaultReasoning = reasoningOptions.find((option) => option.isDefault)?.id;
  const serviceTiers =
    model.serviceTiers && model.serviceTiers.length > 0
      ? model.serviceTiers
      : (model.additionalSpeedTiers ?? []).map((id) => ({
          id,
          name: id === 'fast' ? 'Fast' : id,
          description: '',
        }));
  const catalogDefaultServiceTier = serviceTiers.some(
    (tier) => tier.id === model.defaultServiceTier,
  )
    ? model.defaultServiceTier
    : null;
  const defaultServiceTier = catalogDefaultServiceTier ?? DEFAULT_SERVICE_TIER_ID;
  const optionDescriptors: ProviderOptionDescriptor[] = [];

  if (reasoningOptions.length > 0) {
    optionDescriptors.push({
      id: 'reasoningEffort',
      label: 'Reasoning',
      type: 'select',
      options: reasoningOptions,
      ...(defaultReasoning ? { currentValue: defaultReasoning } : {}),
    });
  }
  if (serviceTiers.length > 0) {
    optionDescriptors.push({
      id: 'serviceTier',
      label: 'Service Tier',
      type: 'select',
      options: [
        {
          id: DEFAULT_SERVICE_TIER_ID,
          label: 'Standard',
          ...(defaultServiceTier === DEFAULT_SERVICE_TIER_ID ? { isDefault: true } : {}),
        },
        ...serviceTiers.map((tier) => {
          const description = SERVICE_TIER_DESCRIPTIONS[tier.id] ?? tier.description;
          return {
            id: tier.id,
            label: tier.name,
            ...(description ? { description } : {}),
            ...(defaultServiceTier === tier.id ? { isDefault: true } : {}),
          };
        }),
      ],
      currentValue: defaultServiceTier,
    });
  }
  const cyberAccessPrograms = model.availableAccessPrograms?.cyber ?? [];
  if (cyberAccessPrograms.length > 0) {
    const hasStandard = cyberAccessPrograms.includes('standard');
    const defaultProgram = hasStandard ? 'standard' : cyberAccessPrograms[0];
    optionDescriptors.push({
      id: 'cyberAccessProgram',
      label: 'Cyber Access',
      type: 'select',
      // Standard stays selectable as an opt-out; Codex rejects it visibly when the login cannot use it.
      options: (hasStandard ? cyberAccessPrograms : ['standard', ...cyberAccessPrograms]).map(
        (program) => ({
          id: program,
          label: CYBER_ACCESS_PROGRAM_LABELS[program] ?? program,
          ...(program === defaultProgram ? { isDefault: true } : {}),
        }),
      ),
      ...(defaultProgram === undefined ? {} : { currentValue: defaultProgram }),
    });
  }

  return createModelCapabilities({
    optionDescriptors,
  });
}

function parseCodexModelListResponse(
  response: CodexSchema.V2ModelListResponse,
): readonly ServerProviderModel[] {
  return response.data.map((model) => ({
    slug: model.model,
    name: formatCodexModelName(model.displayName),
    isCustom: false,
    ...(model.isDefault ? { isDefault: true } : {}),
    capabilities: mapCodexModelCapabilities(model),
  }));
}

export function applyPreferredCodexDefaultModel(
  models: readonly ServerProviderModel[],
): readonly ServerProviderModel[] {
  const preferredSlug = PREFERRED_DEFAULT_CODEX_MODELS.flatMap((slug) =>
    models.filter((model) => !model.isCustom && codexModelFamily(model.slug) === slug),
  )[0]?.slug;
  if (!preferredSlug) {
    return models;
  }
  return models.map((model) => {
    if (model.slug === preferredSlug) {
      return model.isDefault ? model : { ...model, isDefault: true };
    }
    if (!model.isDefault) {
      return model;
    }
    const { isDefault: _isDefault, ...rest } = model;
    return rest;
  });
}

function mapCodexOptionDescriptors(
  models: readonly ServerProviderModel[],
  update: (
    descriptors: readonly ProviderOptionDescriptor[],
    model: ServerProviderModel,
  ) => readonly ProviderOptionDescriptor[],
): readonly ServerProviderModel[] {
  return models.map((model) => {
    if (!model.capabilities?.optionDescriptors) return model;
    return {
      ...model,
      capabilities: {
        ...model.capabilities,
        optionDescriptors: update(model.capabilities.optionDescriptors, model),
      },
    };
  });
}

function withConfiguredSelectDefault(
  models: readonly ServerProviderModel[],
  descriptorId: string,
  pick: (options: ReadonlyArray<{ readonly id: string }>) => string | undefined,
): readonly ServerProviderModel[] {
  return mapCodexOptionDescriptors(models, (descriptors) =>
    descriptors.map((descriptor) => {
      if (descriptor.id !== descriptorId || descriptor.type !== 'select') return descriptor;
      const value = pick(descriptor.options);
      if (!value) return descriptor;
      return {
        ...descriptor,
        currentValue: value,
        options: descriptor.options.map(({ isDefault: _isDefault, ...option }) =>
          option.id === value ? { ...option, isDefault: true } : option,
        ),
      };
    }),
  );
}

function applyConfiguredCodexServiceTier(
  models: readonly ServerProviderModel[],
  serviceTier: string | undefined,
): readonly ServerProviderModel[] {
  if (!serviceTier) return models;
  return withConfiguredSelectDefault(
    models,
    'serviceTier',
    (options) =>
      options.find(
        (option) =>
          option.id === serviceTier || (serviceTier === 'fast' && option.id === 'priority'),
      )?.id,
  );
}

/** Mirrors Codex: `daybreak = true` prefers a Daybreak program, Blue before Red. */
function applyConfiguredCodexCyberAccess(
  models: readonly ServerProviderModel[],
  snapshot: Pick<
    CodexAppServerProviderSnapshot,
    'daybreakEnabled' | 'cyberAccessProgramsUnavailable'
  >,
): readonly ServerProviderModel[] {
  // Without a descriptor no turn sends a program; without a default only an explicit choice goes.
  const offered = mapCodexOptionDescriptors(models, (descriptors, model) =>
    descriptors.flatMap((descriptor): readonly ProviderOptionDescriptor[] => {
      if (descriptor.id !== 'cyberAccessProgram' || descriptor.type !== 'select') {
        return [descriptor];
      }
      if (model.isCustom || snapshot.cyberAccessProgramsUnavailable === true) return [];
      if (snapshot.daybreakEnabled !== undefined) return [descriptor];
      const { currentValue: _currentValue, ...withoutDefault } = descriptor;
      return [
        {
          ...withoutDefault,
          options: descriptor.options.map(({ isDefault: _isDefault, ...option }) => option),
        },
      ];
    }),
  );
  if (snapshot.daybreakEnabled !== true) return offered;
  return withConfiguredSelectDefault(offered, 'cyberAccessProgram', (options) =>
    ['daybreakBlue', 'daybreakRed'].find((program) =>
      options.some((option) => option.id === program),
    ),
  );
}

/**
 * Codex has no static default capability set, so a bare custom slug borrows
 * the first built-in's descriptors; an entry with its own capabilities keeps
 * them.
 */
function appendCustomCodexModels(
  models: readonly ServerProviderModel[],
  customModels: readonly CustomModelSetting[],
): readonly ServerProviderModel[] {
  const fallbackCapabilities = models.find((model) => model.capabilities)?.capabilities ?? null;
  return providerModelsFromSettings(models, customModels, fallbackCapabilities);
}

function parseCodexSkillsListResponse(
  response: CodexSchema.V2SkillsListResponse,
  cwd: string,
): readonly ServerProviderSkill[] {
  const matchingEntry = response.data.find((entry) => entry.cwd === cwd);
  const skills = matchingEntry
    ? matchingEntry.skills
    : response.data.flatMap((entry) => entry.skills);

  return skills.map((skill) => {
    const shortDescription =
      skill.shortDescription ?? skill.interface?.shortDescription ?? undefined;

    const parsedSkill: Types.Mutable<ServerProviderSkill> = {
      name: skill.name,
      path: skill.path,
      enabled: skill.enabled,
    };

    if (skill.description) {
      parsedSkill.description = skill.description;
    }
    if (skill.scope) {
      parsedSkill.scope = skill.scope;
    }
    if (skill.interface?.displayName) {
      parsedSkill.displayName = skill.interface.displayName;
    }
    if (shortDescription) {
      parsedSkill.shortDescription = shortDescription;
    }

    return parsedSkill;
  });
}

const requestAllCodexModels = Effect.fn('requestAllCodexModels')(function* (
  client: CodexClient.CodexAppServerClient['Service'],
) {
  const models: ServerProviderModel[] = [];
  let cursor: string | null | undefined;

  do {
    const response: CodexSchema.V2ModelListResponse = yield* client.request(
      'model/list',
      cursor ? { cursor } : {},
    );
    models.push(...parseCodexModelListResponse(response));
    cursor = response.nextCursor;
  } while (cursor);

  return models;
});

const decodeCodexModelsCacheStamp = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ fetched_at: Schema.String })),
);

interface CodexModelsCacheStat {
  readonly mtimeMs: number | undefined;
  readonly size: number;
}

const readCodexModelsCacheStat = (fileSystem: FileSystem.FileSystem, cachePath: string) =>
  fileSystem.stat(cachePath).pipe(
    Effect.map(
      (info): CodexModelsCacheStat => ({
        mtimeMs: Option.map(info.mtime, (date) => date.getTime()).pipe(Option.getOrUndefined),
        size: Number(info.size),
      }),
    ),
    Effect.option,
  );

const readCodexModelsCacheFetchedAt = Effect.fn('readCodexModelsCacheFetchedAt')(function* (
  codexHome: string,
  cachePath?: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolvedPath = cachePath ?? path.join(codexHome, 'models_cache.json');
  const text = yield* fileSystem.readFileString(resolvedPath).pipe(Effect.option);
  return Option.flatMap(text, decodeCodexModelsCacheStamp).pipe(
    Option.flatMap((stamp) => DateTime.make(stamp.fetched_at)),
    Option.match({ onNone: () => Number.NaN, onSome: DateTime.toEpochMillis }),
  );
});

const withCodexDiscoveryDeadline = Effect.fnUntraced(function* <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  deadlineMs: number,
  timeoutMs = Infinity,
) {
  const remainingMs = Math.min(timeoutMs, deadlineMs - DateTime.toEpochMillis(yield* DateTime.now));
  if (remainingMs <= 0) return undefined;
  return yield* effect.pipe(
    Effect.timeoutOption(Duration.millis(remainingMs)),
    Effect.map(Option.getOrUndefined),
  );
});

/**
 * Every Codex client on the machine shares that file, and the backend tailors
 * the catalog to each client's originator: the plain CLI does not get Sol
 * Ultrafast. App-server refreshes the catalog online at startup, so wait until
 * a write newer than this process's spawn lands, then list again.
 */
const requestCodexChatGptModels = Effect.fn('requestCodexChatGptModels')(function* (input: {
  readonly client: CodexClient.CodexAppServerClient['Service'];
  readonly codexHome: string;
  readonly spawnedAtMs: number;
  readonly deadlineMs: number;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cachePath = path.join(input.codexHome, 'models_cache.json');
  let lastStat = yield* readCodexModelsCacheStat(fileSystem, cachePath);
  const initialFetchedAtMs = Option.isSome(lastStat)
    ? yield* readCodexModelsCacheFetchedAt(input.codexHome, cachePath)
    : Number.NaN;
  if (initialFetchedAtMs >= input.spawnedAtMs) {
    // Startup refresh already landed before model/list; one call returns the fresh catalog.
    return yield* withCodexDiscoveryDeadline(requestAllCodexModels(input.client), input.deadlineMs);
  }

  let lastFetchedAtMs = initialFetchedAtMs;
  const pollForRefresh = Effect.gen(function* () {
    const nextStat = yield* readCodexModelsCacheStat(fileSystem, cachePath);
    if (Option.isNone(nextStat)) {
      lastStat = nextStat;
      lastFetchedAtMs = Number.NaN;
      return Number.NaN;
    }
    if (
      Option.isSome(lastStat) &&
      lastStat.value.mtimeMs === nextStat.value.mtimeMs &&
      lastStat.value.size === nextStat.value.size
    ) {
      return lastFetchedAtMs;
    }
    lastStat = nextStat;
    lastFetchedAtMs = yield* readCodexModelsCacheFetchedAt(input.codexHome, cachePath);
    return lastFetchedAtMs;
  }).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(CODEX_CATALOG_REFRESH_POLL),
      until: (fetchedAtMs) => fetchedAtMs >= input.spawnedAtMs,
    }),
  );

  const waitStartedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
  const refreshFiber = yield* pollForRefresh.pipe(Effect.forkChild({ startImmediately: true }));
  const models = yield* withCodexDiscoveryDeadline(
    requestAllCodexModels(input.client),
    input.deadlineMs,
  );
  if (models === undefined) {
    yield* Fiber.interrupt(refreshFiber);
    return undefined;
  }

  const refreshTimeoutMs =
    models.length > 0 ? CODEX_CATALOG_REFRESH_WARM_TIMEOUT_MS : CODEX_CATALOG_REFRESH_TIMEOUT_MS;
  const refreshDeadlineMs = Math.min(input.deadlineMs, waitStartedAtMs + refreshTimeoutMs);
  const refreshed = yield* withCodexDiscoveryDeadline(Fiber.join(refreshFiber), refreshDeadlineMs);
  if (refreshed === undefined) {
    yield* Fiber.interrupt(refreshFiber);
    yield* Effect.logWarning(
      'Codex did not refresh its model catalog in time; using the cached catalog.',
    );
    return models;
  }
  return (
    (yield* withCodexDiscoveryDeadline(requestAllCodexModels(input.client), input.deadlineMs)) ??
    models
  );
});

/** Set originator at spawn; the pre-initialize refresh otherwise overwrites shared cache with plain-CLI models. */
export const codexAppServerEnvironment = (
  environment: NodeJS.ProcessEnv | undefined,
): NodeJS.ProcessEnv => ({
  CODEX_INTERNAL_ORIGINATOR_OVERRIDE: CODEX_ORIGINATOR,
  ...environment,
});

export function buildCodexInitializeParams(): CodexSchema.V1InitializeParams {
  return {
    clientInfo: {
      name: CODEX_CLIENT_NAME,
      title: CODEX_CLIENT_NAME,
      version: CODEX_CLIENT_VERSION,
    },
    capabilities: {
      experimentalApi: true,
    },
  };
}

const codexProcessEnvironment = Effect.fn('codexProcessEnvironment')(function* (input: {
  readonly homePath?: string | undefined;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}) {
  // Expand CODEX_HOME explicitly: spawn passes a literal ~ that Codex rejects.
  const resolvedHomePath = input.homePath
    ? expandHomePath(input.homePath, yield* HostProcess.HomeDirectory)
    : undefined;
  return {
    ...codexAppServerEnvironment(input.environment),
    ...(resolvedHomePath ? { CODEX_HOME: resolvedHomePath } : {}),
  };
});

export const withCodexAppServerClient = Effect.fn('withCodexAppServerClient')(function* (input: {
  readonly binaryPath: string;
  readonly homePath?: string | undefined;
  readonly launchArgs?: string | undefined;
  readonly cwd: string;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const environment = yield* codexProcessEnvironment(input);
  const spawnCommand = yield* resolveSpawnCommand(
    input.binaryPath,
    yield* resolveCodexAppServerArgs(input),
    { env: environment, extendEnv: true },
  );
  const child = yield* spawner
    .spawn(
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        cwd: input.cwd,
        env: environment,
        extendEnv: true,
        forceKillAfter: CODEX_APP_SERVER_PROBE_FORCE_KILL_AFTER,
        shell: spawnCommand.shell,
      }),
    )
    .pipe(
      Effect.mapError(
        (cause) =>
          new CodexErrors.CodexAppServerSpawnError({
            command: `${input.binaryPath} app-server`,
            cause,
          }),
      ),
    );
  const clientContext = yield* Layer.build(CodexClient.layerChildProcess(child));
  const client = yield* Effect.service(CodexClient.CodexAppServerClient).pipe(
    Effect.provide(clientContext),
  );
  const initialize = yield* client.request('initialize', buildCodexInitializeParams());
  yield* client.notify('initialized', undefined);
  return { client, initialize, pid: child.pid };
});

// Codex runs git (ssh for ssh URLs) for plugin marketplaces at launch and exits without waiting
// for it, so stopping a short probe mid-fetch strands ssh in an SSH-agent request.
const CODEX_STARTUP_WORK_GRACE = Duration.minutes(1);

const CODEX_STARTUP_WORK_POLL = Schedule.exponential('250 millis').pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(2))),
  ),
);

const codexProcessGroupIsBusy = Effect.fn('codexProcessGroupIsBusy')(
  function* (pid: number) {
    if ((yield* HostProcess.Platform) === 'win32') return false;
    const { code, stdout } = yield* spawnAndCollect(
      'pgrep',
      ChildProcess.make('pgrep', ['-g', `${pid}`]),
    );
    if (code !== 0) return false;
    return stdout.split('\n').some((line) => line.trim() !== '' && Number(line) !== pid);
  },
  Effect.orElseSucceed(() => false),
);

const stopCodexAfterStartupWork = (pid: number, processScope: Scope.Closeable) =>
  codexProcessGroupIsBusy(pid).pipe(
    Effect.repeat({ schedule: CODEX_STARTUP_WORK_POLL, while: (busy) => busy }),
    Effect.timeoutOption(CODEX_STARTUP_WORK_GRACE),
    Effect.ensuring(Scope.close(processScope, Exit.void)),
  );

// Usage is an enrichment: a failure or a slow answer degrades to "no usage this
// probe" rather than costing the account and models.
const readCodexRateLimits = (
  client: CodexClient.CodexAppServerClient['Service'],
  deadlineMs: number,
) =>
  withCodexDiscoveryDeadline(client.request('account/rateLimits/read', null), deadlineMs).pipe(
    Effect.map(
      (response): CodexRateLimitsProbe =>
        response
          ? {
              snapshot: response.rateLimits,
              rateLimitsByLimitId: response.rateLimitsByLimitId,
              resetCredits: response.rateLimitResetCredits,
              accountId: response.accountId,
            }
          : { failure: 'Codex did not answer the usage request.' },
    ),
    Effect.catch((error) =>
      Effect.logDebug('Codex rate-limit read failed.', { cause: error }).pipe(
        Effect.as<CodexRateLimitsProbe>({ failure: codexRateLimitsFailureMessage(error) }),
      ),
    ),
  );

export const probeCodexAppServerProvider = Effect.fn('probeCodexAppServerProvider')(
  function* (input: {
    readonly probeTimeoutMs: number;
    readonly binaryPath: string;
    readonly homePath?: string;
    readonly launchArgs?: string;
    readonly cwd: string;
    readonly environment?: NodeJS.ProcessEnv;
    readonly skipNativeUsage?: boolean;
  }) {
    const spawnedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const platform = yield* HostProcess.Platform;
    const processScope = yield* Scope.make();
    let pid: number | undefined;
    // Returning the snapshot must not wait for Codex's own startup work.
    yield* Effect.addFinalizer(() =>
      pid === undefined || platform === 'win32'
        ? Scope.close(processScope, Exit.void)
        : stopCodexAfterStartupWork(pid, processScope).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.provideService(HostProcess.Platform, platform),
            Effect.forkDetach,
            Effect.asVoid,
          ),
    );
    const opened = yield* withCodexAppServerClient(input).pipe(Scope.provide(processScope));
    pid = opened.pid;
    const { client, initialize } = opened;

    const versionMatch = initialize.userAgent.match(/\/([^\s]+)/);
    const version = versionMatch ? versionMatch[1] : undefined;

    // Optional discovery must finish before the outer timeout can discard the account result.
    const deadlineMs = spawnedAtMs + input.probeTimeoutMs - CODEX_DISCOVERY_MARGIN_MS;
    // Fire account/read, config/read, and skills/list concurrently right after initialize.
    const skillsFiber = yield* withCodexDiscoveryDeadline(
      client.request('skills/list', { cwds: [input.cwd] }),
      deadlineMs,
    ).pipe(Effect.forkChild({ startImmediately: true }));
    // The shared catalog must exclude config from the server's launch project.
    const configFiber = yield* withCodexDiscoveryDeadline(
      client.request('config/read', { includeLayers: false }),
      deadlineMs,
      CODEX_CONFIG_PROBE_TIMEOUT_MS,
    ).pipe(
      Effect.catch(() => Effect.logDebug('Codex config read failed.').pipe(Effect.as(undefined))),
      Effect.forkChild({ startImmediately: true }),
    );

    const accountResponse = yield* client.request('account/read', {});
    if (!accountResponse.account && accountResponse.requiresOpenaiAuth) {
      yield* Fiber.interruptAll([skillsFiber, configFiber]);
      return {
        account: accountResponse,
        version,
        models: [],
        skills: [],
      } satisfies CodexAppServerProviderSnapshot;
    }

    const [skillsResponse, models, { config, nativeUsage, rateLimits }] = yield* Effect.all(
      [
        Fiber.join(skillsFiber),
        accountResponse.account?.type === 'chatgpt'
          ? requestCodexChatGptModels({
              client,
              codexHome: initialize.codexHome,
              spawnedAtMs,
              deadlineMs,
            })
          : withCodexDiscoveryDeadline(requestAllCodexModels(client), deadlineMs),
        Fiber.join(configFiber).pipe(
          Effect.flatMap((config) => {
            // Only a confirmed native route may probe or publish the login's quota.
            const nativeUsage =
              !input.skipNativeUsage &&
              config !== undefined &&
              codexRoutesSpendNativeQuota(accountResponse, config.config);
            const readUsage: Effect.Effect<CodexRateLimitsProbe | undefined> = nativeUsage
              ? readCodexRateLimits(client, deadlineMs)
              : Effect.undefined;
            return readUsage.pipe(
              Effect.map((rateLimits) => ({
                config: config?.config,
                nativeUsage,
                rateLimits,
              })),
            );
          }),
        ),
      ],
      { concurrency: 'unbounded' },
    );

    const cyberAccess = Option.getOrUndefined(decodeCodexCyberAccessConfig(config));
    return {
      account: accountResponse,
      endpoint: config ? codexCustomEndpoint(config) : undefined,
      nativeUsage,
      ...(rateLimits ? { rateLimits } : {}),
      version,
      models,
      serviceTier: config?.service_tier ?? undefined,
      daybreakEnabled: config === undefined ? undefined : cyberAccess?.daybreak === true,
      // An unread config cannot rule out an API key with the programs turned off.
      cyberAccessProgramsUnavailable:
        accountResponse.account?.type === 'apiKey' &&
        (config === undefined || cyberAccess?.features?.api_key_cyber_access_programs === false),
      skills: skillsResponse ? parseCodexSkillsListResponse(skillsResponse, input.cwd) : [],
    } satisfies CodexAppServerProviderSnapshot;
  },
);

export interface CodexCliVersionCacheEntry {
  readonly mtimeMs: number;
  readonly size: number;
  readonly version: string;
}

const CODEX_CLI_VERSION_CACHE_MAX_ENTRIES = 64;

export const CodexCliVersionCache = Context.Reference<Map<string, CodexCliVersionCacheEntry>>(
  '@consola/harness-codex/server/CodexProvider/CodexCliVersionCache',
  {
    defaultValue: () => new Map(),
  },
);

interface CodexBinaryFingerprint {
  readonly resolvedPath: string;
  readonly mtimeMs: number;
  readonly size: number;
}

const resolveCodexBinaryFingerprint = Effect.fnUntraced(function* (
  binaryPath: string,
  environment: NodeJS.ProcessEnv,
) {
  const fileSystemOption = yield* Effect.serviceOption(FileSystem.FileSystem);
  const pathOption = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(fileSystemOption) || Option.isNone(pathOption)) return undefined;

  const fileSystem = fileSystemOption.value;
  const pathService = pathOption.value;
  const hostEnvironment = yield* HostProcess.Environment;
  const mergedEnv = { ...hostEnvironment, ...environment };
  const resolvedPath = yield* resolveCommandPath(binaryPath, { env: mergedEnv }).pipe(
    Effect.provideService(FileSystem.FileSystem, fileSystem),
    Effect.provideService(Path.Path, pathService),
  );
  if (resolvedPath === null) return undefined;
  const info = yield* fileSystem.stat(resolvedPath).pipe(Effect.option);
  if (Option.isNone(info)) return undefined;
  const mtimeMs = Option.map(info.value.mtime, (date) => date.getTime()).pipe(
    Option.getOrUndefined,
  );
  if (mtimeMs === undefined || Number.isNaN(mtimeMs)) return undefined;
  return {
    resolvedPath,
    mtimeMs,
    size: Number(info.value.size),
  } satisfies CodexBinaryFingerprint;
});

// Old CLIs can exit before initialize reports the version needed for compatibility advice. A
// host reads it too, for the version floor of Codex's own folder-trust gate (CON-234).
export const probeCodexCliVersion = Effect.fn('probeCodexCliVersion')(
  function* (input: {
    readonly binaryPath: string;
    readonly homePath?: string | undefined;
    readonly cwd: string;
    readonly environment?: NodeJS.ProcessEnv | undefined;
  }) {
    const environment = yield* codexProcessEnvironment(input);
    const fingerprint = yield* resolveCodexBinaryFingerprint(input.binaryPath, environment);
    const cache = yield* CodexCliVersionCache;
    if (fingerprint !== undefined) {
      const cached = cache.get(fingerprint.resolvedPath);
      if (
        cached !== undefined &&
        cached.mtimeMs === fingerprint.mtimeMs &&
        cached.size === fingerprint.size
      ) {
        return cached.version;
      }
    }

    const spawnCommand = yield* resolveSpawnCommand(input.binaryPath, ['--version'], {
      env: environment,
      extendEnv: true,
    });
    const result = yield* spawnAndCollect(
      input.binaryPath,
      ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        cwd: input.cwd,
        env: environment,
        extendEnv: true,
        forceKillAfter: CODEX_APP_SERVER_PROBE_FORCE_KILL_AFTER,
        shell: spawnCommand.shell,
      }),
    );
    if (result.code !== 0) return null;
    const version = CODEX_CLI_VERSION_PATTERN.exec(result.stdout)?.[1] ?? null;
    if (version !== null && fingerprint !== undefined) {
      if (cache.size >= CODEX_CLI_VERSION_CACHE_MAX_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) cache.delete(oldestKey);
      }
      cache.set(fingerprint.resolvedPath, {
        mtimeMs: fingerprint.mtimeMs,
        size: fingerprint.size,
        version,
      });
    }
    return version;
  },
  (effect, input) =>
    effect.pipe(
      Effect.timeoutOption(
        resolveProviderProbeTimeoutMs('codex', DEFAULT_TIMEOUT_MS, input.environment),
      ),
    ),
  Effect.map(Option.getOrNull),
  // oxlint-disable-next-line unicorn/prefer-top-level-await -- Effect.catch, not a promise's catch
  Effect.catch((cause) =>
    Effect.logDebug('Codex --version fallback failed.', { cause }).pipe(Effect.as(null)),
  ),
);

export const resolveCodexAppServerArgs = Effect.fn('resolveCodexAppServerArgs')(function* (input: {
  readonly binaryPath: string;
  readonly homePath?: string | undefined;
  readonly launchArgs?: string | undefined;
  readonly cwd: string;
  readonly environment?: NodeJS.ProcessEnv | undefined;
}) {
  const version = codexUsesStrictConfig(input.launchArgs)
    ? yield* probeCodexCliVersion(input)
    : undefined;
  return codexAppServerArgs(input.launchArgs, version);
});

export const probeCodexSkillsForCwd = Effect.fn('probeCodexSkillsForCwd')(function* (input: {
  readonly binaryPath: string;
  readonly homePath?: string;
  readonly launchArgs?: string;
  readonly cwd: string;
  readonly environment?: NodeJS.ProcessEnv;
}) {
  const { client } = yield* withCodexAppServerClient({
    ...input,
    environment: providerProbeEnvironment(input.environment ?? process.env),
  });
  const skillsResponse = yield* client.request('skills/list', { cwds: [input.cwd] });
  return parseCodexSkillsListResponse(skillsResponse, input.cwd);
});

// Long enough for a burst of workspace switches; short because the helper holds the user's
// binary open, and Windows refuses to overwrite or delete a running executable.
const CODEX_SKILLS_HELPER_IDLE_TTL = '30 seconds';

/** Reuses one app-server per launch identity; each read runs on the warm process. */
export const makeCodexAppServerHelper = Effect.fn('makeCodexAppServerHelper')(function* () {
  const helpers = yield* RcMap.make({
    lookup: (launch: {
      readonly binaryPath: string;
      readonly homePath?: string | undefined;
      readonly launchArgs?: string | undefined;
      readonly environment: NodeJS.ProcessEnv;
    }) =>
      withCodexAppServerClient({ ...launch, cwd: process.cwd() }).pipe(
        Effect.map(({ client }) => client),
      ),
    idleTimeToLive: CODEX_SKILLS_HELPER_IDLE_TTL,
  });
  const invalidateAll = Effect.gen(function* () {
    const keys = Array.from(yield* RcMap.keys(helpers));
    yield* Effect.forEach(keys, (key) => RcMap.invalidate(helpers, key), { discard: true });
  });
  const withClient = Effect.fn('CodexAppServerHelper.withClient')(function* <A, E>(
    input: {
      readonly binaryPath: string;
      readonly homePath?: string | undefined;
      readonly launchArgs?: string | undefined;
      readonly environment?: NodeJS.ProcessEnv | undefined;
    },
    use: (client: CodexClient.CodexAppServerClient['Service']) => Effect.Effect<A, E>,
  ) {
    const launch = {
      binaryPath: input.binaryPath,
      ...(input.homePath !== undefined ? { homePath: input.homePath } : {}),
      ...(input.launchArgs !== undefined ? { launchArgs: input.launchArgs } : {}),
      environment: providerProbeEnvironment(input.environment ?? process.env),
    };
    // Retire helpers for a previous binary, home, credentials, or launch options.
    const stale = Array.from(yield* RcMap.keys(helpers)).filter(
      (key) => !Equal.equals(key, launch),
    );
    yield* Effect.forEach(stale, (key) => RcMap.invalidate(helpers, key), { discard: true });
    return yield* RcMap.get(helpers, launch).pipe(
      Effect.flatMap(use),
      Effect.scoped,
      // RcMap keeps a failed spawn, and a dead helper keeps failing; drop it so the retry respawns.
      Effect.onError(() => RcMap.invalidate(helpers, launch)),
      Effect.retry({ times: 1 }),
    );
  });
  return { withClient, invalidateAll };
});

/** Reuses one app-server per launch identity; each read passes its cwd and rescans from disk. */
export const makeCodexSkillsProbe = Effect.fn('makeCodexSkillsProbe')(function* (
  existingHelper?: Effect.Success<ReturnType<typeof makeCodexAppServerHelper>>,
) {
  const helper = existingHelper ?? (yield* makeCodexAppServerHelper());
  return Effect.fn('CodexSkillsProbe.probe')(function* (input: {
    readonly binaryPath: string;
    readonly homePath?: string;
    readonly launchArgs?: string;
    readonly cwd: string;
    readonly environment?: NodeJS.ProcessEnv;
  }) {
    const { cwd, ...rest } = input;
    const skillsResponse = yield* helper.withClient(rest, (client) =>
      client.request('skills/list', { cwds: [cwd], forceReload: true }),
    );
    return parseCodexSkillsListResponse(skillsResponse, cwd);
  });
});

export const probeCodexUsageLimits = Effect.fn('probeCodexUsageLimits')(function* (input: {
  readonly helper: Effect.Success<ReturnType<typeof makeCodexAppServerHelper>>;
  readonly codexSettings: CodexSettings;
  readonly environment?: NodeJS.ProcessEnv;
}) {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  if (!input.codexSettings.enabled) return undefined;
  const resolvedEnvironment = providerProbeEnvironment(input.environment ?? process.env);
  const probeTimeoutMs = resolveProviderProbeTimeoutMs(
    'codex',
    CODEX_AUTH_PROBE_TIMEOUT_MS,
    resolvedEnvironment,
  );
  const startedAtMs = DateTime.toEpochMillis(yield* DateTime.now);
  const deadlineMs = startedAtMs + probeTimeoutMs - CODEX_DISCOVERY_MARGIN_MS;
  const launch = {
    binaryPath: input.codexSettings.binaryPath,
    homePath: input.codexSettings.homePath,
    launchArgs: resolveCodexLaunchArgs(input.codexSettings.launchArgs, resolvedEnvironment),
    environment: resolvedEnvironment,
  };
  return yield* input.helper
    .withClient(launch, (client) =>
      Effect.gen(function* () {
        const [accountResponse, configResponse] = yield* Effect.all(
          [
            client.request('account/read', {}),
            withCodexDiscoveryDeadline(
              client.request('config/read', { includeLayers: false }),
              deadlineMs,
              CODEX_CONFIG_PROBE_TIMEOUT_MS,
            ).pipe(Effect.orElseSucceed(() => undefined)),
          ],
          { concurrency: 2 },
        );
        if (!accountResponse.account && accountResponse.requiresOpenaiAuth) {
          return undefined;
        }
        const email = codexAccountEmail(accountResponse.account);
        const baseAuth = email ? { email } : undefined;
        if (configResponse === undefined) {
          return {
            usageLimits: makeUnavailableUsageLimits({
              checkedAt,
              reason: 'probeFailed',
              message: 'Codex did not answer the config request.',
            }),
            ...(baseAuth ? { auth: baseAuth } : {}),
          };
        }
        if (!codexRoutesSpendNativeQuota(accountResponse, configResponse.config)) {
          return {
            usageLimits: makeUnavailableUsageLimits({ checkedAt, reason: 'unsupported' }),
            ...(baseAuth ? { auth: baseAuth } : {}),
          };
        }
        const rateLimits = yield* readCodexRateLimits(client, deadlineMs);
        if ('failure' in rateLimits) {
          return {
            usageLimits: makeUnavailableUsageLimits({
              checkedAt,
              reason: 'probeFailed',
              message: rateLimits.failure,
            }),
            ...(baseAuth ? { auth: baseAuth } : {}),
          };
        }
        const workspaceId = rateLimits.accountId?.trim() || undefined;
        const label = codexAccountAuthLabel(accountResponse.account, rateLimits.snapshot.planType);
        return {
          usageLimits: codexRateLimitsToLimits({
            snapshot: rateLimits.snapshot,
            rateLimitsByLimitId: rateLimits.rateLimitsByLimitId,
            resetCredits: rateLimits.resetCredits,
            checkedAt,
          }),
          auth: {
            ...(email ? { email } : {}),
            ...(workspaceId ? { workspaceId } : {}),
            ...(label ? { label } : {}),
          },
        };
      }),
    )
    .pipe(
      Effect.timeoutOption(Duration.millis(probeTimeoutMs)),
      Effect.map(
        Option.getOrElse(() =>
          makeUnavailableUsageLimits({
            checkedAt,
            reason: 'probeFailed',
            message: 'Codex did not answer the usage request.',
          }),
        ),
      ),
      Effect.catch((error) =>
        Effect.succeed(
          makeUnavailableUsageLimits({
            checkedAt,
            reason: 'probeFailed',
            message: codexRateLimitsFailureMessage(error),
          }),
        ),
      ),
    );
});

const emptyCodexModelsFromSettings = (codexSettings: CodexSettings): ServerProvider['models'] =>
  appendCustomCodexModels([], codexSettings.customModels);

const makePendingCodexProvider = Effect.fn('CodexProvider.makePendingCodexProvider')(function* (
  codexSettings: CodexSettings,
): Effect.fn.Return<ServerProviderDraft> {
  const checkedAt = yield* Effect.map(DateTime.now, DateTime.formatIso);
  const models = emptyCodexModelsFromSettings(codexSettings);

  if (!codexSettings.enabled) {
    return buildServerProvider({
      presentation: CODEX_PRESENTATION,
      enabled: false,
      checkedAt,
      models,
      skills: [],
      probe: {
        installed: false,
        version: null,
        status: 'warning',
        auth: { status: 'unknown' },
        message: 'Codex is disabled in Consola settings.',
      },
    });
  }

  return buildServerProvider({
    presentation: CODEX_PRESENTATION,
    enabled: true,
    checkedAt,
    models,
    skills: [],
    probe: {
      installed: false,
      version: null,
      status: 'warning',
      auth: { status: 'unknown' },
      message: 'Codex provider status has not been checked in this session yet.',
    },
  });
});

const quotePath = Schema.encodeSync(Schema.fromJsonString(Schema.String));

function accountProbeStatus(
  { account, rateLimits }: CodexAppServerProviderSnapshot,
  codexHome: string | undefined,
): {
  readonly status: Exclude<ServerProviderState, 'disabled'>;
  readonly auth: ServerProvider['auth'];
  readonly message?: string;
} {
  const authLabel = codexAccountAuthLabel(
    account.account,
    rateLimits && 'snapshot' in rateLimits ? rateLimits.snapshot.planType : undefined,
  );
  const authEmail = codexAccountEmail(account.account);
  const workspaceId =
    rateLimits && 'accountId' in rateLimits ? rateLimits.accountId?.trim() : undefined;
  const auth = {
    status: account.account ? ('authenticated' as const) : ('unknown' as const),
    ...(account.account?.type ? { type: account.account?.type } : {}),
    ...(authLabel ? { label: authLabel } : {}),
    ...(authEmail ? { email: authEmail } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  } satisfies ServerProvider['auth'];

  if (account.account) {
    return { status: 'ready', auth };
  }

  if (account.requiresOpenaiAuth) {
    return {
      status: 'error',
      auth: { status: 'unauthenticated' },
      message: codexHome
        ? `Codex CLI is not authenticated. Run \`codex login\` with CODEX_HOME set to ${quotePath(codexHome)} and try again.`
        : 'Codex CLI is not authenticated. Run `codex login` and try again.',
    };
  }

  return { status: 'ready', auth };
}

export const checkCodexProviderStatus = Effect.fn('checkCodexProviderStatus')(function* (
  codexSettings: CodexSettings,
  probe: (input: {
    readonly probeTimeoutMs: number;
    readonly binaryPath: string;
    readonly homePath?: string;
    readonly launchArgs?: string;
    readonly cwd: string;
    readonly environment?: NodeJS.ProcessEnv;
    readonly skipNativeUsage?: boolean;
  }) => Effect.Effect<
    CodexAppServerProviderSnapshot,
    CodexErrors.CodexAppServerError,
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path | Scope.Scope
  > = probeCodexAppServerProvider,
  environment?: NodeJS.ProcessEnv,
  managedAuth?: ServerProvider['auth'],
): Effect.fn.Return<
  ServerProviderDraft,
  ServerSettingsError,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path
> {
  const resolvedEnvironment = providerProbeEnvironment(environment ?? process.env);
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const emptyModels = emptyCodexModelsFromSettings(codexSettings);

  if (!codexSettings.enabled) {
    return buildServerProvider({
      presentation: CODEX_PRESENTATION,
      enabled: false,
      checkedAt,
      models: emptyModels,
      skills: [],
      probe: {
        installed: false,
        version: null,
        status: 'warning',
        auth: { status: 'unknown' },
        message: 'Codex is disabled in Consola settings.',
      },
    });
  }

  const probeTimeoutMs = resolveProviderProbeTimeoutMs(
    'codex',
    CODEX_AUTH_PROBE_TIMEOUT_MS,
    resolvedEnvironment,
  );
  const probeResult = yield* probe({
    probeTimeoutMs,
    binaryPath: codexSettings.binaryPath,
    homePath: codexSettings.homePath,
    launchArgs: resolveCodexLaunchArgs(codexSettings.launchArgs, resolvedEnvironment),
    cwd: process.cwd(),
    environment: resolvedEnvironment,
    ...(managedAuth ? { skipNativeUsage: true } : {}),
  }).pipe(
    // Process teardown can outlast the work budget without discarding a completed snapshot.
    Effect.timeoutOption(Duration.millis(probeTimeoutMs)),
    Effect.scoped,
    Effect.result,
  );

  if (Result.isFailure(probeResult)) {
    const error = probeResult.failure;
    const installed = !isCodexAppServerSpawnError(error);
    const version = installed
      ? yield* probeCodexCliVersion({
          binaryPath: codexSettings.binaryPath,
          homePath: codexSettings.homePath,
          cwd: process.cwd(),
          environment: resolvedEnvironment,
        })
      : null;
    return buildServerProvider({
      presentation: CODEX_PRESENTATION,
      enabled: codexSettings.enabled,
      checkedAt,
      models: emptyModels,
      skills: [],
      probe: {
        installed,
        version,
        status: 'error',
        auth: { status: 'unknown' },
        message: installed
          ? `Codex app-server provider probe failed: ${error.message}.`
          : `Could not start Codex CLI (\`${codexSettings.binaryPath}\`). Check Settings → Providers → Codex → Binary path on the server.` +
            (codexSettings.binaryPath === 'codex'
              ? ' Installing ChatGPT or Codex desktop may not add codex to PATH.'
              : ' Make sure the configured executable exists and can be run.'),
      },
    });
  }

  if (Option.isNone(probeResult.success)) {
    return buildServerProvider({
      presentation: CODEX_PRESENTATION,
      enabled: codexSettings.enabled,
      checkedAt,
      models: emptyModels,
      skills: [],
      probe: {
        installed: true,
        version: null,
        status: 'error',
        auth: { status: 'unknown' },
        message: 'Timed out while checking Codex app-server provider status.',
      },
    });
  }

  const snapshot = probeResult.success.value;
  const accountStatus = managedAuth
    ? { status: 'ready' as const, auth: managedAuth, message: undefined }
    : accountProbeStatus(
        snapshot,
        codexSettings.homePath
          ? expandHomePath(codexSettings.homePath, yield* HostProcess.HomeDirectory)
          : undefined,
      );
  // Sign-in guidance still applies when Codex itself says it needs an OpenAI login.
  const usageLimits =
    !snapshot.nativeUsage && !accountStatus.message
      ? makeUnavailableUsageLimits({ checkedAt, reason: 'unsupported' })
      : snapshot.rateLimits === undefined || 'failure' in snapshot.rateLimits
        ? makeUnavailableUsageLimits({
            checkedAt,
            reason: 'probeFailed',
            ...(accountStatus.message ? { message: accountStatus.message } : {}),
            ...(snapshot.rateLimits ? { message: snapshot.rateLimits.failure } : {}),
          })
        : codexRateLimitsToLimits({
            snapshot: snapshot.rateLimits.snapshot,
            rateLimitsByLimitId: snapshot.rateLimits.rateLimitsByLimitId,
            resetCredits: snapshot.rateLimits.resetCredits,
            checkedAt,
          });

  return buildServerProvider({
    presentation: CODEX_PRESENTATION,
    enabled: codexSettings.enabled,
    checkedAt,
    models: pipe(
      appendCustomCodexModels(snapshot.models ?? [], codexSettings.customModels),
      applyPreferredCodexDefaultModel,
      (models) => applyConfiguredCodexServiceTier(models, snapshot.serviceTier),
      (models) => applyConfiguredCodexCyberAccess(models, snapshot),
    ),
    skills: snapshot.skills,
    slashCommands: [
      COMPACT_SLASH_COMMAND,
      {
        name: 'goal',
        description: 'Set a goal Codex keeps working toward until it is done',
        input: { hint: 'Objective, or pause, resume, clear' },
      },
      {
        name: 'feedback',
        description: 'Send this thread and Codex logs to OpenAI',
        input: { hint: 'Describe the issue (optional)' },
      },
    ],
    probe: {
      installed: true,
      version: snapshot.version ?? null,
      status: snapshot.models === undefined ? 'warning' : accountStatus.status,
      auth: snapshot.endpoint
        ? { ...accountStatus.auth, endpoint: snapshot.endpoint }
        : accountStatus.auth,
      ...(accountStatus.message
        ? { message: accountStatus.message }
        : snapshot.models === undefined
          ? { message: 'Codex did not return its model catalog in time.' }
          : {}),
      ...(managedAuth ? {} : { usageLimits }),
    },
  });
});

export { makePendingCodexProvider };
