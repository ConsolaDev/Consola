import { useCallback, useMemo, useRef, useState } from 'react';
import type { ConversationSandboxLinks } from '@consola/conversation-ui';
import { hashOfLink, nextLinksRead, scopeRefusalWords } from '../domain/sandboxLinks';
import type { SandboxLink, SandboxLinkScope } from '../domain/sandboxLinks';
import { sandboxLinksService } from '../services/sandboxLinks';
import { usePoll } from './usePoll';

/** Whether two reads of the links say the same, so the card is handed nothing new. */
const sameLinks = (a: readonly SandboxLink[], b: readonly SandboxLink[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * A session's sandbox links for its conversation's cards (42.49, CON-217), read from the API: every
 * `LINKS_POLL_MS` while the session runs, once more as it ends, then no more (`nextLinksRead`), and
 * never while the tab is hidden (`usePoll`). `undefined` for a page that keeps none (an agent run's:
 * no person owns its links), so its tool rows stay plain. The object is made anew only when the
 * links change, so the timeline is not drawn again for a read that says nothing new.
 *
 * Open goes to this page's own `#/links/<session id>/<port>` (`hashOfLink`), which asks the API
 * for the link's address as the person when it opens: the card never holds a grant. A change of who
 * may open a link settles only once the links were read again, so the card shows the change, and
 * fails with the API's refusal in words.
 */
export function useSandboxLinks(
  workspaceId: string,
  sessionId: string,
  ended: boolean,
  enabled: boolean,
): ConversationSandboxLinks | undefined {
  const [links, setLinks] = useState<SandboxLink[] | undefined>(undefined);
  const shown = useRef<SandboxLink[] | undefined>(undefined);

  const refresh = useCallback(
    async (current: () => boolean): Promise<void> => {
      const answer = await sandboxLinksService.loadLinks({ id: workspaceId }, sessionId);
      // Only a list is shown: a read that fails keeps what the cards show.
      if (!current() || answer.kind !== 'listed') return;
      if (shown.current !== undefined && sameLinks(shown.current, answer.links)) return;
      shown.current = answer.links;
      setLinks(answer.links);
    },
    [workspaceId, sessionId],
  );

  usePoll(
    `${workspaceId}/${sessionId}/${ended ? 'ended' : 'running'}/${enabled}`,
    async (current) => {
      if (!enabled) return null;
      await refresh(current);
      // A new key (the session ending) reads at once; after that read, no more once it has ended.
      return nextLinksRead({ ended, readSinceEnd: true });
    },
  );

  const setScope = useCallback(
    async (port: number, scope: SandboxLinkScope): Promise<void> => {
      const answer = await sandboxLinksService.setScope(
        { id: workspaceId },
        sessionId,
        port,
        scope,
      );
      if (answer.kind !== 'changed') throw new Error(scopeRefusalWords(answer));
      await refresh(() => true);
    },
    [workspaceId, sessionId, refresh],
  );

  const openHref = useCallback((port: number) => hashOfLink({ sessionId, port }), [sessionId]);

  return useMemo(
    () => (enabled ? { links, openHref, setScope } : undefined),
    [enabled, links, openHref, setScope],
  );
}
