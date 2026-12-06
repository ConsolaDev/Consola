import type { DragEvent } from 'react';

/**
 * Dragging a row off the Snoozed shelf onto the list, which wakes it.
 *
 * A private MIME type rather than `text/plain`. The window-level drop guard
 * watches for files being dragged into the app, and a row that also announced
 * itself as plain text would be one more thing every other drop target had to
 * tell apart. `dataTransfer.types` is readable during `dragover` — where the
 * payload itself deliberately is not — so a target can decide whether it
 * wants a drag before anything has been dropped.
 *
 * Shared rather than inlined at both ends: this string is the whole contract
 * between the row that starts the drag and the list that accepts it, and a
 * typo in either would simply mean nothing is ever droppable.
 *
 * Buckets are derived from attention, so there is nothing to drag a row
 * between them, with this one exception: the one move between sections a drag
 * makes.
 */
export const SNOOZED_SESSION_DRAG_TYPE = 'application/x-consola-session-snoozed';

/** Start a snoozed row's drag. */
export function startSessionDrag(event: DragEvent, session: { id: string }): void {
  event.dataTransfer.setData(SNOOZED_SESSION_DRAG_TYPE, session.id);
  event.dataTransfer.effectAllowed = 'move';
}

/** Whether a drag in progress is a row off the Snoozed shelf. */
export function isSnoozedSessionDrag(event: DragEvent): boolean {
  return event.dataTransfer.types.includes(SNOOZED_SESSION_DRAG_TYPE);
}

/** The snoozed session dropped, or null when the drop carried none. */
export function droppedSnoozedSessionId(event: DragEvent): string | null {
  return event.dataTransfer.getData(SNOOZED_SESSION_DRAG_TYPE) || null;
}

/**
 * Whether a dragleave is the pointer actually leaving the target, rather than
 * crossing onto one of its own children.
 *
 * The list holds rows, and moving over any of them fires dragleave on the
 * list itself — so without this the drop highlight flickers off while the
 * pointer is still squarely inside it.
 */
export function leftDropTarget(event: DragEvent): boolean {
  const next = event.relatedTarget;
  return !(next instanceof Node) || !event.currentTarget.contains(next);
}
