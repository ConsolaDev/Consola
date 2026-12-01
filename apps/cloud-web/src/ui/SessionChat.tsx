import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ConversationComposer,
  ConversationDropArea,
  ConversationTimeline,
  ModelLabel,
  ModelPicker,
} from '@consola/conversation-ui';
import type {
  ConversationAppHost,
  HostMessagePresenter,
  ModelPickerProps,
} from '@consola/conversation-ui';
import '@consola/conversation-ui/styles.css';
import type { RequestFraming } from '../domain/cloudSession';
import {
  AGENT_MODEL_WORDS,
  agentModelNote,
  chatRetryingWords,
  THREAD_REFUSED_WORDS,
} from '../domain/cloudSessionMessages';
import {
  CONVERSATION_IMAGE_ORIGINS,
  keptAppDocumentIds,
  keptAppDocumentsOf,
} from '../domain/sessionChat';
import type { ChatConnection, RecordNotice } from '../domain/sessionChat';
import { pageOrigin } from '../services/address';
import { cloudSessionsService } from '../services/cloudSessions';
import { shortcutModifier } from '../services/keyboard';
import { openSessionChat, openStoredSessionChat } from '../services/sessionChat';
import type { SessionChat as Chat, SessionChatView } from '../services/sessionChat';
import { useComposerDraft } from './composerDrafts';
import { useModelFavourites } from './useModelFavourites';
import { useSandboxLinks } from './useSandboxLinks';
import type { ChatAccess, ChatConnect } from './useCloudSession';

/** The ways into a chat this module opens: live with its host, or read from its record alone. */
export type ChatSource = Extract<ChatAccess, { kind: 'live' | 'stored' }>;

/**
 * A session's chat: `@consola/conversation-ui`'s timeline and composer, drawn from the
 * conversation `services/sessionChat.ts` holds, with the session's host while it runs and from
 * the record the API keeps once it has ended. This module opens that chat (live with the pass the
 * page asked for, or from the record alone for a session that had ended), tells a live one when
 * the page read the session ended (`ended`), so the same conversation stays on screen while its
 * record is read and switched to, and closes the chat as it unmounts; it never touches the
 * connection itself. The view is large (and the client with it), so `SessionConversation` loads
 * this module only when there is a chat to show (`lazy`), and the rest of the app never carries
 * it.
 *
 * In the composer's bottom row, a person's session has the model picker (the thread's own
 * provider's models, their thinking levels, and the thread's access mode, said); an agent run
 * (`agent`, the agent that takes its first turn) says the model its agent's file sets, and sends
 * none.
 */
export function SessionChat({
  sessionId,
  source,
  ended,
  connect,
  agent = null,
  request = null,
  readsLinks,
  onShowsConversation,
}: {
  sessionId: string;
  /** How the chat opens: with the pass the page asked for, or from the record alone. */
  source: ChatSource;
  /** Whether the page read the session ended: a live chat is told so, once. */
  ended: boolean;
  connect: ChatConnect;
  /**
   * An agent run's agent (its origin's): its agents run on the models their files set, so the
   * composer says the model and where it is set, and offers no other.
   */
  agent?: string | null;
  /**
   * How an agent run's first message reads (`requestFramingOf`): Consola's prompt to its
   * orchestrator, introduced by what started the run, the prompt folded. None for a person's own.
   */
  request?: RequestFraming | null;
  /**
   * Whether its sandbox links are read for the cards of the agent's link tool (42.49, CON-217): a
   * person's own session. An agent run keeps none.
   */
  readsLinks: boolean;
  /** Told whether the chat has a conversation to show (a projection), as that changes. */
  onShowsConversation?: (shows: boolean) => void;
}) {
  const [chat, setChat] = useState<Chat | null>(null);
  // The page's latest handlers, so a new render opens no new connection.
  const latest = useRef(connect);
  latest.current = connect;
  const workspaceId = connect.workspace.id;

  useEffect(() => {
    const opened =
      source.kind === 'live'
        ? openSessionChat({ id: workspaceId }, sessionId, {
            first: source.pass,
            mayRenew: () => latest.current.mayRenew(),
            onNoPass: () => latest.current.onNoPass(),
          })
        : openStoredSessionChat({ id: workspaceId }, sessionId, { endedAt: source.endedAt });
    setChat(opened);
    return () => {
      opened.close();
      setChat((shown) => (shown === opened ? null : shown));
    };
  }, [workspaceId, sessionId, source]);

  // The session's end, as the page read it: the chat lets its host go and reads the record.
  useEffect(() => {
    if (chat && ended) chat.ended();
  }, [chat, ended]);

  return (
    <div className="session-chat-frame">
      {chat && (
        <ChatView
          key={sessionId}
          chat={chat}
          sessionId={sessionId}
          workspaceId={workspaceId}
          agent={agent}
          request={request}
          ended={ended}
          readsLinks={readsLinks}
          onShowsConversation={onShowsConversation}
        />
      )}
    </div>
  );
}

/**
 * How the host's own messages read in an agent run's chat: the one that opens the thread is its
 * prompt (the host sends it before anything else), introduced by what started the run, the prompt
 * itself folded (`request`); every other one (an agent's report, a follow-up passed on) says
 * Consola sent it, the timeline's own way. Made anew only when the words change, so the timeline's
 * rows are not drawn again on every read of the session.
 */
function useRequestPresenter(request: RequestFraming | null): HostMessagePresenter | undefined {
  const sender = request?.sender;
  const lead = request?.lead ?? undefined;
  const fold = request?.fold;
  return useMemo(
    () =>
      sender === undefined
        ? undefined
        : (message) => (message.first ? { sender, lead, fold } : undefined),
    [sender, lead, fold],
  );
}

/**
 * Where the conversation's MCP apps are drawn from (42.45, CON-213): a document the session's
 * sealed record keeps (`kept`, its entries' attachment ids), at the address the API gives for it
 * (the session gateway's app origin for the session, with a grant of a minute), asked anew each
 * time a frame opens, and the app's commands run through the chat's conversation, so an ended one
 * runs none. Before the record is sealed (a running session, whose documents are in its sandbox
 * alone, or one whose record is still being read) no document is asked for, and its apps are
 * plain rows; the host made once it is sealed is a new one, so those rows ask again.
 */
function appHostOf(
  chat: Chat,
  workspaceId: string,
  sessionId: string,
  kept: ReadonlySet<string>,
): ConversationAppHost {
  return {
    documentUrl: (app) =>
      kept.has(app.attachmentId)
        ? cloudSessionsService.appDocumentAddress({ id: workspaceId }, sessionId, app.attachmentId)
        : undefined,
    run: chat.runAppCommand,
    pageOrigin: pageOrigin(),
  };
}

function ChatView({
  chat,
  sessionId,
  workspaceId,
  agent,
  request,
  ended,
  readsLinks,
  onShowsConversation,
}: {
  chat: Chat;
  sessionId: string;
  workspaceId: string;
  agent: string | null;
  request: RequestFraming | null;
  ended: boolean;
  readsLinks: boolean;
  onShowsConversation: ((shows: boolean) => void) | undefined;
}) {
  const view = useSyncExternalStore(chat.subscribe, chat.view);
  // A new host only when the documents the record keeps change: once, as it is sealed.
  const kept = keptAppDocumentsOf(view.conversation?.record);
  const appHost = useMemo(
    () => appHostOf(chat, workspaceId, sessionId, keptAppDocumentIds(kept)),
    [chat, workspaceId, sessionId, kept],
  );
  const sandboxLinks = useSandboxLinks(workspaceId, sessionId, ended, readsLinks);
  const hostMessages = useRequestPresenter(request);
  const [draft, changeDraft] = useComposerDraft(sessionId);
  const [picked, setPicked] = useState<ModelPickerProps['selection'] | null>(null);
  const [favourites, changeFavourites] = useModelFavourites();
  const { conversation } = view;
  const projection = conversation?.stream.projection ?? null;
  const live = conversation?.phase === 'live';
  // The person's pick goes with the next message while the thread's provider still offers it; with
  // none, the thread's model stays. An agent run's model is its file's: it sends none.
  const modelSelection =
    agent === null && picked !== null ? chat.modelSelection(picked) : undefined;
  const controls = live ? (
    <ModelControls
      view={view}
      agent={agent}
      selection={modelSelection ?? view.threadModel}
      onPick={setPicked}
      favourites={favourites}
      onFavouritesChange={changeFavourites}
    />
  ) : undefined;

  // The page around the chat is told whether there is a conversation to show (a state setter).
  const shows = projection !== null;
  useEffect(() => onShowsConversation?.(shows), [onShowsConversation, shows]);

  // Files dropped anywhere on the chat join the composer's draft; none is left for the page to open.
  return (
    <ConversationDropArea className="session-conversation">
      <ConnectionLine connection={view.connection} onRetry={chat.retry} />
      {live && conversation.thread === 'failed' && <ThreadRefusedLine onRetry={chat.followAgain} />}
      <RecordLine notice={view.record} onRetry={chat.readRecordNow} />
      <div className="session-timeline">
        <ConversationTimeline
          projection={projection}
          // Once ended, where the record stands is the line above, not a thread's status.
          status={conversation === null ? 'loading' : (conversation.thread ?? undefined)}
          error={conversation?.error ?? null}
          imageOrigins={CONVERSATION_IMAGE_ORIGINS}
          appHost={appHost}
          sandboxLinks={sandboxLinks}
          hostMessages={hostMessages}
        />
      </div>
      {conversation && (
        <div className="session-composer">
          <ConversationComposer
            threadId={conversation.threadId}
            projection={projection}
            phase={conversation.phase}
            status={conversation.thread}
            runCommand={chat.runCommand}
            modelSelection={modelSelection}
            draft={draft}
            onDraftChange={changeDraft}
            allowAttachments
            controls={controls}
          />
        </div>
      )}
    </ConversationDropArea>
  );
}

/** The host refused the session's thread: its words are the timeline's, and Try again is here. */
function ThreadRefusedLine({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="session-connection" role="alert">
      <span>{THREAD_REFUSED_WORDS}</span>
      <button type="button" className="button" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

/**
 * Where an ended session's record stands, above its conversation: while it is read, a record not
 * kept or not readable (with Try again when reading again could change that), or a note that what
 * shows ends early. Nothing while the session runs, or once its whole record shows.
 */
function RecordLine({ notice, onRetry }: { notice: RecordNotice | null; onRetry: () => void }) {
  if (notice === null) return null;
  return (
    <div
      className="session-connection session-record"
      data-tone={notice.tone}
      role={notice.tone === 'problem' ? 'alert' : 'status'}
    >
      <span>
        {notice.words}
        {notice.detail !== null && (
          <span className="session-record-detail"> ({notice.detail})</span>
        )}
      </span>
      {notice.retry && (
        <button type="button" className="button" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

/** What stops the chat from connecting, above its conversation: nothing while it connects or is up. */
function ConnectionLine({
  connection,
  onRetry,
}: {
  connection: ChatConnection;
  onRetry: () => void;
}) {
  if (connection.kind === 'retrying') {
    return (
      <p className="session-connection" role="status">
        {chatRetryingWords(connection.words)}
      </p>
    );
  }
  if (connection.kind === 'blocked') {
    return (
      <div className="session-connection" role="alert">
        <span>{connection.words}</span>
        <button type="button" className="button" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  return null;
}

/**
 * What the composer's bottom row says of the model: an agent run's, said with the file that sets
 * it; for a person's session, the picker of the thread's own provider's models (a session keeps
 * its harness), with the thread's access mode said in its foot. Nothing until the thread and its
 * provider are known.
 */
function ModelControls({
  view,
  agent,
  selection,
  onPick,
  favourites,
  onFavouritesChange,
}: {
  view: SessionChatView;
  agent: string | null;
  selection: ModelPickerProps['selection'] | null;
  onPick: (picked: ModelPickerProps['selection']) => void;
  favourites: NonNullable<ModelPickerProps['favourites']>;
  onFavouritesChange: (favourites: NonNullable<ModelPickerProps['favourites']>) => void;
}) {
  const { provider, threadModel, runtimeMode } = view;
  if (threadModel === null) return null;
  if (agent !== null) {
    return (
      <ModelLabel
        providers={provider === null ? [] : [provider]}
        selection={threadModel}
        note={agentModelNote(agent)}
        description={AGENT_MODEL_WORDS}
      />
    );
  }
  if (provider === null || selection === null) return null;
  return (
    <ModelPicker
      providers={[provider]}
      selection={selection}
      onSelectionChange={onPick}
      favourites={favourites}
      onFavouritesChange={onFavouritesChange}
      runtimeMode={runtimeMode ?? undefined}
      shortcutModifier={shortcutModifier()}
    />
  );
}
