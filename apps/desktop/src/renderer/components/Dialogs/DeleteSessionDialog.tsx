import { useEffect, useId, useState } from 'react';
import { create } from 'zustand';
import type { Session } from '../../../shared/workspace';
import { workspaceBridge } from '../../services/workspaceBridge';
import { worktreeCleanupBridge } from '../../services/worktreeCleanupBridge';
import { showToast } from '../../stores/toastStore';
import { deleteSessionCompletely } from '../../utils/sessionActions';
import { ConfirmDialog } from './ConfirmDialog';
import {
  ALSO_REMOVE_WORKTREE,
  asksMainAboutWorktree,
  deleteDescription,
  deleteOptionsOf,
  withPreview,
} from './deleteSessionChoice';
import type { DeleteRequest } from './deleteSessionChoice';

interface DeleteSessionDialogState {
  request: DeleteRequest | null;
  close: () => void;
  setRemoveWorktree: (removeWorktree: boolean) => void;
}

/**
 * A store rather than props because the openers — a sidebar row, the
 * command palette — unmount before the question is answered: the palette
 * closes when a command is chosen.
 */
const useDeleteSessionDialogStore = create<DeleteSessionDialogState>((set) => ({
  request: null,
  close: () => set({ request: null }),
  setRemoveWorktree: (removeWorktree) =>
    set((state) => (state.request ? { request: { ...state.request, removeWorktree } } : state)),
}));

/**
 * Ask before deleting a session, saying what happens to its worktree and
 * branch first. The sentence is main's: it judged the folder the session works
 * in (its own `cwd`, or the worktree its agent moved to) with the same rules
 * the delete itself will use. When that worktree is the session's own, main
 * also offers to remove it with the session, and the person's answer goes
 * with the delete.
 */
export function requestSessionDelete(workspaceId: string, session: Session, label = session.name) {
  // Nothing to ask main for a session with no folder of its own: the delete is
  // the one it always was.
  if (!asksMainAboutWorktree(session)) {
    useDeleteSessionDialogStore.setState({
      request: { workspaceId, session, label, worktree: null },
    });
    return;
  }
  useDeleteSessionDialogStore.setState({ request: { workspaceId, session, label } });
  void workspaceBridge
    .previewSessionDelete(workspaceId, session.id)
    .catch(() => ({ worktree: null }))
    .then((preview) => {
      const current = useDeleteSessionDialogStore.getState().request;
      if (current?.session.id !== session.id) return;
      useDeleteSessionDialogStore.setState({ request: withPreview(current, preview) });
    });
}

/** Mounted once, beside the other app-wide dialogs. */
export function DeleteSessionDialog() {
  const request = useDeleteSessionDialogStore((state) => state.request);
  const close = useDeleteSessionDialogStore((state) => state.close);
  const setRemoveWorktree = useDeleteSessionDialogStore((state) => state.setRemoveWorktree);
  const checkboxId = useId();
  // Kept while the dialog animates closed, so its text does not blank out.
  const [shown, setShown] = useState<DeleteRequest | null>(request);
  useEffect(() => {
    if (request) setShown(request);
  }, [request]);

  // A worktree removal finishes after the delete returns: say how it went.
  useEffect(
    () =>
      worktreeCleanupBridge.onDeleted((outcome) => {
        if (outcome.message) showToast(outcome.message);
      }),
    [],
  );

  const choice = shown?.choice;

  return (
    <ConfirmDialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title="Delete session"
      description={deleteDescription(shown?.label ?? '', shown?.worktree)}
      confirmLabel="Delete"
      destructive
      onConfirm={async () => {
        if (!request) return;
        const outcome = await deleteSessionCompletely(
          request.workspaceId,
          request.session,
          deleteOptionsOf(request),
        );
        if (outcome?.message) showToast(outcome.message);
      }}
    >
      {choice === undefined ? null : (
        <label className="dialog-checkbox" htmlFor={checkboxId} title={choice.path}>
          <input
            id={checkboxId}
            type="checkbox"
            checked={shown?.removeWorktree ?? choice.defaultRemove}
            disabled={request === null}
            onChange={(event) => setRemoveWorktree(event.target.checked)}
          />
          <span>{ALSO_REMOVE_WORKTREE}</span>
        </label>
      )}
    </ConfirmDialog>
  );
}
