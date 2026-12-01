import { useState } from 'react';
import { messageForSwitchFailure } from '../domain/messages';
import { switchWorkspace } from '../services/api';

/**
 * Switching to another of the person's workspaces, for every menu that offers it (the rail's and
 * the narrow page's). Choosing the one open does nothing. After a switch the page loads again
 * (`onSwitched`), since what it shows belongs to the workspace; a workspace not found may have
 * left the list, and signed out shows the sign-in card, so those load again too. `pending` holds
 * while the switch is on its way, and `failure` says why one did not go through until the next
 * try or `dismiss`.
 */
export function useWorkspaceSwitch(activeId: string | null, onSwitched: () => Promise<void>) {
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function open(workspaceId: string) {
    if (workspaceId === activeId) return;
    setPending(true);
    setFailure(null);
    const answer = await switchWorkspace(workspaceId);
    if (answer.kind === 'not-found' || answer.kind === 'unavailable') {
      setFailure(messageForSwitchFailure(answer));
    }
    if (answer.kind !== 'unavailable') await onSwitched();
    setPending(false);
  }

  return { open, pending, failure, dismiss: () => setFailure(null) };
}
