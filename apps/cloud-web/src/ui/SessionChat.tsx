import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ConversationComposer,
  ConversationDropArea,
  ConversationTimeline,
  ModelLabel,
  ModelPicker,
  SideChatView,
} from '@consola/conversation-ui';
import type {
  ComposerMenusSource,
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
  conversationShowingOf,
  keptAppDocumentIds,
  keptAppDocumentsOf,
} from '../domain/sessionChat';
import type { ChatConnection, ConversationShowing, RecordNotice } from '../domain/sessionChat';
import type { ChatFacts } from '../domain/runFacts';
import { pageOrigin } from '../services/address';
import { cloudSessionsService } from '../services/cloudSessions';
import { shortcutModifier } from '../services/keyboard';
import { NO_SIDE_CHAT, openSessionChat, openStoredSessionChat } from '../services/sessionChat';
import type { SessionChat as Chat, SessionChatView } from '../services/sessionChat';
import { chatFactsOf } from './chatFacts';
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
 *
 * `/side` and `/btw` (CON-262) start a side chat of the session's thread through the chat (in the
 * thread's access mode, on the next message's model) and open the side chats' panel beside the
 * chat on it: `@consola/conversation-ui`'s `SideChatView`, a tab per side chat and the chosen
 * one's timeline and composer, followed over the chat's own connection. The panel can be hidden,
 * and shown again while the session has side chats. An agent run's host offers none, and an ended
 * session's record keeps none.
 *
 * An opened row is read over the chat's connection while the session runs (`view.itemSource`, its
 * side chats' rows too), and paths are shortened against the sandbox's folder
 * (`view.workspaceRoot`). An ended session has no source, so its opened rows say the output was
 * not kept. Every step is drawn: the app keeps no display settings of a person's.
 */
export function SessionChat({
  sessionId,
  source,
  ended,
  connect,
  agent = null,
  agentModelFrom = 'agent',
  request = null,
  readsLinks,
  onConversation,
  onFacts,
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
   * Where that agent's model is set, as the run's reading of its agents says (`RunAgent`): its
   * file, `factory.yml`'s defaults, or neither. Its file until the run is read.
   */
  agentModelFrom?: 'agent' | 'defaults' | null;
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
  /**
   * Told whether the chat has a conversation to show, one on its way or none for now
   * (`conversationShowingOf`), as that changes.
   */
  onConversation?: (showing: ConversationShowing) => void;
  /** Told what the chat knows of how the run ran, as that changes. */
  onFacts?: (facts: ChatFacts) => void;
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
          agentModelFrom={agentModelFrom}
          request={request}
          ended={ended}
          readsLinks={readsLinks}
          onConversation={onConversation}
          onFacts={onFacts}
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
  agentModelFrom,
  request,
  ended,
  readsLinks,
  onConversation,
  onFacts,
}: {
  chat: Chat;
  sessionId: string;
  workspaceId: string;
  agent: string | null;
  agentModelFrom: 'agent' | 'defaults' | null;
  request: RequestFraming | null;
  ended: boolean;
  readsLinks: boolean;
  onConversation: ((showing: ConversationShowing) => void) | undefined;
  onFacts: ((facts: ChatFacts) => void) | undefined;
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
  // The composer's `/`, `$` and `@` menus, over the session's host (CON-262).
  const providerDriver = view.provider?.driver;
  const menus = useMemo<ComposerMenusSource | undefined>(
    () =>
      providerDriver === undefined
        ? undefined
        : {
            provider: providerDriver,
            catalog: view.composerCatalog,
            checkCatalog: chat.checkComposerCatalog,
            reloadCatalog: chat.reloadComposerCatalog,
            searchPaths: chat.searchComposerPaths,
            freshContext: view.freshContext,
          },
    [chat, providerDriver, view.composerCatalog, view.freshContext],
  );
  // The person's pick goes with the next message while the thread's provider still offers it; with
  // none, the thread's model stays. An agent run's model is its file's: it sends none.
  const modelSelection =
    agent === null && picked !== null ? chat.modelSelection(picked) : undefined;
  const controls = live ? (
    <ModelControls
      view={view}
      agent={agent}
      agentModelFrom={agentModelFrom}
      selection={modelSelection ?? view.threadModel}
      onPick={setPicked}
      favourites={favourites}
      onFavouritesChange={changeFavourites}
    />
  ) : undefined;

  // `/side` and `/btw`: a side chat, shown in the panel beside the chat once started.
  const [sideChatsShown, setSideChatsShown] = useState(false);
  const sideChatsOffered = view.sideChatsOffered;
  const threadMode = view.runtimeMode;
  const composerMenus = useMemo<ComposerMenusSource | undefined>(
    () =>
      menus === undefined
        ? undefined
        : {
            ...menus,
            sideChat: {
              disabledReason:
                sideChatsOffered === null
                  ? SIDE_CHATS_NOT_READY
                  : sideChatsOffered
                    ? null
                    : NO_SIDE_CHATS_ON_HOST,
              start: async (message) => {
                const started = await chat.startSideChat({
                  message,
                  runtimeMode: threadMode ?? 'approval-required',
                  modelSelection,
                });
                if (started.started) setSideChatsShown(true);
                return started.started ? { started: true } : started;
              },
            },
          },
    [chat, menus, sideChatsOffered, threadMode, modelSelection],
  );
  const hasSideChats = view.sideChats.length > 0;

  // The page around the chat is told whether there is a conversation to show, or one on its way
  // (a state setter).
  const showing = conversationShowingOf(projection !== null, conversation?.record);
  useEffect(() => onConversation?.(showing), [onConversation, showing]);
  // While an ended session's record is first read, the timeline stands its shape of messages in
  // the conversation's place, as it does while a live one loads, and says it loads; the line that
  // says the record is read would only flash before the conversation came.
  const firstRead = showing === 'coming' && conversation !== null && !live;

  // And how the run ran, for its info panel: again only when one of these moved, never as a reply
  // streams.
  const { facts, provider, threadModel, runtimeMode, record } = view;
  const chatFacts = useMemo(
    () => chatFactsOf({ facts, provider, threadModel, runtimeMode, record }),
    [facts, provider, threadModel, runtimeMode, record],
  );
  useEffect(() => onFacts?.(chatFacts), [onFacts, chatFacts]);

  // Files dropped anywhere on the chat join the composer's draft; none is left for the page to open.
  return (
    <div className="session-chat-split" data-side-chats={sideChatsShown ? '' : undefined}>
      <ConversationDropArea className="session-conversation">
        {hasSideChats && !sideChatsShown && (
          <button
            type="button"
            className="button session-side-chats-show"
            onClick={() => setSideChatsShown(true)}
          >
            {SHOW_SIDE_CHATS_WORDS} ({view.sideChats.length})
          </button>
        )}
        <ConnectionLine connection={view.connection} onRetry={chat.retry} />
        {live && conversation.thread === 'failed' && (
          <ThreadRefusedLine onRetry={chat.followAgain} />
        )}
        {!firstRead && <RecordLine notice={view.record} onRetry={chat.readRecordNow} />}
        <div className="session-timeline">
          <ConversationTimeline
            projection={projection}
            // Once ended, where the record stands is the line above, not a thread's status; but
            // while its first read is under way, the conversation loads.
            status={
              conversation === null || firstRead ? 'loading' : (conversation.thread ?? undefined)
            }
            error={conversation?.error ?? null}
            imageOrigins={CONVERSATION_IMAGE_ORIGINS}
            appHost={appHost}
            sandboxLinks={sandboxLinks}
            skills={view.composerCatalog.skills}
            hostMessages={hostMessages}
            itemSource={view.itemSource ?? undefined}
            workspaceRoot={view.workspaceRoot ?? undefined}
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
              menus={live ? composerMenus : undefined}
            />
          </div>
        )}
      </ConversationDropArea>
      {sideChatsShown && (
        <SideChatsPanel
          chat={chat}
          view={view}
          menus={menus}
          onHide={() => setSideChatsShown(false)}
        />
      )}
    </div>
  );
}

/** What the composer says of `/side` before the host's config has come. */
const SIDE_CHATS_NOT_READY = 'Side chats are not ready yet. Try again in a moment.';
/** What it says where the host offers none (an agent run's). */
const NO_SIDE_CHATS_ON_HOST = 'This session’s host does not offer side chats.';
/** What a side chat's own composer says of `/side`: side chats do not nest (t3's words). */
const SIDE_CHATS_DO_NOT_NEST = 'Side chats cannot start side chats.';
/** The buttons that show and hide the side chats' panel. */
export const SHOW_SIDE_CHATS_WORDS = 'Side chats';
export const HIDE_SIDE_CHATS_WORDS = 'Hide side chats';

/**
 * The session's side chats, beside its chat: a tab per side chat, the newest shown until the
 * person chooses one (`/side` chooses the one it started), and its timeline and composer, whose
 * commands run through the chat as the chat's own do. Nothing here takes the keyboard but Hide.
 * An MCP app in a side chat draws as its tool's row: the session gateway serves the documents of
 * an ended session's own thread alone.
 */
function SideChatsPanel({
  chat,
  view,
  menus,
  onHide,
}: {
  chat: Chat;
  view: SessionChatView;
  menus: ComposerMenusSource | undefined;
  onHide: () => void;
}) {
  const selected = view.selectedSideChat ?? view.sideChats.at(-1)?.threadId ?? null;
  const follow = selected === null ? NO_SIDE_CHAT : chat.sideChat(selected);
  const thread = useSyncExternalStore(follow.subscribe, follow.view);
  const live = view.conversation?.phase === 'live';
  const sideChatMenus = useMemo<ComposerMenusSource | undefined>(
    () =>
      menus === undefined
        ? undefined
        : {
            ...menus,
            sideChat: {
              disabledReason: SIDE_CHATS_DO_NOT_NEST,
              start: async () => ({ started: false, reason: SIDE_CHATS_DO_NOT_NEST }),
            },
          },
    [menus],
  );
  const projection = thread?.stream.projection ?? null;
  return (
    <aside className="session-side-chats" aria-label="Side chats">
      <div className="session-side-chats-head">
        <span className="session-side-chats-title">Side chats</span>
        <button type="button" className="button" onClick={onHide}>
          {HIDE_SIDE_CHATS_WORDS}
        </button>
      </div>
      <div className="session-side-chats-body">
        <SideChatView
          sideChats={view.sideChats}
          selected={selected}
          onSelect={chat.selectSideChat}
          timeline={
            selected === null
              ? null
              : {
                  projection,
                  status: thread?.status ?? 'loading',
                  error: thread?.error ?? null,
                  imageOrigins: CONVERSATION_IMAGE_ORIGINS,
                  skills: view.composerCatalog.skills,
                  itemSource: view.itemSource ?? undefined,
                  workspaceRoot: view.workspaceRoot ?? undefined,
                  'aria-label': 'Side chat',
                }
          }
          composer={
            selected === null
              ? null
              : {
                  threadId: selected,
                  projection,
                  phase: live ? 'live' : 'ended',
                  status: thread?.status ?? null,
                  runCommand: chat.runCommand,
                  allowAttachments: true,
                  menus: live ? sideChatMenus : undefined,
                  'aria-label': 'Message to the side chat',
                }
          }
        />
      </div>
    </aside>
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
 * What the composer's bottom row says of the model: an agent run's, said with where it is set
 * (its file, or `factory.yml`'s defaults); for a person's session, the picker of the thread's own provider's models (a session keeps
 * its harness), with the thread's access mode said beside it. Nothing until the thread and its
 * provider are known.
 */
function ModelControls({
  view,
  agent,
  agentModelFrom,
  selection,
  onPick,
  favourites,
  onFavouritesChange,
}: {
  view: SessionChatView;
  agent: string | null;
  agentModelFrom: 'agent' | 'defaults' | null;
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
        note={agentModelNote(agent, agentModelFrom)}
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
