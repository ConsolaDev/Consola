import { ChevronRight, MessageCircleQuestion, MessagesSquare, Workflow } from 'lucide-react';
import { useId, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import {
  CONVERSATION_LATER_TITLE,
  CONVERSATION_LATER_WORDS,
  questionOpenWords,
} from '../domain/runMessages';
import { isAgentRun, isEnded, requestFramingOf, sessionScreen } from '../domain/cloudSession';
import type { RequestFraming } from '../domain/cloudSession';
import {
  CONNECTING_WORDS,
  messageForSessionAnswer,
  sessionRefreshFailedWords,
} from '../domain/cloudSessionMessages';
import { starterOf } from '../domain/runs';
import type { RunDetail, RunSummary } from '../domain/runs';
import { placeOfTrace, traceOfPlace } from '../domain/runsRoute';
import type { RunPlace } from '../domain/runsRoute';
import {
  agoInWords,
  fullTime,
  isWebRequest,
  triggerWords,
  WEB_SOURCE_WORDS,
} from '../domain/runWords';
import type { WorkspaceMember } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { Avatar } from './Avatar';
import { RequestAutomations } from './RequestAutomations';
import { SessionConversation } from './SessionConversation';
import { StepTrace } from './StepTrace';
import type { HeldSession } from './useCloudSession';

type RequestView = 'conversation' | 'automations';

/**
 * A request's main pane: two tabs under the approval card (`lead`), its conversation with the
 * orchestrator first, then the automations the orchestrator started (`RequestAutomations`). The
 * address keeps which shows (`view=automations`) and the automation opened (`run=<id>`), each
 * choice in place of the entry it had (`onPlace`).
 */
export function RequestPane({
  detail,
  held,
  workspace,
  members,
  now,
  place,
  onPlace,
  reveal,
  lead,
}: {
  detail: RunDetail;
  /** The cloud session its conversation is held in, read for the page; none until it has one. */
  held: HeldSession | null;
  workspace: MyWorkspace;
  members: WorkspaceMember[] | null;
  now: number;
  place: RunPlace;
  onPlace: (place: RunPlace) => void;
  /** An automation to open and take the person to, from the info panel or the address. */
  reveal: { run: string; seq: number } | null;
  /** What comes before the tabs: the approval card, while the request waits for one. */
  lead?: ReactNode;
}) {
  const ids = useId();
  const view: RequestView = place.view === 'automations' ? 'automations' : 'conversation';
  const count = detail.children.length;
  const tabs: Array<{ view: RequestView; label: string; icon: ReactNode }> = [
    {
      view: 'conversation',
      label: 'Conversation',
      icon: <MessagesSquare size={14} aria-hidden="true" />,
    },
    { view: 'automations', label: 'Automations', icon: <Workflow size={14} aria-hidden="true" /> },
  ];
  const tabId = (of: RequestView) => `${ids}-tab-${of}`;
  const panelId = (of: RequestView) => `${ids}-panel-${of}`;
  const show = (next: RequestView) =>
    onPlace(
      next === 'automations'
        ? { view: 'automations', step: null, run: place.run }
        : { view: 'main', step: null, run: null },
    );
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: RequestView = view === 'conversation' ? 'automations' : 'conversation';
    show(next);
    requestAnimationFrame(() => document.getElementById(tabId(next))?.focus());
  };

  return (
    <div className="run-request-pane">
      {lead}
      <div
        className="request-tabs"
        role="tablist"
        aria-label="Show the conversation or its automations"
      >
        {tabs.map((tab) => (
          <button
            key={tab.view}
            type="button"
            role="tab"
            id={tabId(tab.view)}
            className="request-tab"
            aria-selected={view === tab.view}
            // Only the view shown has its panel on the page.
            aria-controls={view === tab.view ? panelId(tab.view) : undefined}
            tabIndex={view === tab.view ? 0 : -1}
            onKeyDown={onTabKey}
            onClick={() => show(tab.view)}
          >
            {tab.icon}
            {tab.label}
            {tab.view === 'automations' && (
              <span className="request-tab-count">
                <span className="sr-only">, </span>
                {count}
              </span>
            )}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={panelId(view)}
        aria-labelledby={tabId(view)}
        className="request-panel"
      >
        {view === 'conversation' ? (
          <Conversation detail={detail} held={held} members={members} now={now} />
        ) : (
          <RequestAutomations
            detail={detail}
            workspace={workspace}
            now={now}
            reveal={reveal}
            onOpen={(runId) => onPlace({ view: 'automations', step: null, run: runId })}
          />
        )}
      </div>
    </div>
  );
}

/**
 * A request's conversation with the orchestrator. A request that runs in a cloud session (an
 * agent run, `conversation` set) holds that session here (`SessionConversation`): once its chat
 * has a conversation to show, live or read from the session's record, the tab is that chat alone,
 * filling the pane, its first message the request (Consola's prompt, introduced by what started
 * the run and folded); the run's facts, where it works and the agents it dispatched are the info
 * panel's. Until then, the request as it was sent stands first, with what the session says and
 * how the run ended. Any other request (`conversation === null`) shows what the API holds, the
 * request as the person gave it and its open question's time and deadline, and says plainly what
 * will join them. Where a request came from (Slack, a pull request) is the info panel's and the
 * header's, never said again here.
 *
 * The request's text is untrusted (it may be a pasted ticket): it is shown as plain text, never as
 * markup.
 */
function Conversation({
  detail,
  held,
  members,
  now,
}: {
  detail: RunDetail;
  held: HeldSession | null;
  members: WorkspaceMember[] | null;
  now: number;
}) {
  const { run, request, conversation } = detail;
  if (!request) return null;
  if (conversation && held) {
    return <SessionHeld detail={detail} held={held} members={members} now={now} />;
  }
  return (
    <div className="run-conversation">
      <RequestMessage detail={detail} framing={null} members={members} now={now} />

      {request.question && (
        <div className="run-callout" data-tone="warning" role="status">
          <MessageCircleQuestion size={16} aria-hidden="true" />
          <p>{questionOpenWords(request.question.until)}</p>
        </div>
      )}

      <div className="run-later">
        <MessagesSquare size={18} aria-hidden="true" />
        <h2 className="run-later-title">{CONVERSATION_LATER_TITLE}</h2>
        <p className="run-later-words">{CONVERSATION_LATER_WORDS}</p>
      </div>

      <Outcome run={run} />
    </div>
  );
}

/**
 * A request's conversation held in its cloud session, as the page reads it (`held`). While there
 * is a chat (the session runs, or has ended and is read from its record), it has a frame of its
 * own (`.run-session[data-chat]`), which fills the pane (`.run-conversation[data-chat]`) while the
 * session runs and once the chat shows the conversation; then nothing else is drawn
 * around it, since its first message is the request and its last the orchestrator's answer. Until
 * then, and while the session starts, the request as it was sent comes first, then what the
 * session says, then how the run ended.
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
 * The request as it was given, from whoever started it: a member, someone who left, or a trigger.
 * An agent run's request is Consola's prompt to its orchestrator, so it reads as its chat's first
 * message does (`framing`): what started the run, and the prompt folded under it.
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

/**
 * An automation run's main pane: the approval card while it waits for one (`lead`), how it ended,
 * then its steps traced as the desktop traces them, or the file behind them (`StepTrace`). A failed
 * run's own note says where it broke.
 */
export function StepsPane({
  detail,
  now,
  place,
  onPlace,
  lead,
}: {
  detail: RunDetail;
  now: number;
  place: RunPlace;
  onPlace: (place: RunPlace) => void;
  lead?: ReactNode;
}) {
  const { run } = detail;
  return (
    <div className="run-steps-pane">
      {lead}
      {run.phase !== 'failed' && <Outcome run={run} />}
      <StepTrace
        detail={detail}
        now={now}
        place={traceOfPlace(place)}
        onPlace={(trace) => onPlace(placeOfTrace(trace))}
      />
    </div>
  );
}
