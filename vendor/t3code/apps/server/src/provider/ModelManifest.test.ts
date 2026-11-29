// Consola's file (vendor/t3code/UPSTREAM.md, "Forked out of this folder", 42.12). t3 tested this
// fallback through Codex's installation ("uses bundled Codex compatibility when the remote
// manifest omits its policy", in CodexInstallation.test.ts). Since Codex left for
// `@consola/harness-codex`, its installation asks the host to rate a version
// (`ProviderHost.compatibility`), and the server answers from its manifest here
// (`ProviderHostLive`), so the case is the server's.
import { assert, describe, it } from "@effect/vitest";
import { ProviderDriverKind } from "@consola/conversation";

import { BUNDLED_MODEL_MANIFEST, providerCompatibility } from "./ModelManifest.ts";

const CODEX = ProviderDriverKind.make("codex");

describe("providerCompatibility", () => {
  it("uses the bundled Codex policy when the remote manifest omits its own", () => {
    const remote = { ...BUNDLED_MODEL_MANIFEST, compatibility: [] };
    assert.strictEqual(providerCompatibility(remote, CODEX, "0.156.0")?.status, "supported");
    assert.strictEqual(providerCompatibility(remote, CODEX, "0.150.0")?.status, "unsupported");
    assert.strictEqual(providerCompatibility(remote, CODEX, "0.140.0")?.status, "broken");
  });

  it("takes the remote manifest's policy where it has one", () => {
    const bundled = BUNDLED_MODEL_MANIFEST.compatibility?.find((policy) => policy.driver === CODEX);
    assert.isDefined(bundled);
    const remote = {
      ...BUNDLED_MODEL_MANIFEST,
      compatibility: [{ ...bundled, ranges: [{ range: ">=0.0.0", status: "broken" as const }] }],
    };
    assert.strictEqual(providerCompatibility(remote, CODEX, "0.156.0")?.status, "broken");
  });
});
