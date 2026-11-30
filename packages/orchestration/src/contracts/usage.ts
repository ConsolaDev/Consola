import * as Schema from 'effect/Schema';
import {
  ForwardCompatibleArray,
  NonNegativeInt,
  ProviderDriverKind,
  ProviderInstanceId,
  TrimmedNonEmptyString,
} from '@consola/conversation';
import { UsageProviderKind, UsageSource, UsageTokenTotals } from '@consola/harness-core';

/** Bump for incompatible UsageSummary changes; skipped unknown array variants need no bump. */
export const USAGE_CONTRACT_VERSION = 6 as const;

export const USAGE_MERGE_COMPATIBLE_SINCE = 4 as const;

const USAGE_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const UsageDay = TrimmedNonEmptyString.check(Schema.isPattern(USAGE_DAY_PATTERN)).pipe(
  Schema.brand('UsageDay'),
);
export type UsageDay = typeof UsageDay.Type;

export const UsageResolution = Schema.Literals(['day', 'hour']);
export type UsageResolution = typeof UsageResolution.Type;

export const UsageCostSource = Schema.Literals(['providerReported', 'modelPriced', 'unpriced']);
export type UsageCostSource = typeof UsageCostSource.Type;

export const UsageCategoryCost = Schema.Struct({
  input: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  output: Schema.Number,
});
export type UsageCategoryCost = typeof UsageCategoryCost.Type;

export const UsageBucket = Schema.Struct({
  day: UsageDay,
  hourStart: Schema.optional(TrimmedNonEmptyString),
  provider: UsageProviderKind,
  model: TrimmedNonEmptyString,
  sourcePath: Schema.optional(TrimmedNonEmptyString),
  totals: UsageTokenTotals,
  costUsd: Schema.Number,
  cacheSavingsUsd: Schema.Number,
  categoryCostUsd: Schema.optional(UsageCategoryCost),
  fastCostUsd: Schema.optional(Schema.Number),
  ultrafastCostUsd: Schema.optional(Schema.Number),
  speedPremiumUsd: Schema.optional(Schema.Number),
  costSource: UsageCostSource,
  records: NonNegativeInt,
  unpricedRecords: NonNegativeInt,
  /** Absent from older servers; merges then estimate it from the unpriced record share. */
  unpricedTokens: Schema.optional(NonNegativeInt),
  sessions: NonNegativeInt,
});
export type UsageBucket = typeof UsageBucket.Type;

export const UsagePricingStatus = Schema.Literals(['fresh', 'cached', 'unavailable']);
export type UsagePricingStatus = typeof UsagePricingStatus.Type;

export const UsagePricing = Schema.Struct({
  status: UsagePricingStatus,
  source: TrimmedNonEmptyString,
  fetchedAt: Schema.NullOr(Schema.String),
  knownModels: NonNegativeInt,
});
export type UsagePricing = typeof UsagePricing.Type;

/**
 * Matches a provider's original model ID, before usage model aliases apply. Omit provider to
 * match any; a string provider lets older clients carry selectors for providers they lack.
 */
export const UsageModelSelector = Schema.Struct({
  provider: Schema.optional(TrimmedNonEmptyString),
  model: TrimmedNonEmptyString,
});
export type UsageModelSelector = typeof UsageModelSelector.Type;

/** Keeps records matching `include` (all when omitted) and not matching `exclude`. */
export const UsageModelFilter = Schema.Struct({
  include: Schema.optional(Schema.Array(UsageModelSelector)),
  exclude: Schema.optional(Schema.Array(UsageModelSelector)),
});
export type UsageModelFilter = typeof UsageModelFilter.Type;

export const UsageSummaryInput = Schema.Struct({
  sinceDay: UsageDay,
  untilDay: UsageDay,
  /** IANA bucketing zone; offsets fail across DST boundaries. */
  timeZone: TrimmedNonEmptyString,
  resolution: Schema.optional(UsageResolution),
  sinceTime: Schema.optional(TrimmedNonEmptyString),
  untilTime: Schema.optional(TrimmedNonEmptyString),
  awaitRefresh: Schema.optional(Schema.Boolean),
  /** Accept an immediate answer from the last scan; its sources are marked refreshing. */
  provisional: Schema.optional(Schema.Boolean),
  modelFilter: Schema.optional(UsageModelFilter),
});
export type UsageSummaryInput = typeof UsageSummaryInput.Type;

/** An enabled provider whose usage files T3 has not been allowed to read yet. Nothing was read. */
export const UsageAccessRequest = Schema.Struct({
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  provider: UsageProviderKind,
  /** Folders a grant would let T3 read; empty when finding them would itself read the provider. */
  paths: Schema.Array(TrimmedNonEmptyString),
});
export type UsageAccessRequest = typeof UsageAccessRequest.Type;

export const UsageSummary = Schema.Struct({
  contractVersion: Schema.Number,
  readAt: Schema.String,
  timeZone: TrimmedNonEmptyString,
  sinceDay: UsageDay,
  untilDay: UsageDay,
  buckets: ForwardCompatibleArray(UsageBucket),
  sources: ForwardCompatibleArray(UsageSource),
  pricing: UsagePricing,
  scanDurationMs: NonNegativeInt,
  /** The filter the server applied; absent means unfiltered, including servers that predate filters. */
  modelFilter: Schema.optional(UsageModelFilter),
  /** Absent from servers that read every provider without asking. */
  accessRequests: Schema.optional(ForwardCompatibleArray(UsageAccessRequest)),
});
export type UsageSummary = typeof UsageSummary.Type;
