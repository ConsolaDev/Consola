import { TrimmedNonEmptyString } from '@consola/conversation';
import type { ProviderDriverKind } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import * as Schema from 'effect/Schema';

import { ModelCapabilities } from '../model.ts';
import bundledManifestJson from './model-manifest.json' with { type: 'json' };
import type * as ModelCatalog from './ModelCatalog.ts';

/**
 * The models each harness offers, as t3's model manifest lists them per driver
 * (`model-manifest.json`, which ships with the package): a catalog of models and the profiles
 * they share, read the same way by every harness and by the server, which keeps the whole
 * manifest (its compatibility policies, its current models), fetches newer ones and caches them
 * (t3's `provider/ModelManifest.ts`).
 *
 * A harness reads its bundled catalog here (`bundledProviderCatalog`), and the live one through
 * the host's `ModelCatalog`. Each harness checks its own `adapter` metadata: a catalog holds it as
 * `unknown`.
 */

const MODEL_NEW_BADGE_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

export const ManifestModelStatus = Schema.Literals(['current', 'legacy']);

export const ManifestModelProfile = Schema.Struct({
  capabilities: Schema.optional(ModelCapabilities),
  adapter: Schema.optional(Schema.Unknown),
});

export const ManifestProviderModel = Schema.Struct({
  slug: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  shortName: Schema.optional(TrimmedNonEmptyString),
  subProvider: Schema.optional(TrimmedNonEmptyString),
  aliases: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  status: ManifestModelStatus,
  /** ISO date or timestamp of the model's public release, as published by its provider. */
  releasedAt: Schema.optional(Schema.String),
  profile: Schema.optional(TrimmedNonEmptyString),
  adapter: Schema.optional(Schema.Unknown),
});

export const ManifestProviderCatalog = Schema.Struct({
  defaults: Schema.optional(
    Schema.Struct({
      chat: Schema.optional(TrimmedNonEmptyString),
    }),
  ),
  profiles: Schema.Record(Schema.String, ManifestModelProfile),
  models: Schema.Array(ManifestProviderModel),
});
export type ManifestProviderCatalog = typeof ManifestProviderCatalog.Type;

/** The part of a model manifest that lists each driver's models. */
export const ProviderCatalogsManifest = Schema.Struct({
  providers: Schema.optional(Schema.Record(Schema.String, ManifestProviderCatalog)),
});
export type ProviderCatalogsManifest = typeof ProviderCatalogsManifest.Type;

/**
 * The manifest as it ships, undecoded: the server decodes it whole, with its compatibility
 * policies and its harnesses' adapter checks (t3's `provider/ModelManifest.ts`).
 */
export const BUNDLED_MODEL_MANIFEST_JSON: unknown = bundledManifestJson;

let cachedBundledProviderCatalogs: ProviderCatalogsManifest | undefined;

function getBundledProviderCatalogs(): ProviderCatalogsManifest {
  if (cachedBundledProviderCatalogs === undefined) {
    cachedBundledProviderCatalogs =
      Schema.decodeUnknownSync(ProviderCatalogsManifest)(bundledManifestJson);
  }
  return cachedBundledProviderCatalogs;
}

/** The bundled manifest's catalogs (decoded lazily on first access). */
export const BUNDLED_PROVIDER_CATALOGS: ProviderCatalogsManifest = {
  get providers() {
    return getBundledProviderCatalogs().providers;
  },
};

/** A driver's catalog from a manifest, or null when it lists none or its references break. */
export function resolveProviderCatalog(
  manifest: ProviderCatalogsManifest,
  driverKind: ProviderDriverKind,
  nowMs = DateTime.toEpochMillis(DateTime.nowUnsafe()),
): ModelCatalog.ProviderCatalog | null {
  const catalog = manifest.providers?.[driverKind];
  if (!catalog) return null;

  const seen = new Set<string>();
  const models: ModelCatalog.ProviderCatalogModel[] = [];
  for (const entry of catalog.models) {
    if (seen.has(entry.slug)) return null;
    seen.add(entry.slug);

    const profile = entry.profile ? catalog.profiles[entry.profile] : undefined;
    if (entry.profile && !profile) return null;

    const releasedAtMs = entry.releasedAt === undefined ? Number.NaN : Date.parse(entry.releasedAt);
    const showNewBadge =
      entry.status === 'current' &&
      nowMs >= releasedAtMs &&
      nowMs - releasedAtMs < MODEL_NEW_BADGE_DURATION_MS;

    models.push({
      slug: entry.slug,
      name: entry.name,
      ...(entry.shortName ? { shortName: entry.shortName } : {}),
      ...(entry.subProvider ? { subProvider: entry.subProvider } : {}),
      ...(entry.aliases ? { aliases: entry.aliases } : {}),
      ...(showNewBadge ? { badge: 'new' as const } : {}),
      status: entry.status,
      capabilities: profile?.capabilities ?? null,
      adapter: entry.adapter,
      profileAdapter: profile?.adapter,
    });
  }

  if (catalog.defaults?.chat !== undefined && !seen.has(catalog.defaults.chat)) return null;

  return { models, defaultChatModel: catalog.defaults?.chat };
}

/** A driver's catalog in the bundled manifest, or null when it lists none. */
export const bundledProviderCatalog = (
  driverKind: ProviderDriverKind,
  nowMs?: number,
): ModelCatalog.ProviderCatalog | null =>
  resolveProviderCatalog(getBundledProviderCatalogs(), driverKind, nowMs);
