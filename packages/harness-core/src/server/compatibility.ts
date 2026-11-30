import type { ProviderDriverKind, ProviderInstanceId } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import { ProviderSetupError } from '../providerSetup.ts';
import type { ServerProviderCompatibilityAdvisory } from '../serverProvider.ts';

/** Rates a detected provider version against the host's compatibility policy. */
export type ProviderCompatibilityLookup = (
  driver: ProviderDriverKind,
  version: string,
) => Effect.Effect<ServerProviderCompatibilityAdvisory | undefined>;

export const noCompatibilityPolicy: ProviderCompatibilityLookup = () => Effect.undefined;

/** The one message for a version the policy rates `broken`; `action` names how it is updated. */
export function brokenVersionDetail(input: {
  readonly name: string;
  readonly version: string;
  readonly advisory: ServerProviderCompatibilityAdvisory | undefined;
  readonly action?: string;
}): string | undefined {
  if (input.advisory?.status !== 'broken') return undefined;
  const target =
    input.advisory.recommendedVersion ?? input.advisory.recommendedRange ?? 'a newer version';
  return `${input.name} ${input.version} does not work with this Consola release. ${input.action ?? `Update ${input.name}`} to ${target}, then retry.`;
}

/** The one refusal for a runtime the policy rates `broken`; `action` names how this runtime is updated. */
export function brokenRuntimeError(input: {
  readonly instanceId: ProviderInstanceId;
  readonly name: string;
  readonly version: string;
  readonly advisory: ServerProviderCompatibilityAdvisory | undefined;
  readonly action?: string;
}): ProviderSetupError | undefined {
  const detail = brokenVersionDetail(input);
  return detail === undefined
    ? undefined
    : new ProviderSetupError({ instanceId: input.instanceId, operation: 'runtime', detail });
}
