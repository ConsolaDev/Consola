import {
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  defaultInstanceIdForDriver,
} from '@consola/harness-core';
import { ProviderDriverKind } from '@consola/conversation';
import type { ModelSelection } from '@consola/conversation';
import { acpRegistryClient } from '@consola/harness-acp-registry/client';
import {
  AcpRegistryDriver,
  acpNativeSessionLoadFailed,
} from '@consola/harness-acp-registry/server';
import type { AcpRegistryDriverEnv } from '@consola/harness-acp-registry/server';
import { antigravityClient } from '@consola/harness-antigravity/client';
import { AntigravityDriver } from '@consola/harness-antigravity/server';
import type { AntigravityDriverEnv } from '@consola/harness-antigravity/server';
import { claudeClient } from '@consola/harness-claude/client';
import {
  ClaudeDriver,
  claudeRefusedBeforePrompt,
  hasValidClaudeManifestAdapters,
} from '@consola/harness-claude/server';
import type { ClaudeDriverEnv } from '@consola/harness-claude/server';
import { codexClient } from '@consola/harness-codex/client';
import { CodexDriver, codexFailureCode, codexOutcomeUnknown } from '@consola/harness-codex/server';
import type { CodexDriverEnv } from '@consola/harness-codex/server';
import type { AnyProviderDriver } from '@consola/harness-core/server/driver';
import { openCodeClient } from '@consola/harness-opencode/client';
import { OpenCodeDriver } from '@consola/harness-opencode/server';
import type { OpenCodeDriverEnv } from '@consola/harness-opencode/server';
import { piClient } from '@consola/harness-pi/client';
import { PiDriver } from '@consola/harness-pi/server';
import type { PiDriverEnv } from '@consola/harness-pi/server';
import { combineHarnessFailures } from '@consola/orchestration/orchestration-v2/ProviderTurnFailures.ts';
import type { ProviderTurnFailuresShape } from '@consola/orchestration/orchestration-v2/ProviderTurnFailures.ts';
import type { ModelManifestCheck } from '@consola/orchestration/provider/ModelManifest.ts';
import type { ProviderSettingsForm } from '@consola/orchestration/provider/ProviderSettingsCatalog.ts';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { withoutCliCredentialsDriver } from './credentials.ts';

export type HostDriversEnv =
  | AcpRegistryDriverEnv
  | AntigravityDriverEnv
  | ClaudeDriverEnv
  | CodexDriverEnv
  | OpenCodeDriverEnv
  | PiDriverEnv;

/**
 * The drivers for the CLIs a Consola host registers, in t3's order. Cursor is never one of them.
 * Not exported: the host only ever hydrates them guarded, as `HOST_DRIVERS`.
 */
const UNGUARDED_HOST_DRIVERS: ReadonlyArray<AnyProviderDriver<HostDriversEnv>> = [
  CodexDriver,
  ClaudeDriver,
  AntigravityDriver,
  OpenCodeDriver,
  PiDriver,
  AcpRegistryDriver,
];

/**
 * The drivers a host can run: `UNGUARDED_HOST_DRIVERS`, each creating its instance without a CLI's login
 * (`withoutCliCredentialsDriver`). A session hydrates only the one its harness names
 * (`hostDriverFor`, `orchestration.ts`).
 *
 * Claude's driver runs the person's own `claude`: its adapter resolves `binaryPath` with t3's
 * `resolveClaudeSdkExecutablePath` and passes it as `pathToClaudeCodeExecutable`, never the
 * SDK's bundled copy.
 */
export const HOST_DRIVERS: ReadonlyArray<AnyProviderDriver<HostDriversEnv>> =
  UNGUARDED_HOST_DRIVERS.map(withoutCliCredentialsDriver);

/** Which t3 driver runs each harness a `SessionSpec` names. */
export const DRIVER_KIND_BY_HARNESS: Readonly<Record<SessionSpec['harness'], ProviderDriverKind>> =
  {
    claude: ProviderDriverKind.make('claudeAgent'),
    codex: ProviderDriverKind.make('codex'),
    antigravity: ProviderDriverKind.make('antigravity'),
    opencode: ProviderDriverKind.make('opencode'),
    pi: ProviderDriverKind.make('pi'),
    acp: ProviderDriverKind.make('acpRegistry'),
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
 * The one driver a session hydrates: its harness's, guarded. No other provider instance exists in
 * the session's composition, so no other CLI is probed, nothing (a thread title, the model
 * picker's provider switch) can reach another provider, and t3's provider list names only this one.
 */
export function hostDriverFor(harness: SessionSpec['harness']): AnyProviderDriver<HostDriversEnv> {
  const kind = DRIVER_KIND_BY_HARNESS[harness];
  const driver = HOST_DRIVERS.find((candidate) => candidate.driverKind === kind);
  if (driver === undefined) throw new Error(`HOST_DRIVERS has no driver for ${harness}.`);
  return driver;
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
  antigravityClient,
  { ...openCodeClient, secretDestination: ['serverPassword', 'serverUrl'] },
  piClient,
  acpRegistryClient,
];

/**
 * What the registered harnesses know of their own failures, which the orchestration's turn start
 * reads (`ProviderTurnFailures`): Claude's refusals before a prompt, Codex's unanswered requests
 * and failure codes, and an ACP agent's failed session reload.
 */
export const HOST_TURN_FAILURES: ProviderTurnFailuresShape = combineHarnessFailures([
  { refusedBeforePrompt: claudeRefusedBeforePrompt },
  { outcomeUnknown: codexOutcomeUnknown, failureCode: codexFailureCode },
  { nativeSessionLoadFailed: acpNativeSessionLoadFailed },
]);

/**
 * The registered harnesses' rules for their part of a fetched model manifest
 * (`ModelManifestChecks`): Claude's adapter metadata.
 */
export const HOST_MANIFEST_CHECKS: readonly ModelManifestCheck[] = [
  { expected: 'valid Claude adapter metadata', check: hasValidClaudeManifestAdapters },
];
