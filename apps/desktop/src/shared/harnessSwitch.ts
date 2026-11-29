import type { Session } from './workspace';

/**
 * How a session's conversation would reach another harness.
 *
 * - `native`: both harnesses run the same CLI, which forks the conversation
 *   itself once its transcript is where that harness looks — nothing is lost.
 * - `handoff`: the new harness starts a fresh conversation and reads a
 *   transcript of the old one: prompts, replies and the tools used, without
 *   what those tools returned.
 * - `unstarted`: nothing has been said yet, so there is nothing to carry.
 */
export type HarnessSwitchMode = 'native' | 'handoff' | 'unstarted';

/**
 * What switching a session to one harness would do, decided in main so the
 * renderer never reasons about drivers. `summary` and `reason` are written
 * for the person choosing.
 */
export type HarnessSwitchPreview =
  | {
      harnessId: string;
      ok: true;
      mode: HarnessSwitchMode;
      summary: string;
      /** The harness is at its usage limit for every model until this time, as its CLI said. */
      limitedUntil?: number;
    }
  | { harnessId: string; ok: false; reason: string };

/**
 * What a switch did, which may be less than its preview promised — a
 * conversation found empty starts fresh. `summary` is said to the person by
 * Consola itself: a CLI that opens on its own screen (Claude does) hides
 * anything printed in the terminal before it.
 */
export interface HarnessSwitchResult {
  session: Session;
  mode: HarnessSwitchMode;
  summary: string;
}

/**
 * Whether a session offers Switch harness: an interactive session in a terminal. A conductor
 * stays on its harness, and a conversation on the machine host (`onMachineHost`, 42.39) has no
 * terminal to move and no transcript under its id to carry, so neither is offered the switch.
 * Main refuses both in words, should one ask (`HarnessSwitcher`).
 */
export function offersHarnessSwitch(session: Pick<Session, 'kind' | 'onMachineHost'>): boolean {
  return session.kind === 'interactive' && session.onMachineHost !== true;
}
