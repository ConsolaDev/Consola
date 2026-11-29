import { CodexSettings } from "@consola/harness-core";
import { ProviderDriverKind } from "@consola/conversation";
import { defineProviderClient } from "@consola/harness-core/client";

/**
 * Codex's client entry: its label, the model families its short names drop, the ACP registry
 * agent it stands for, and its settings form. A browser reads it (t3's `client-runtime` lists it
 * in `providerClients`), so it imports harness-core's contract side alone. t3 kept it as an
 * unnamed entry of that registry; Codex's icon is the web app's own, not the entry's.
 */
export const codexClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("codex"),
  label: "Codex",
  modelFamilies: ["GPT-", "GPT "],
  acpRegistryAgentIds: ["codex-acp"],
  settingsSchema: CodexSettings,
});
