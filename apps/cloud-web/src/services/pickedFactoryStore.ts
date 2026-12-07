import { readPickedText } from '../domain/factoryPicker';

/*
 * The factory the person last picked in each workspace (or last opened, which picks it), in this
 * browser's storage, so the Agents panel shows it again on Overview, the Factories page or MCPs,
 * and after a reload. It is only a convenience: storage that is missing, full or refused (a
 * private window, blocked site data) reads as none and keeps nothing, and the panel shows the
 * first factory instead.
 */

const KEY_PREFIX = 'consola-cloud.picked-factory.';

/** The factory last picked in `workspaceId`, or null when storage holds nothing readable. */
export function readPickedFactory(workspaceId: string): string | null {
  try {
    return readPickedText(window.localStorage.getItem(`${KEY_PREFIX}${workspaceId}`));
  } catch {
    return null;
  }
}

/** Keeps `factoryId` as the one last picked in `workspaceId`, when storage takes it. */
export function writePickedFactory(workspaceId: string, factoryId: string): void {
  try {
    window.localStorage.setItem(`${KEY_PREFIX}${workspaceId}`, factoryId);
  } catch {
    // Only a convenience: the panel works the same without it.
  }
}
