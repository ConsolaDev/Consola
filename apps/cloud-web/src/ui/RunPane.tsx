import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { isAgentRun, isEnded, requestFramingOf, sessionScreen } from '../domain/cloudSession';
import type { RequestFraming } from '../domain/cloudSession';
import {
  CONNECTING_WORDS,
  messageForSessionAnswer,
  sessionRefreshFailedWords,
} from '../domain/cloudSessionMessages';
import { NO_CONVERSATION_WORDS } from '../domain/runMessages';
import { starterOf } from '../domain/runs';
import type { RunDetail, RunSummary } from '../domain/runs';
import {
  agoInWords,
  fullTime,
  isWebRequest,
  triggerWords,
  WEB_SOURCE_WORDS,
} from '../domain/runWords';
import type { WorkspaceMember } from '../domain/teams';
import { Avatar } from './Avatar';
import { SessionConversation } from './SessionConversation';
import type { HeldSession } from './useCloudSession';

/**
 * A run's main pane: its conversation with the orchestrator. A run whose conversation is held in a
 * cloud session (an agent run, `conversation` set) holds that session here
 * (`SessionConversation`): once its chat has a conversation to show, live or read from the
 * session's record, the pane is that chat alone, filling it, its first message the request
 * (Consola's prompt, introduced by what started the run and folded); the run's facts, where it
 * works and the agents it dispatched are the info panel's. Until then, the request as it was sent
 * stands first, with what the session says and how the run ended.
 *
 * A run of an older shape the API still lists has no conversation (`conversation === null`): the
 * request as the person gave it, when it is one, then a plain line where the conversation would
 * be, and how it ended. Where a run came from (Slack, a pull request) is the info panel's and the
 * header's, never said again here.
 *
 * The request's text is untrusted (it may be a pasted ticket): it is shown as plain text, never as
 * markup.
 */
export function RunPane({
  detail,
  held,
  members,
  now,
}: {
  detail: RunDetail;
  /** The cloud session its conversation is held in, read for the page; none for a run with none. */
  held: HeldSession | null;
  members: WorkspaceMember[] | null;
  now: number;
}) {
  if (detail.conversation && held) {
    return <SessionHeld detail={detail} held={held} members={members} now={now} />;
  }
  return (
    <div className="run-conversation">
      <RequestMessage detail={detail} framing={null} members={members} now={now} />
      <p className="run-no-conversation">{NO_CONVERSATION_WORDS}</p>
      <Outcome run={detail.run} />
    </div>
  );
}

/**
 * A run's conversation held in its cloud session, as the page reads it (`held`). While there is a
 * chat (the session runs, or has ended and is read from its record), it has a frame of its own
 * (`.run-session[data-chat]`), which fills the pane (`.run-conversation[data-chat]`) while the
 * session runs and once the chat shows the conversation; then nothing else is drawn around it,
 * since its first message is the request and its last the orchestrator's answer. Until then, and
 * while the session starts, the request as it was sent comes first, then what the session says,
 * then how the run ended.
 */
function SessionHeld({
  detail,
  held,
  members,
  now,
}: {
  detail: RunDetail;
  held: HeldSession;
  members: WorkspaceMember[] | null;
  now: number;
}) {
  const { view, access, readNow, connect, tellFacts } = held;
  // Whether the chat shows a conversation, which then holds the request as its first message.
  const [showsConversation, setShowsConversation] = useState(false);
  const session = view.kind === 'shown' ? view.session : null;
  const running = session !== null && sessionScreen(session).kind === 'running';
  const withChat =
    running ||
    (session !== null &&
      isEnded(session.status) &&
      (access.kind === 'live' || access.kind === 'stored'));
  const conversationShown = withChat && showsConversation;
  // How the request reads is the session's to say, so it waits for the session: shown before, the
  // whole prompt would fill the page for a moment, then fold.
  const framing = session !== null && isAgentRun(session) ? requestFramingOf(session.origin) : null;
  return (
    // The chat fills the pane while it runs and once it shows the conversation; an ended one whose
    // record is still read, or was never kept, keeps a frame of its own height under the request.
    <div className="run-conversation" data-chat={running || conversationShown ? '' : undefined}>
      {view.kind !== 'loading' && !running && !conversationShown && (
        <RequestMessage detail={detail} framing={framing} members={members} now={now} />
      )}
      {view.kind === 'loading' && (
        <p className="run-session-words" role="status">
          {CONNECTING_WORDS}
        </p>
      )}
      {view.kind === 'refused' && (
        <div className="run-session-words" role="alert">
          <p>{messageForSessionAnswer(view.answer)}</p>
          {view.answer.kind === 'unavailable' && (
            <button type="button" className="button" onClick={readNow}>
              Try again
            </button>
          )}
        </div>
      )}
      {session && (
        <div className="run-session" data-chat={withChat ? '' : undefined}>
          {view.kind === 'shown' && view.failedAt && (
            <p className="run-session-stale" role="status">
              {sessionRefreshFailedWords(view.failedAt)}
            </p>
          )}
          <SessionConversation
            session={session}
            access={access}
            connect={connect}
            onRetry={readNow}
            onShowsConversation={setShowsConversation}
            onFacts={tellFacts}
          />
        </div>
      )}
      {!running && !conversationShown && <Outcome run={detail.run} />}
    </div>
  );
}

/**
 * The request as it was given, from whoever started it: a member, someone who left, or a trigger;
 * nothing for a run that is no request. An agent run's request is Consola's prompt to its
 * orchestrator, so it reads as its chat's first message does (`framing`): what started the run,
 * and the prompt folded under it.
 */
function RequestMessage({
  detail,
  framing,
  members,
  now,
}: {
  detail: RunDetail;
  framing: RequestFraming | null;
  members: WorkspaceMember[] | null;
  now: number;
}) {
  const { run, request } = detail;
  if (!request) return null;
  const starter = starterOf(run, members);
  // A request no person started was handed over by its trigger: an agent run's, by an event. One
  // from the web app always names its person; were it not to, it says where it came from.
  const name =
    starter.kind === 'member'
      ? starter.member.name
      : starter.kind === 'left'
        ? 'Someone who left'
        : starter.kind === 'none' && isWebRequest(run)
          ? WEB_SOURCE_WORDS
          : starter.kind === 'none' && run.trigger !== 'manual'
            ? triggerWords(run.trigger)
            : 'Someone';
  return (
    <ol className="run-messages" aria-label="Conversation">
      <li className="run-message">
        <div className="run-message-head">
          <Avatar
            user={{
              name: starter.kind === 'member' ? name : '',
              image: starter.kind === 'member' ? starter.member.image : null,
            }}
            size={22}
          />
          <span className="run-message-who">{name}</span>
          {framing && <span className="run-message-via">{framing.sender}</span>}
          <time
            className="run-message-when"
            dateTime={run.createdAt}
            title={fullTime(run.createdAt)}
          >
            {agoInWords(run.createdAt, now)}
          </time>
        </div>
        {framing ? (
          <div className="run-message-text">
            {framing.lead && <p className="run-message-lead">{framing.lead}</p>}
            <details className="run-message-fold">
              <summary>
                <ChevronRight className="run-message-chevron" size={14} aria-hidden="true" />
                {framing.fold}
              </summary>
              <p className="run-message-prompt">{request.text}</p>
            </details>
          </div>
        ) : (
          <p className="run-message-text">{request.text}</p>
        )}
      </li>
    </ol>
  );
}

/** How a run ended, in its own sentence, when it says one: its error, else its summary. */
function Outcome({ run }: { run: RunSummary }) {
  if (run.error) {
    return (
      <p className="run-outcome" data-tone="error">
        {run.error}
      </p>
    );
  }
  if (run.summary) return <p className="run-outcome">{run.summary}</p>;
  return null;
}
