import {
  AcpRegistryDriver,
  acpNativeSessionLoadFailed,
} from '@consola/harness-acp-registry/server';
import type { AcpRegistryDriverEnv } from '@consola/harness-acp-registry/server';
import {
  ClaudeDriver,
  claudeRefusedBeforePrompt,
  hasValidClaudeManifestAdapters,
} from '@consola/harness-claude/server';
import type { ClaudeDriverEnv } from '@consola/harness-claude/server';
import { CodexDriver, codexFailureCode, codexOutcomeUnknown } from '@consola/harness-codex/server';
import type { CodexDriverEnv } from '@consola/harness-codex/server';
import type { AnyProviderDriver } from '@consola/harness-core/server/driver';
import { OpenCodeDriver } from '@consola/harness-opencode/server';
import type { OpenCodeDriverEnv } from '@consola/harness-opencode/server';
import { PiDriver } from '@consola/harness-pi/server';
import type { PiDriverEnv } from '@consola/harness-pi/server';
import type { SessionSpec } from '../core/sessionSpec.ts';
import { withoutCliCredentialsDriver } from './credentials.ts';
import {
  DRIVER_KIND_BY_HARNESS,
  HOST_MANIFEST_CHECKS,
  HOST_SETTINGS_FORMS,
  HOST_TURN_FAILURES,
  defaultModelSelection,
  registerAcpKnowledge,
  registerClaudeKnowledge,
  registerCodexKnowledge,
  titleModelSelection,
} from './harnessKnowledge.ts';

export {
  DRIVER_KIND_BY_HARNESS,
  HOST_MANIFEST_CHECKS,
  HOST_SETTINGS_FORMS,
  HOST_TURN_FAILURES,
  defaultModelSelection,
  titleModelSelection,
};

registerClaudeKnowledge({
  refusedBeforePrompt: claudeRefusedBeforePrompt,
  hasValidManifestAdapters: hasValidClaudeManifestAdapters,
});
registerCodexKnowledge({
  outcomeUnknown: codexOutcomeUnknown,
  failureCode: codexFailureCode,
});
registerAcpKnowledge({
  nativeSessionLoadFailed: acpNativeSessionLoadFailed,
});

export type HostDriversEnv =
  | AcpRegistryDriverEnv
  | ClaudeDriverEnv
  | CodexDriverEnv
  | OpenCodeDriverEnv
  | PiDriverEnv;

/**
 * t3's drivers for the CLIs a Consola session offers, in the order t3's `BUILT_IN_DRIVERS` (its
 * server's `provider/builtInDrivers.ts`, gone with 42.14: the orchestration names no harness)
 * listed them. Cursor is never one of them, and Antigravity's harness is not registered. Not
 * exported: the host only ever hydrates them guarded, as `HOST_DRIVERS`.
 */
const UNGUARDED_HOST_DRIVERS: ReadonlyArray<AnyProviderDriver<HostDriversEnv>> = [
  CodexDriver,
  ClaudeDriver,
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
