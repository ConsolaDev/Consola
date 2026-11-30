/**
 * The access mode a new thread of the machine host opens in. Desktop main asks for the person's
 * last choice (`OpenRequest.runtimeMode`, from its own preferences: main is the person's own app,
 * and no client over the socket names it); a thread the record holds already keeps its own, and
 * only the person's switcher changes it after (`thread.runtime-mode.set`).
 */
import type { RuntimeMode } from '@consola/conversation';

/** Every access mode, in the order of what it lets the agent do unasked, least first. */
export const RUNTIME_MODE_ORDER = [
  'approval-required',
  'auto-accept-edits',
  'auto',
  'full-access',
] as const satisfies readonly RuntimeMode[];

/** The mode a thread opens in when nobody asked for one: it asks before it acts. */
export const DEFAULT_OPENING_MODE: RuntimeMode = 'approval-required';

export function isRuntimeMode(value: unknown): value is RuntimeMode {
  return RUNTIME_MODE_ORDER.some((mode) => mode === value);
}

/**
 * The mode a new thread opens in, given the one asked for and the modes its harness offers
 * (`supported`, its provider's `supportedRuntimeModes`; none listed offers every mode, as t3
 * reads it): the one asked for where it is offered; else the nearest offered mode below it, so a
 * thread never opens letting the agent do more than the person chose; else
 * `approval-required`, which every harness runs a mode it does not offer as.
 */
export function openingRuntimeMode(
  asked: RuntimeMode | undefined,
  supported: readonly RuntimeMode[] | undefined,
): RuntimeMode {
  if (asked === undefined) return DEFAULT_OPENING_MODE;
  const offered = (mode: RuntimeMode) =>
    supported === undefined || supported.length === 0 || supported.includes(mode);
  const below = RUNTIME_MODE_ORDER.slice(0, RUNTIME_MODE_ORDER.indexOf(asked) + 1).reverse();
  return below.find(offered) ?? DEFAULT_OPENING_MODE;
}
