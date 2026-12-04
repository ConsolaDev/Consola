import type { GroupId } from '../../sidePanel/layout';

/**
 * The group of each session's side panel the person last pressed in, which
 * ⌘W closes the front tab of when the keyboard is in no group. Kept for the
 * run, in memory, never stored: a pointer's last place says nothing at the
 * next launch.
 */
const pressed = new Map<string, GroupId>();

export function notePressedGroup(sessionId: string, groupId: GroupId): void {
  pressed.set(sessionId, groupId);
}

/** The group last pressed in in this session's side panel, if any; it may have closed since. */
export function pressedGroupOf(sessionId: string): GroupId | null {
  return pressed.get(sessionId) ?? null;
}
