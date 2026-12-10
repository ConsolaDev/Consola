import {
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
} from '@consola/harness-core';
import { ProviderDriverKind } from '@consola/conversation';
import type { ModelSelection } from '@consola/conversation';
import { acpRegistryClient } from '@consola/harness-acp-registry/client';
import { claudeClient } from '@consola/harness-claude/client';
import { codexClient } from '@consola/harness-codex/client';
import { openCodeClient } from '@consola/harness-opencode/client';
import { piClient } from '@consola/harness-pi/client';
import { combineHarnessFailures } from '@consola/orchestration/orchestration-v2/ProviderTurnFailures.ts';
import type { ProviderTurnFailuresShape } from '@consola/orchestration/orchestration-v2/ProviderTurnFailures.ts';
import type { ModelManifestCheck } from '@consola/orchestration/provider/ModelManifest.ts';
import type { ProviderSettingsForm } from '@consola/orchestration/provider/ProviderSettingsCatalog.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';

/** Which t3 driver runs each harness a `SessionSpec` names. */
export const DRIVER_KIND_BY_HARNESS: Readonly<Record<SessionSpec['harness'], ProviderDriverKind>> =
  {
    claude: ProviderDriverKind.make('claudeAgent'),
    codex: ProviderDriverKind.make('codex'),
    opencode: ProviderDriverKind.make('opencode'),
    pi: ProviderDriverKind.make('pi'),
    acp: ProviderDriverKind.make('acpRegistry'),
  };

/** Which `SessionSpec['harness']` each driver kind belongs to, in registration order. */
export const HARNESS_BY_DRIVER_KIND: Readonly<Record<string, SessionSpec['harness']>> = {
  [DRIVER_KIND_BY_HARNESS.codex]: 'codex',
  [DRIVER_KIND_BY_HARNESS.claude]: 'claude',
  [DRIVER_KIND_BY_HARNESS.opencode]: 'opencode',
  [DRIVER_KIND_BY_HARNESS.pi]: 'pi',
  [DRIVER_KIND_BY_HARNESS.acp]: 'acp',
};

/** t3's default model on the harness's default instance, for a session that names none. */
export function defaultModelSelection(harness: SessionSpec['harness']): ModelSelection {
  const driver = DRIVER_KIND_BY_HARNESS[harness];
  return {
    instanceId: defaultInstanceIdForDriver(driver),
    model: DEFAULT_MODEL_BY_PROVIDER[driver] ?? 'default',
  };
}

/**
 * Where a session's thread titles are generated: the session's own provider instance, on the model
 * t3 picks for that driver's text generation (`defaultTextGenerationModel` in
 * `@t3tools/shared/serverSettings`, not exported: its per-driver text model, else its default
 * model). t3 defaults `textGenerationModelSelection` to Codex whatever the thread runs on.
 */
export function titleModelSelection(spec: SessionSpec): ModelSelection {
  const driver = DRIVER_KIND_BY_HARNESS[spec.harness];
  return {
    instanceId: spec.modelSelection?.instanceId ?? defaultInstanceIdForDriver(driver),
    model:
      DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[driver] ??
      DEFAULT_MODEL_BY_PROVIDER[driver] ??
      'default',
  };
}

/**
 * The settings forms of the harnesses the host registers, which the orchestration reads
 * (`ProviderSettingsCatalog`): which fields of an instance's settings are secrets, and which
 * drivers a managed policy may name. One for every driver of `HOST_DRIVERS` (`drivers.test.ts`).
 * OpenCode's server password goes only to the server address it was saved for, as t3's
 * `settingsSecrets.ts` held.
 */
export const HOST_SETTINGS_FORMS: readonly ProviderSettingsForm[] = [
  codexClient,
  claudeClient,
  { ...openCodeClient, secretDestination: ['serverPassword', 'serverUrl'] },
  piClient,
  acpRegistryClient,
];

let claudeRefusedBeforePromptFn: ProviderTurnFailuresShape['refusedBeforePrompt'] = () => false;
let claudeManifestCheckFn: ModelManifestCheck['check'] = () => true;
let codexOutcomeUnknownFn: ProviderTurnFailuresShape['outcomeUnknown'] = () => false;
let codexFailureCodeFn: ProviderTurnFailuresShape['failureCode'] = () => undefined;
let acpNativeSessionLoadFailedFn: ProviderTurnFailuresShape['nativeSessionLoadFailed'] = () =>
  false;

/** Registers Claude's failure and manifest checks once its server module is loaded. */
export function registerClaudeKnowledge(hooks: {
  readonly refusedBeforePrompt: ProviderTurnFailuresShape['refusedBeforePrompt'];
  readonly hasValidManifestAdapters: ModelManifestCheck['check'];
}): void {
  claudeRefusedBeforePromptFn = hooks.refusedBeforePrompt;
  claudeManifestCheckFn = hooks.hasValidManifestAdapters;
}

/** Registers Codex's failure checks once its server module is loaded. */
export function registerCodexKnowledge(hooks: {
  readonly outcomeUnknown: ProviderTurnFailuresShape['outcomeUnknown'];
  readonly failureCode: ProviderTurnFailuresShape['failureCode'];
}): void {
  codexOutcomeUnknownFn = hooks.outcomeUnknown;
  codexFailureCodeFn = hooks.failureCode;
}

/** Registers ACP's failure checks once its server module is loaded. */
export function registerAcpKnowledge(hooks: {
  readonly nativeSessionLoadFailed: ProviderTurnFailuresShape['nativeSessionLoadFailed'];
}): void {
  acpNativeSessionLoadFailedFn = hooks.nativeSessionLoadFailed;
}

/**
 * What the registered harnesses know of their own failures, which the orchestration's turn start
 * reads (`ProviderTurnFailures`): Claude's refusals before a prompt, Codex's unanswered requests
 * and failure codes, and an ACP agent's failed session reload. Each hook is populated when its
 * harness's server module loads (lazily in production, eagerly when `drivers.ts` is imported).
 */
export const HOST_TURN_FAILURES: ProviderTurnFailuresShape = combineHarnessFailures([
  { refusedBeforePrompt: (error) => claudeRefusedBeforePromptFn(error) },
  {
    outcomeUnknown: (error) => codexOutcomeUnknownFn(error),
    failureCode: (error) => codexFailureCodeFn(error),
  },
  { nativeSessionLoadFailed: (error) => acpNativeSessionLoadFailedFn(error) },
]);

/**
 * The registered harnesses' rules for their part of a fetched model manifest
 * (`ModelManifestChecks`): Claude's adapter metadata.
 */
export const HOST_MANIFEST_CHECKS: readonly ModelManifestCheck[] = [
  {
    expected: 'valid Claude adapter metadata',
    check: (manifest) => claudeManifestCheckFn(manifest),
  },
];
