import { ProviderDriverKind } from "@consola/conversation";
import { defineProviderClient } from "@consola/harness-core/client";

import { AntigravitySettings } from "./settings.ts";

// t3 kept this entry inline in client-runtime's registry (`providerClients.ts`), with no icon:
// its web app draws Antigravity's from its own icon set.
export const antigravityClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("antigravity"),
  label: "Antigravity",
  modelFamilies: ["Gemini "],
  acpRegistryAgentIds: ["antigravity-acp"],
  settingsSchema: AntigravitySettings,
});
