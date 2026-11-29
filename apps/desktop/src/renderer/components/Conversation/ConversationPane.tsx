import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { ConversationComposer, ConversationTimeline } from '@consola/conversation-ui';
import type { ConversationAppHost } from '@consola/conversation-ui';
import '@consola/conversation-ui/styles.css';
import { CONVERSATION_IMAGE_ORIGINS } from '../../../shared/machineConversation';
import type { Session } from '../../../shared/workspace';
import { showConversation } from '../../services/conversationRegistry';
import { conversationKey, sessionConversationFor } from '../../services/sessionConversation';
import type { ConversationAccess, SessionConversation } from '../../services/sessionConversation';
import { useComposerDraft } from './composerDrafts';
import { FolderQuestion } from './FolderQuestion';

/** What the pane says above the conversation when the host refused its thread. */
export const THREAD_REFUSED_WORDS = 'The conversation could not be followed.';

/**
 * A session's conversation on the machine host (42.39, CON-207): `@consola/conversation-ui`'s
 * timeline and composer, drawn from the conversation the window holds for the session
 * (`services/sessionConversation.ts`), which outlives this view. Mounting it takes the keyboard
 * into the composer, as a session's terminal takes it on mount; nothing else here does.
 * Before the conversation opens, the host may ask about the session's folder: the question takes
 * the pane until the person answers it. A session main will not open here says why, with Try
 * again: a refusal may not last (a worktree that could not be rebuilt, a folder not there yet),
 * so the pane shown again asks again too, as a terminal's pane launches again.
 *
 * An MCP app is drawn in its tool's place (42.43, CON-211) from the document main serves on its
 * own scheme, to an address main makes for this window and session (`appHostOf`); the frame is
 * `@consola/conversation-ui`'s, sandboxed, at an opaque origin, with messages taken only from its
 * own window. Nothing here listens to the page's messages: a frame can post to the window.
 */
export default function ConversationPane({
  session,
}: {
  session: Pick<Session, 'id' | 'claudeSessionId'>;
}) {
  const { id, claudeSessionId } = session;
  const key = conversationKey({ id, claudeSessionId });
  const conversation = useMemo(
    () => sessionConversationFor({ id, claudeSessionId }),
    [id, claudeSessionId],
  );
  useEffect(() => {
    if (conversation.view().access.kind === 'refused') conversation.retry();
    return showConversation(key);
  }, [key, conversation]);
  return <ConversationView key={key} sessionId={id} conversation={conversation} />;
}

function ConversationView({
  sessionId,
  conversation,
}: {
  sessionId: string;
  conversation: SessionConversation;
}) {
  const view = useSyncExternalStore(conversation.subscribe, conversation.view);
  const [draft, changeDraft] = useComposerDraft(sessionId);
  const appHost = useMemo(() => appHostOf(conversation), [conversation]);
  const { access } = view;
  const state = view.conversation;

  if (access.kind === 'question') {
    return (
      <div className="conversation-pane" data-conversation-pane>
        <FolderQuestion
          key={`${access.question.harnessId}:${access.question.cwd}`}
          question={access.question}
          answering={access.answering}
          words={access.words}
          onAnswer={(answer) => void conversation.answerFolder(answer)}
        />
      </div>
    );
  }
  if (access.kind === 'refused') {
    return (
      <div className="conversation-pane" data-conversation-pane>
        <div className="conversation-notice" role="alert">
          <span>{access.words}</span>
          <button type="button" className="conversation-button" onClick={conversation.retry}>
            Try again
          </button>
        </div>
      </div>
    );
  }

  const projection = state?.stream.projection ?? null;
  return (
    <div className="conversation-pane" data-conversation-pane>
      <AccessLine access={access} onRetry={conversation.retry} />
      {state?.phase === 'live' && state.thread === 'failed' && (
        <div className="conversation-notice" role="alert">
          <span>{THREAD_REFUSED_WORDS}</span>
          <button type="button" className="conversation-button" onClick={conversation.followAgain}>
            Try again
          </button>
        </div>
      )}
      <div className="conversation-pane-timeline">
        <ConversationTimeline
          projection={projection}
          status={state === null ? 'loading' : (state.thread ?? undefined)}
          error={state?.error ?? null}
          imageOrigins={CONVERSATION_IMAGE_ORIGINS}
          appHost={appHost}
        />
      </div>
      {state && (
        <div className="conversation-pane-composer">
          <ConversationComposer
            threadId={state.threadId}
            projection={projection}
            phase={state.phase}
            status={state.thread}
            runCommand={conversation.runCommand}
            draft={draft}
            onDraftChange={changeDraft}
            allowAttachments
            autoFocus
          />
        </div>
      )}
    </div>
  );
}

/**
 * What the timeline draws MCP apps with: each app's document from main's address for this window
 * and session, asked anew each time its frame opens, its commands run through the conversation,
 * and the page's own origin (the app reads it as its host's), which no document is served on.
 * No link is opened for an app (`openLink` is left out): the person's browser is a later choice.
 */
function appHostOf(conversation: SessionConversation): ConversationAppHost {
  return {
    documentUrl: (app) => conversation.appDocumentUrl(app),
    run: conversation.runAppCommand,
    pageOrigin: window.location.origin,
    platform: 'desktop',
  };
}

/** What stops the conversation from connecting: nothing while it connects or is up. */
function AccessLine({ access, onRetry }: { access: ConversationAccess; onRetry: () => void }) {
  if (access.kind === 'retrying') {
    return (
      <p className="conversation-notice" role="status">
        {access.words} Trying again&hellip;
      </p>
    );
  }
  if (access.kind === 'blocked') {
    return (
      <div className="conversation-notice" role="alert">
        <span>{access.words}</span>
        <button type="button" className="conversation-button" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  return null;
}
