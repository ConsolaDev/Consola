import { lazy, Suspense } from 'react';
import { isAgentRun, isEnded, requestFramingOf, sessionScreen } from '../domain/cloudSession';
import type { CloudSession } from '../domain/cloudSession';
import {
  CHAT_NOT_LOADED_WORDS,
  CONNECTING_WORDS,
  CONVERSATION_LOADING_WORDS,
} from '../domain/cloudSessionMessages';
import type { ChatFacts } from '../domain/runFacts';
import { AgentRunReport } from './AgentRunReport';
import type { ChatAccess, ChatConnect } from './useCloudSession';
import './SessionConversation.css';

/** What stands in the chat's place when its code could not be loaded. */
function ChatNotLoaded() {
  return (
    <p className="session-words" role="alert">
      {CHAT_NOT_LOADED_WORDS}
    </p>
  );
}

// The chat (the view and the client) is most of the app's weight, so it loads only when there is
// a conversation to show. A load that fails is logged before the page says so, so it can be
// diagnosed.
const SessionChat = lazy(() =>
  import('./SessionChat').then(
    (module) => ({ default: module.SessionChat }),
    (error: unknown) => {
      console.error("A session's chat could not be loaded.", error);
      return { default: ChatNotLoaded };
    },
  ),
);

/**
 * What a session's status shows (`sessionScreen`), below whatever names it, and its conversation.
 * While it runs, the chat, connected to the session's host with the pass `access` holds, under the
 * warning that unpushed changes are lost when it stops (a person's own session: nobody types
 * changes into an agent run, so one has no warning). Once it has ended, its words in a line,
 * and the same chat, which reads the conversation from the session's record: the chat the page
 * held while it ran stays mounted in the same place across the end, so the conversation on screen
 * does not change, and an ended session the page opens is read from its record alone. One that
 * never ran (its start failed: no host ever came up) has no conversation: its words alone. While it
 * starts, its words alone. An agent run's chat opens on its request, Consola's prompt to its
 * orchestrator introduced by what started the run and folded (`requestFramingOf`), and stands
 * alone: the run's info panel says the agents it dispatched, and a session that stopped as it
 * should says so only in the chat's own ended line (a failure's words stay). Until there is a
 * chat, the runner's last report of it stands under its words (`AgentRunReport`: the foreman's
 * result and the agents it dispatched).
 *
 * A run's page shows its session this way, in its main pane, from `useCloudSession`.
 */
export function SessionConversation({
  session,
  access,
  connect,
  onRetry,
  onShowsConversation,
  onFacts,
}: {
  session: CloudSession;
  access: ChatAccess;
  connect: ChatConnect;
  /** Reads the session again, for a pass the API refused. */
  onRetry: () => void;
  /** Told whether the chat has a conversation to show, as that changes. */
  onShowsConversation?: (shows: boolean) => void;
  /** Told what the chat knows of how the run ran, as that changes. */
  onFacts?: (facts: ChatFacts) => void;
}) {
  const screen = sessionScreen(session);
  const run = isAgentRun(session) ? session : null;
  const chat = access.kind === 'live' || access.kind === 'stored' ? access : null;

  if (screen.kind === 'starting' || (screen.kind !== 'running' && chat === null)) {
    // Starting, or ended with no conversation to read (it never ran, or its pass was refused): the words,
    // then what the run reported, which stays.
    const words = (
      <p className="session-words" data-kind={screen.kind} role="status">
        {screen.words}
      </p>
    );
    if (!run) return words;
    return (
      <div className="agent-run-pane">
        {words}
        <AgentRunReport run={run} />
      </div>
    );
  }

  // Running, or ended with a conversation to read: the chat keeps its place in the tree across
  // the end, so it is never mounted again.
  return (
    <>
      {screen.kind === 'running' ? (
        run === null && <p className="session-warning">{screen.warning}</p>
      ) : screen.kind === 'stopped' ? null : (
        <p className="session-ended" data-kind={screen.kind} role="status">
          {screen.words}
        </p>
      )}
      <div className="session-body">
        {chat ? (
          <div className="session-chat">
            <Suspense
              fallback={
                <p className="session-words" role="status">
                  {chat.kind === 'live' ? CONNECTING_WORDS : CONVERSATION_LOADING_WORDS}
                </p>
              }
            >
              <SessionChat
                sessionId={session.id}
                source={chat}
                ended={isEnded(session.status)}
                connect={connect}
                agent={run ? run.origin.agent : null}
                request={run ? requestFramingOf(run.origin) : null}
                readsLinks={run === null}
                onShowsConversation={onShowsConversation}
                onFacts={onFacts}
              />
            </Suspense>
          </div>
        ) : access.kind === 'refused' ? (
          <div className="session-words" role="alert">
            <p>{access.message}</p>
            <button type="button" className="button" onClick={onRetry}>
              Try again
            </button>
          </div>
        ) : (
          <p className="session-words" role="status">
            {CONNECTING_WORDS}
          </p>
        )}
      </div>
    </>
  );
}
