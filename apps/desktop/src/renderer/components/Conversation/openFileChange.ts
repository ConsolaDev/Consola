import { keyboardInSidePanel, focusTrigger } from '../SidePanel/keyboardAfterClose';
import { useCheckoutStore } from '../../stores/checkoutStore';
import { useGitReviewStore } from '../../stores/gitReviewStore';
import { useGitStatusStore } from '../../stores/gitStatusStore';
import { useSidePanelStore } from '../../stores/sidePanelStore';
import { showToast } from '../../stores/toastStore';
import { currentTabFacts } from '../../utils/sidePanelActions';

/** What the person is told of a file that is not in the session's folder. */
export const NOT_IN_THE_FOLDER = 'That file is not in this session’s folder.';
/** What the person is told of a file git lists no change of. */
export const NO_CHANGE_TO_SHOW =
  'Git has no uncommitted change in that file. It may be committed already.';

/** The parts of a path, with `.` and `..` read: null when it climbs past its start. */
function partsOf(path: string): string[] | null {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part !== '..') parts.push(part);
    else if (parts.pop() === undefined) return null;
  }
  return parts;
}

/**
 * Where `path` is inside a checkout, as git names it (`src/app.ts`), or null when it is not a file
 * inside it. The path is the agent's text, so it is only compared and never opened: an absolute
 * one must be under one of `roots` (the checkout's folder, by each name it is known under), a
 * relative one is read from the checkout, and one that climbs out with `..` is refused.
 */
export function pathInCheckout(path: string, roots: readonly string[]): string | null {
  if (path.includes('\0')) return null;
  const parts = partsOf(path);
  if (parts === null || parts.length === 0) return null;
  if (!path.startsWith('/')) return parts.join('/');
  for (const root of roots) {
    const rootParts = root.startsWith('/') ? partsOf(root) : null;
    if (rootParts === null || parts.length <= rootParts.length) continue;
    if (rootParts.every((part, index) => part === parts[index])) {
      return parts.slice(rootParts.length).join('/');
    }
  }
  return null;
}

/** The latest press: an answer to an earlier one shows nothing. */
let latest = 0;

/**
 * Shows a file an agent's edit changed in the side panel's Changes tab, on the person's press. Git
 * is asked first, and the tab opens only for a file it lists as changed in the session's own
 * checkout (`root`). For any other path a line says why and nothing opens, whatever the path
 * names. Nothing opens either once the person has moved to another session.
 *
 * It takes no keyboard. Only when the press was in a tab that Changes now covers (a side chat's)
 * does the keyboard go to the Changes tab, so it does not land on the page's body.
 */
export async function openFileInChanges(ask: {
  readonly sessionId: string;
  readonly root: string;
  readonly path: string;
}): Promise<void> {
  const { sessionId, root, path } = ask;
  latest += 1;
  const press = latest;
  // Git's own name for the folder too: the agent's is the real path, `root` may go by a link.
  const checkout = useCheckoutStore.getState().byPath[root];
  const roots = checkout && checkout.kind !== 'none' ? [root, checkout.root] : [root];
  const file = pathInCheckout(path, roots);
  if (file === null) {
    showToast(NOT_IN_THE_FOLDER);
    return;
  }
  await useGitStatusStore.getState().refresh(root);
  const facts = currentTabFacts();
  if (press !== latest || facts?.session.id !== sessionId || facts.checkoutPath !== root) return;
  const git = useGitStatusStore.getState();
  if (git.rootPath !== root) return;
  if (git.statsRoot !== root || !git.isGitRepo || !git.fileStatuses.has(file)) {
    showToast(NO_CHANGE_TO_SHOW);
    return;
  }
  const wasInSidePanel = keyboardInSidePanel();
  // The tab first: the list scrolls to the file as it draws, and a hidden one has nowhere to go.
  useSidePanelStore.getState().openKind(sessionId, 'changes');
  const review = useGitReviewStore.getState();
  review.setFileExpanded(file, true);
  review.setScrollToFile(file);
  if (!wasInSidePanel) return;
  requestAnimationFrame(() => {
    const focused = document.activeElement;
    if (focused === null || focused === document.body || focused.closest('[hidden]')) {
      focusTrigger('changes');
    }
  });
}
