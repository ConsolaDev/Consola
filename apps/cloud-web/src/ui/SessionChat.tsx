import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ConversationComposer, ConversationTimeline } from '@consola/conversation-ui';
import type { ConversationAppHost, ConversationComposerProps } from '@consola/conversation-ui';
import '@consola/conversation-ui/styles.css';
import type { CloudSessionPass } from '../domain/cloudSession';
import { chatRetryingWords, MODEL_PICKER_LABEL } from '../domain/cloudSessionMessages';
import { CONVERSATION_IMAGE_ORIGINS, shownModel } from '../domain/sessionChat';
import type { ChatConnection, ModelChoice } from '../domain/sessionChat';
import { pageOrigin } from '../services/address';
import { cloudSessionsService } from '../services/cloudSessions';
import { openSessionChat } from '../services/sessionChat';
import type { SessionChat as Chat } from '../services/sessionChat';
import { useComposerDraft } from './composerDrafts';
import type { ChatConnect } from './useCloudSession';

/**
 * A running session's chat: `@consola/conversation-ui`'s timeline and composer, drawn from the
 * conversation `services/sessionChat.ts` holds with the session's host. This module opens that
 * chat with the pass the page asked for and closes it as it unmounts; it never touches the
 * connection itself. The view is large (and the client with it), so `SessionConversation` loads
 * this module only when a session runs (`lazy`), and the rest of the app never carries it.
 */
export function SessionChat({
  sessionId,
  pass,
  connect,
}: {
  sessionId: string;
  /** The pass the page asked for as it read the session running: where its host is. */
  pass: CloudSessionPass;
  connect: ChatConnect;
}) {
  const [chat, setChat] = useState<Chat | null>(null);
  // The page's latest handlers, so a new render opens no new connection.
  const latest = useRef(connect);
  latest.current = connect;
  const workspaceId = connect.workspace.id;

  useEffect(() => {
    const opened = openSessionChat({ id: workspaceId }, sessionId, {
      first: pass,
      mayRenew: () => latest.current.mayRenew(),
      onNoPass: () => latest.current.onNoPass(),
    });
    setChat(opened);
    return () => {
      opened.close();
      setChat((shown) => (shown === opened ? null : shown));
    };
  }, [workspaceId, sessionId, pass]);

  return (
    <div className="session-chat-frame">
      {chat && (
        <ChatView key={sessionId} chat={chat} sessionId={sessionId} workspace={connect.workspace} />
      )}
    </div>
  );
}

/**
 * Where the conversation's MCP apps are drawn from (42.45, CON-213): a document an ended
 * session's record keeps, at the address the API gives for it (the session gateway's app origin
 * for the session, with a grant of a minute), asked anew each time a frame opens, and the app's
 * commands run through the chat's conversation, so an ended one runs none. A live session's
 * documents are in its sandbox alone until its record is sealed, so its apps are plain rows.
 */
function appHostOf(
  chat: Chat,
  workspace: ChatConnect['workspace'],
  sessionId: string,
): ConversationAppHost {
  return {
    documentUrl: (app) =>
      cloudSessionsService.appDocumentAddress(workspace, sessionId, app.attachmentId),
    run: chat.runAppCommand,
    pageOrigin: pageOrigin(),
  };
}

function ChatView({
  chat,
  sessionId,
  workspace,
}: {
  chat: Chat;
  sessionId: string;
  workspace: ChatConnect['workspace'];
}) {
  const view = useSyncExternalStore(chat.subscribe, chat.view);
  const appHost = useMemo(
    () => appHostOf(chat, workspace, sessionId),
    [chat, workspace, sessionId],
  );
  const [draft, changeDraft] = useComposerDraft(sessionId);
  const [picked, setPicked] = useState<string | null>(null);
  const { conversation, models } = view;
  const projection = conversation?.stream.projection ?? null;
  const model = shownModel(models, picked, view.threadModel);
  // The person's pick goes with the next message; with none, the thread's model stays.
  const modelSelection: ConversationComposerProps['modelSelection'] =
    picked !== null && model === picked ? chat.modelSelection(picked) : undefined;

  return (
    <div className="session-conversation">
      <ConnectionLine connection={view.connection} onRetry={chat.retry} />
      <div className="session-timeline">
        <ConversationTimeline
          projection={projection}
          status={conversation?.thread ?? 'loading'}
          error={null}
          imageOrigins={CONVERSATION_IMAGE_ORIGINS}
          appHost={appHost}
        />
      </div>
      {conversation && (
        <div className="session-composer">
          {models.length > 0 && model !== null && (
            <ModelPicker models={models} model={model} onPick={setPicked} />
          )}
          <ConversationComposer
            threadId={conversation.threadId}
            projection={projection}
            phase={conversation.phase}
            status={conversation.thread}
            runCommand={chat.runCommand}
            modelSelection={modelSelection}
            draft={draft}
            onDraftChange={changeDraft}
          />
        </div>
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

/** The model the next message runs on, from those the session's harness offers. */
function ModelPicker({
  models,
  model,
  onPick,
}: {
  models: readonly ModelChoice[];
  model: string;
  onPick: (slug: string) => void;
}) {
  const id = useId();
  return (
    <div className="session-model">
      <label className="label" htmlFor={id}>
        {MODEL_PICKER_LABEL}
      </label>
      <select
        id={id}
        className="input select"
        value={model}
        onChange={(event) => onPick(event.target.value)}
      >
        {models.map((choice) => (
          <option key={choice.slug} value={choice.slug}>
            {choice.name}
          </option>
        ))}
      </select>
    </div>
  );
}
