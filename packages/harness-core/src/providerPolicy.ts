import * as Schema from 'effect/Schema';
import type { ProviderInteractionMode, RuntimeMode } from '@consola/conversation';

export const ProviderApprovalPolicy = Schema.Literals([
  'untrusted',
  'on-failure',
  'on-request',
  'never',
]);
export type ProviderApprovalPolicy = typeof ProviderApprovalPolicy.Type;

export const ProviderSandboxMode = Schema.Literals([
  'read-only',
  'workspace-write',
  'danger-full-access',
]);
export type ProviderSandboxMode = typeof ProviderSandboxMode.Type;
export const DEFAULT_RUNTIME_MODE: RuntimeMode = 'full-access';

const RUNTIME_MODE_RANK: Record<RuntimeMode, number> = {
  'approval-required': 0,
  'auto-accept-edits': 1,
  auto: 2,
  'full-access': 3,
};

/** Whether `mode` grants the agent more than `ceiling`; no ceiling allows every mode. */
export const isRuntimeModeAbove = (mode: RuntimeMode, ceiling: RuntimeMode | undefined): boolean =>
  ceiling !== undefined && RUNTIME_MODE_RANK[mode] > RUNTIME_MODE_RANK[ceiling];
export const DEFAULT_PROVIDER_INTERACTION_MODE: ProviderInteractionMode = 'default';
