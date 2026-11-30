/**
 * What the permissions switcher reads, with no view: the words for each access mode
 * (`RuntimeMode`), the modes a thread's harness offers, and what the switcher shows for the mode a
 * thread is in. `PermissionsControl.tsx` draws over these.
 */
import type { RuntimeMode } from '@consola/conversation';

/** The switcher's heading, and its group's name for a screen reader. */
export const PERMISSIONS_HEADING = 'Permissions';

/**
 * When a change reaches the agent: the host stores it at once, and the next turn runs in it. A
 * harness that changes its mode in place (Codex) runs the next turn in it, the turn under way
 * keeping its own; one that cannot (Claude) starts again in it at the next message, and the host
 * refuses the change while a turn runs (`@consola/host`, "The host never moves a thread's access
 * mode").
 */
export const RUNTIME_MODE_TIMING = 'A change applies from the next message.';

/** The words for each access mode, with what it lets the agent do unasked, as t3 says them. */
export const RUNTIME_MODE_WORDS: Readonly<
  Record<RuntimeMode, { readonly label: string; readonly description: string }>
> = {
  'approval-required': {
    label: 'Supervised',
    description: 'Ask before commands and file changes.',
  },
  'auto-accept-edits': {
    label: 'Auto-accept edits',
    description: 'Auto-approve edits, ask before other actions.',
  },
  auto: {
    label: 'Auto',
    description: 'Let the provider approve routine actions, ask before the rest.',
  },
  'full-access': {
    label: 'Full access',
    description: 'Allow commands and edits without prompts.',
  },
};

/** The modes, in the order the switcher lists them: least the agent may do unasked first. */
export const RUNTIME_MODES: readonly RuntimeMode[] = [
  'approval-required',
  'auto-accept-edits',
  'auto',
  'full-access',
];

/**
 * The modes a harness offers, from its provider's `supportedRuntimeModes`, in the switcher's
 * order: every mode where it lists none, as t3 reads it (Claude's and Codex's list none; Pi's
 * offers no `auto`).
 */
export function runtimeModesOffered(
  supported: readonly RuntimeMode[] | undefined,
): readonly RuntimeMode[] {
  if (supported === undefined || supported.length === 0) return RUNTIME_MODES;
  return RUNTIME_MODES.filter((mode) => supported.includes(mode));
}

/**
 * What the switcher says of a thread in `mode`, given the modes offered: the mode itself, and,
 * when its harness does not offer it, that the harness runs it as `approval-required` (as t3's
 * runtime policy does: `providerRuntimeMode`), never another mode in its place.
 */
export function runtimeModeNote(
  mode: RuntimeMode,
  offered: readonly RuntimeMode[],
): string | undefined {
  if (offered.includes(mode)) return undefined;
  return `${RUNTIME_MODE_WORDS[mode].label} is not one of this harness's modes: it runs as ${RUNTIME_MODE_WORDS['approval-required'].label}.`;
}
