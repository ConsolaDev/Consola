import { lazy, Suspense, useState } from 'react';
import type { ComponentProps, ComponentType } from 'react';
import { isAgentRun, isEnded, requestFramingOf, sessionScreen } from '../domain/cloudSession';
import type { CloudSession } from '../domain/cloudSession';
import {
  CHAT_NOT_LOADED_WORDS,
  CONNECTING_WORDS,
  CONVERSATION_LOADING_WORDS,
} from '../domain/cloudSessionMessages';
import type { ChatFacts } from '../domain/runFacts';
import type { ConversationShowing } from '../domain/sessionChat';
import type { SessionChat as LoadedChat } from './SessionChat';
import { SessionStarting } from './SessionStarting';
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

// The chat (the view and the client) is most of the app's weight, so it loads only for a run's
// page, which asks for it as it opens (`preloadSessionChat`), while the run and its session are
// read. A load that fails is logged before the page says so, so it can be diagnosed.
let chatLoad: Promise<{ default: typeof LoadedChat | typeof ChatNotLoaded }> | null = null;
let loadedChat: typeof LoadedChat | null = null;

function loadChat() {
  chatLoad ??= import('./SessionChat').then(
    (module) => {
      loadedChat = module.SessionChat;
      return { default: module.SessionChat };
    },
    (error: unknown) => {
      console.error("A session's chat could not be loaded.", error);
      return { default: ChatNotLoaded };
    },
  );
  return chatLoad;
}

/** Starts loading the chat's code, once: a run's page asks as it opens. */
export function preloadSessionChat(): void {
  void loadChat();
}

const LazySessionChat = lazy(loadChat);

/**
 * The chat, drawn at once when its code is already here, so nothing suspends and no loading line
 * comes and goes before it (React holds a boundary's content back for a moment once its fallback
 * showed). Which of the two is fixed as it mounts: a component that changed would mount the chat
 * again, and its connection with it.
 */
function SessionChat(props: ComponentProps<typeof LoadedChat>) {
  const [Chat] = useState<ComponentType<ComponentProps<typeof LoadedChat>>>(
    () => loadedChat ?? LazySessionChat,
  );
  return <Chat {...props} />;
}

/**
 * What a session's status shows (`sessionScreen`), below whatever names it, and its conversation.
 * While it runs, the chat, connected to the session's host with the pass `access` holds, under the
 * warning that unpushed changes are lost when it stops (a person's own session: nobody types
 * changes into an agent run, so one has no warning). Once it has ended, its words in a line,
 * and the same chat, which reads the conversation from the session's record: the chat the page
 * held while it ran stays mounted in the same place across the end, so the conversation on screen
 * does not change, and an ended session the page opens is read from its record alone. One that
 * never ran (its start failed: no host ever came up) has no conversation: its words alone. While it
 * starts, its sandbox drawn as it comes up beside its words (`SessionStarting`), and nothing else:
 * nothing has run yet to report. An agent run's chat opens on its request, Consola's prompt to its
 * orchestrator introduced by what started the run and folded (`requestFramingOf`), and stands
 * alone: the run's info panel says the agents it dispatched, and a session that stopped as it
 * should says so only in the chat's own ended line (a failure's words stay).
 *
 * A run's page shows its session this way, in its main pane, from `useCloudSession`.
 */
export function SessionConversation({
  session,
  access,
  connect,
  onRetry,
  onConversation,
  onFacts,
  agentModelFrom,
}: {
  session: CloudSession;
  access: ChatAccess;
  connect: ChatConnect;
  /** Reads the session again, for a pass the API refused. */
  onRetry: () => void;
  /** Told whether the chat has a conversation to show, one on its way or none, as that changes. */
  onConversation?: (showing: ConversationShowing) => void;
  /** Told what the chat knows of how the run ran, as that changes. */
  onFacts?: (facts: ChatFacts) => void;
  /** Where an agent run's first agent's model is set, as the run's agents say; its file if unknown. */
  agentModelFrom?: 'agent' | 'defaults' | null;
}) {
  const screen = sessionScreen(session);
  const run = isAgentRun(session) ? session : null;
  const chat = access.kind === 'live' || access.kind === 'stored' ? access : null;

  if (screen.kind === 'starting') {
    return <SessionStarting words={screen.words} inLine={screen.inLine} />;
  }
  if (screen.kind !== 'running' && chat === null) {
    // Ended with no conversation to read (it never ran): its words alone.
    return (
      <p className="session-words" data-kind={screen.kind} role="status">
        {screen.words}
      </p>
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
                // A wait: said only once it lasts (`data-waiting`, SessionConversation.css).
                <p className="session-words" data-waiting="" role="status">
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
                agentModelFrom={agentModelFrom}
                request={run ? requestFramingOf(run.origin) : null}
                readsLinks={run === null}
                onConversation={onConversation}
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
          <p className="session-words" data-waiting="" role="status">
            {CONNECTING_WORDS}
          </p>
        )}
      </div>
    </>
  );
}
