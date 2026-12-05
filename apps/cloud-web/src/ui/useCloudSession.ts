import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  chatOnRead,
  keepsShownOn,
  sessionPollIntervalMs,
  shouldRenewPass,
} from '../domain/cloudSession';
import type {
  ChatHeld,
  CloudSession,
  CloudSessionPass,
  SessionAnswer,
} from '../domain/cloudSession';
import { messageForPassAnswer } from '../domain/cloudSessionMessages';
import { mergeChatFacts, NO_CHAT_FACTS } from '../domain/runFacts';
import type { ChatFacts } from '../domain/runFacts';
import type { MyWorkspace } from '../domain/workspace';
import { cloudSessionsService } from '../services/cloudSessions';
import { sweepOldChatLeftovers } from '../services/oldChatLeftovers';
import { usePoll } from './usePoll';

/** What reading one cloud session came to: not yet, the session, or why there is none. */
export type SessionView =
  | { kind: 'loading' }
  | { kind: 'shown'; session: CloudSession; failedAt: string | null }
  | { kind: 'refused'; answer: Exclude<SessionAnswer, { kind: 'found' }> };

/**
 * The way into a session's chat: none yet; `live`, with the first pass to its host (which names
 * where the host is), held across the session's end, after which the chat reads its record;
 * `stored`, for a session that had ended before the page held a chat, read from its record alone
 * from its end (`endedAt`, the API's epoch seconds); or why there is none (`refused`, the pass).
 */
export type ChatAccess =
  | { kind: 'none' }
  | { kind: 'live'; pass: CloudSessionPass }
  | { kind: 'stored'; endedAt: number | null }
  | { kind: 'refused'; message: string };

/**
 * What the chat asks of the page once it is open: the workspace its passes are asked in, whether
 * it may ask for another (the session still runs, `shouldRenewPass`), and what to do when the
 * API has none (read the session now: it may have ended).
 */
export type ChatConnect = {
  workspace: MyWorkspace;
  mayRenew: () => boolean;
  onNoPass: () => void;
};

/**
 * One cloud session, read while its run's page shows it, and the way into its chat.
 *
 * It reads the session again every 2 s while it starts and every 10 s while it runs (5 s for an
 * agent run, whose report moves), and never once it has ended. It asks the API for a pass once it
 * reads the session running, which opens the chat; the chat asks for every later pass itself
 * (`ChatConnect`), only while the session runs. The read that finds it ended keeps the chat
 * (`chatOnRead`): the chat is told the session ended, lets its host go, asks no pass again and
 * reads the record, so the conversation on screen stays. A session already ended when first read
 * opens its chat from its record alone, if it ever ran: one that never did (its start failed) has
 * no conversation, and its page shows why it ended. A read that fails while the API is out keeps the session
 * as it was read, saying when (`keepsShownOn`); any other refusal (gone, signed out, another
 * workspace) shows instead, and the chat goes with it.
 *
 * What its chat says of how the run ran (`tellFacts`) is kept here (`facts`), so the page still says
 * it while the chat is away, and what only a live host says stays once the record takes the chat's
 * place (`mergeChatFacts`).
 */
export function useCloudSession(workspace: MyWorkspace, sessionId: string) {
  const [view, setView] = useState<SessionView>({ kind: 'loading' });
  const [access, setAccess] = useState<ChatAccess>({ kind: 'none' });
  const [facts, setFacts] = useState<ChatFacts>(NO_CHAT_FACTS);
  const tellFacts = useCallback(
    (next: ChatFacts) =>
      setFacts((seen) => {
        const merged = mergeChatFacts(seen, next);
        return JSON.stringify(merged) === JSON.stringify(seen) ? seen : merged;
      }),
    [],
  );
  // What the chat before this one (t3's) kept in this browser goes, once per page load.
  useEffect(() => sweepOldChatLeftovers(), []);
  // What the reads and the chat's renewal see as they start.
  const latest = useRef({ view, access });
  latest.current = { view, access };

  const readNow = usePoll(`${workspace.id} ${sessionId}`, async (current) => {
    const answer = await cloudSessionsService.loadSession(workspace, sessionId);
    if (!current()) return null;
    if (answer.kind !== 'found') {
      const previous = latest.current.view;
      if (keepsShownOn(answer) && previous.kind === 'shown') {
        // The session stays as it was read, saying when; the next read may work.
        setView({ ...previous, failedAt: previous.failedAt ?? new Date().toISOString() });
        return sessionPollIntervalMs(previous.session);
      }
      // Gone, signed out or switched: the page says so, and a running chat unmounts with its pass.
      setView({ kind: 'refused', answer });
      setAccess({ kind: 'none' });
      return null;
    }

    const { session } = answer;
    setView({ kind: 'shown', session, failedAt: null });
    const next = chatOnRead(session, heldOf(latest.current.access));
    if (next === 'none') {
      setAccess({ kind: 'none' });
    } else if (next === 'stored') {
      setAccess({ kind: 'stored', endedAt: session.endedAt });
    } else if (next === 'ask-pass') {
      const pass = await cloudSessionsService.issuePass(workspace, sessionId);
      if (!current()) return null;
      if (pass.kind === 'issued') {
        setAccess({ kind: 'live', pass: pass.pass });
      } else if (pass.kind !== 'not-found') {
        setAccess({ kind: 'refused', message: messageForPassAnswer(pass) });
      }
      // Not found: the host has not said its address yet, or the session just ended. The next
      // read asks again, or finds it ended.
    }
    return sessionPollIntervalMs(session);
  });

  /** What the chat asks of the page, the same object while the session is shown. */
  const connect = useMemo<ChatConnect>(
    () => ({
      workspace,
      mayRenew: () => {
        const shown = latest.current.view;
        return shown.kind === 'shown' && shouldRenewPass(shown.session.status);
      },
      // The session has most likely ended: read it now, so the chat goes without waiting.
      onNoPass: () => readNow(),
    }),
    [workspace, readNow],
  );

  /**
   * A session the page learned of itself, a stop's answer: shown at once, its chat kept (and so
   * told the session ended), read from its record, or none for one stopped before it ran, then
   * read again, since a read already under way may predate it and must never be shown.
   */
  const showStopped = (session: CloudSession) => {
    setView({ kind: 'shown', session, failedAt: null });
    const next = chatOnRead(session, heldOf(latest.current.access));
    if (next === 'stored') setAccess({ kind: 'stored', endedAt: session.endedAt });
    else if (next === 'none') setAccess({ kind: 'none' });
    readNow();
  };

  return { view, access, readNow, connect, showStopped, facts, tellFacts };
}

/** One cloud session as a page holds it (`useCloudSession`), for the parts of the page that show it. */
export type HeldSession = ReturnType<typeof useCloudSession>;

/** How the page holds the chat now, as `chatOnRead` reads it. */
function heldOf(access: ChatAccess): ChatHeld | 'refused' {
  return access.kind;
}
