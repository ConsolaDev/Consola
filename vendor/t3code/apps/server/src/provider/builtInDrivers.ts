import {
  AcpRegistryDriver,
  type AcpRegistryDriverEnv,
} from "@consola/harness-acp-registry/server";
import { AntigravityDriver, type AntigravityDriverEnv } from "@consola/harness-antigravity/server";
import { ClaudeDriver, type ClaudeDriverEnv } from "@consola/harness-claude/server";
import { CodexDriver, type CodexDriverEnv } from "@consola/harness-codex/server";
import { CursorDriver, type CursorDriverEnv } from "@consola/harness-cursor/server";
import { FxDriver, type FxDriverEnv } from "@consola/harness-fx/server";
import { GrokDriver, type GrokDriverEnv } from "@consola/harness-grok/server";
import { OpenCodeDriver, type OpenCodeDriverEnv } from "@consola/harness-opencode/server";
import { MuseDriver, type MuseDriverEnv } from "@consola/harness-muse/server";
import { PiDriver, type PiDriverEnv } from "@consola/harness-pi/server";
import type {
  AnyProviderDriver,
  ProviderUsageReaderEnv,
} from "@consola/harness-core/server/driver";
import { KiroDriver, type KiroDriverEnv } from "@consola/harness-kiro/server";

export type BuiltInDriversEnv =
  | AcpRegistryDriverEnv
  | AntigravityDriverEnv
  | ClaudeDriverEnv
  | CodexDriverEnv
  | CursorDriverEnv
  | FxDriverEnv
  | GrokDriverEnv
  | KiroDriverEnv
  | OpenCodeDriverEnv
  | PiDriverEnv
  | MuseDriverEnv;

export const BUILT_IN_DRIVERS: ReadonlyArray<AnyProviderDriver<BuiltInDriversEnv>> = [
  CodexDriver,
  ClaudeDriver,
  CursorDriver,
  GrokDriver,
  FxDriver,
  OpenCodeDriver,
  AntigravityDriver,
  KiroDriver,
  PiDriver,
  MuseDriver,
  AcpRegistryDriver,
];

export type BuiltInUsageReadersEnv =
  | ProviderUsageReaderEnv<typeof ClaudeDriver>
  | ProviderUsageReaderEnv<typeof CodexDriver>
  | ProviderUsageReaderEnv<typeof GrokDriver>
  | ProviderUsageReaderEnv<typeof OpenCodeDriver>
  | ProviderUsageReaderEnv<typeof AntigravityDriver>
  | ProviderUsageReaderEnv<typeof CursorDriver>
  | ProviderUsageReaderEnv<typeof PiDriver>
  | ProviderUsageReaderEnv<typeof MuseDriver>;

/** Order matters: aggregation keeps the first duplicate record. */
export const BUILT_IN_USAGE_DRIVERS: ReadonlyArray<
  AnyProviderDriver<BuiltInDriversEnv, BuiltInUsageReadersEnv>
> = [
  ClaudeDriver,
  CodexDriver,
  GrokDriver,
  PiDriver,
  OpenCodeDriver,
  MuseDriver,
  AntigravityDriver,
  CursorDriver,
];
