import type { ServerProviderCompatibilityAdvisory } from "@consola/harness-core";
import type { ProviderCompatibilityLookup } from "@consola/harness-core/server/compatibility";
import * as ModelCatalog from "@consola/harness-core/server/ModelCatalog";
import { satisfiesSemverRange } from "@consola/harness-core/shared/semver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/**
 * What a host answers for Antigravity from t3's bundled model manifest
 * (`apps/server/src/provider/model-manifest.json` at c1bc3845): its compatibility policy for
 * this release (t3's server 0.1.13), rated the way t3's server rates a version
 * (`providerCompatibility.ts`), and its model catalog. The manifest is the host's, so the tests
 * t3 ran against it read this copy of its Antigravity entry.
 */
const VERSION_PATTERN = /^(?:agy_acp_server_)?(\d+\.\d+\.\d+)(?:-[0-9A-Za-z.-]+)?$/u;
const RECOMMENDED_RANGE = ">=1.5.12 <2";
const RANGES = [
  { range: ">=1.5.0 <2", status: "supported" },
  { range: "<1.5.0", status: "broken" },
] as const;

export const bundledAntigravityAdvisory = (
  version: string | null,
): ServerProviderCompatibilityAdvisory => {
  const unprefixed = version?.replace(/^v/, "");
  const stable = unprefixed?.match(VERSION_PATTERN)?.[1] || unprefixed;
  const status =
    stable && /^\d+\.\d+\.\d+$/.test(stable)
      ? (RANGES.find((entry) => satisfiesSemverRange(stable, entry.range))?.status ?? "unknown")
      : "unknown";
  return {
    status,
    message:
      status === "broken"
        ? `This provider version is known to be incompatible with this T3 Code release. Use ${RECOMMENDED_RANGE}.`
        : null,
    recommendedVersion: null,
    recommendedRange: RECOMMENDED_RANGE,
  };
};

export const bundledCompatibility: ProviderCompatibilityLookup = (driver, version) =>
  Effect.succeed(driver === "antigravity" ? bundledAntigravityAdvisory(version) : undefined);

const ANTIGRAVITY_CATALOG: ModelCatalog.ProviderCatalog = {
  defaultChatModel: "gemini-3.8-flash-high",
  models: (
    [
      ["gemini-4-carbon", "Gemini 4 Carbon", "current"],
      ["gemini-4-argon", "Gemini 4 Argon", "current"],
      ["gemini-3.8-flash", "Gemini 3.8 Flash", "current"],
      ["gemini-3.8-flash-high", "Gemini 3.8 Flash (High)", "current"],
      ["gemini-3.8-flash-medium", "Gemini 3.8 Flash (Medium)", "current"],
      ["gemini-3.8-flash-low", "Gemini 3.8 Flash (Low)", "current"],
      ["gemini-3.7-flash-high", "Gemini 3.7 Flash (High)", "legacy"],
      ["gemini-3.7-flash-medium", "Gemini 3.7 Flash (Medium)", "legacy"],
      ["gemini-3.7-flash-low", "Gemini 3.7 Flash (Low)", "legacy"],
      ["gemini-3.6-flash-high", "Gemini 3.6 Flash (High)", "legacy"],
      ["gemini-3.6-flash-medium", "Gemini 3.6 Flash (Medium)", "legacy"],
      ["gemini-3.6-flash-low", "Gemini 3.6 Flash (Low)", "legacy"],
      ["gemini-pro-agent", "Gemini 3.1 Pro (High)", "legacy"],
      ["gemini-3.1-pro-low", "Gemini 3.1 Pro (Low)", "legacy"],
    ] as const
  ).map(([slug, name, status]) => ({
    slug,
    name,
    status,
    capabilities: null,
    adapter: undefined,
    profileAdapter: undefined,
  })),
};

const catalogFor = (driverKind: string) =>
  driverKind === "antigravity" ? ANTIGRAVITY_CATALOG : undefined;

/** t3's `ModelManifest.layerTest` catalog, Antigravity's part: the bundled manifest only. */
export const layerBundledModelCatalog = Layer.succeed(
  ModelCatalog.ModelCatalog,
  ModelCatalog.ModelCatalog.of({
    current: (driverKind) => Effect.succeed(catalogFor(driverKind)),
    bundled: catalogFor,
    refreshInBackground: Effect.void,
  }),
);
