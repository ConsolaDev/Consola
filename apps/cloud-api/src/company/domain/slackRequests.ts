// Requests from Slack (CON-144, "Who may talk", "Starting a request"): what Consola says to the
// people who write to a factory's bot, and where its links lead in the web app.
//
// "Cloud · Design: Slack as a Connection (CON-144)",
// https://linear.app/consola/document/cloud-design-slack-as-a-connection-con-144-b235f62bdf94

import { planSlackRequest, SLACK_NO_REPLY } from '@consola/factory-spec';
import type {
  AgentTeam,
  InstalledSkills,
  SlackRequest as PlannedSlackRequest,
} from '@consola/factory-spec';
import { AGENT_RUN_FACTORY_DIR, SESSION_REPOSITORY_DIR } from '@consola/runner-protocol';
import { AGENT_RUN_TITLE_MAX, agentRunError, readPlannedStart, standingOf } from './agentRun.js';
import type { PlannedStart } from './agentRun.js';
import type { CloudSession, SlackOrigin } from './cloudSession.js';
import { TITLE_MAX } from './run.js';
import { SLACK_LINK_LIFETIME_SECONDS } from './slack.js';
import type { SlackPosted } from './slack.js';
import { firstLineOf } from './slackEvents.js';
import type { SlackMessage, SlackVia } from './slackEvents.js';

/** A run's page in the web app (`#/runs/<id>`), on the web app's address (`PUBLIC_URL`). */
export function runPageUrl(publicUrl: string, runId: string): string {
  return `${publicUrl}/#/runs/${encodeURIComponent(runId)}`;
}

/** A factory's definition page in the web app (`#/factories/<id>/definition`). */
export function factoryPageUrl(publicUrl: string, factoryId: string): string {
  return `${publicUrl}/#/factories/${encodeURIComponent(factoryId)}/definition`;
}

/** What Consola tells the person who wrote, when it does not take their message. */
export const WHO_MAY_TALK_WORDS = {
  /** Slack Connect: the author belongs to another Slack workspace than the app's. */
  slackConnect:
    "I take requests only from people in this app's own Slack workspace, not from other organisations in a shared channel.",
  /** No link yet: the one-time link, for them alone. */
  link: (url: string) =>
    `Link your Slack account to Consola before I take your request: ${url}\nThe link is yours alone, works once and lasts ${SLACK_LINK_LIFETIME_SECONDS / 60} minutes. Then send your request again.`,
  /** No link yet, and one sent a moment ago is still open: the token cannot be sent again. */
  linkPending: `I sent you a link a moment ago; it works for ${SLACK_LINK_LIFETIME_SECONDS / 60} minutes. Open it, then send your request again.`,
  /** Linked, but no longer a member of the workspace. */
  notAMember:
    "You're no longer a member of this factory's workspace in Consola, so I can't take your request.",
  /** A member who cannot see the factory. */
  notSeen:
    "You can't see this factory in Consola, so I can't take your request. An owner or admin of the workspace can add you to its team.",
  /** A mention or a message with nothing in it. */
  empty: "Tell me what you need in the same message, and I'll start on it.",
} as const;

/** What Consola says in the thread when it cannot start a request, or starts one. */
export const START_WORDS = {
  /** The factory's latest files hold no agent team with an orchestrator and no issues. */
  noOrchestrator: (factoryUrl: string) =>
    `This factory has no orchestrator in its files, so it can't take requests from Slack yet: ${factoryUrl}`,
  /** Slack gave no permalink for the message, so the run could not name it. */
  noPermalink:
    "I couldn't read this message's link from Slack, so nothing started. Try again in a moment.",
  /**
   * Started, the first request of the factory in its thread: the run's page in Consola. A later
   * request in the same thread says nothing (👀, and Slack's own status where the app shows it):
   * only the first thing Consola posts in a thread links its run.
   */
  onIt: (runUrl: string) => `On it. Follow along in Consola: ${runUrl}`,
  /** Something failed past the checks (the database did not answer). */
  somethingWentWrong: 'Something went wrong starting this request. Please try again.',
  /**
   * The plugins installed for the workspace could not be read: nothing starts, since a run never
   * starts with fewer skills than its workspace installed.
   */
  pluginsUnread:
    "I couldn't read the plugins installed for this workspace, so nothing started. Try again in a moment.",
} as const;

/** The emoji Consola reacts with on a message it took: 👀. */
export const SEEN_REACTION = 'eyes';

/** The emoji that replaces 👀 on the messages a turn took once its answer is posted: ✅ or ❌. */
export const ANSWERED_REACTION = { done: 'white_check_mark', stopped: 'x' } as const;

/** The longest title Slack takes for an agent's session in a thread, in characters. */
export const SLACK_STATUS_TITLE_MAX = 200;

/** The title of the thread's agent session in Slack: the request's first line. */
export function slackStatusTitle(text: string): string {
  return firstLineOf(text, SLACK_STATUS_TITLE_MAX);
}

// Follow-ups: a message in the thread of a request whose session still runs goes to its
// orchestrator.

/** Who wrote a follow-up from Slack, as its orchestrator is told: a label, never a name. */
export const SLACK_FOLLOW_UP_AUTHOR = 'a teammate in Slack';

/**
 * Who wrote a plain reply in the thread, as its orchestrator is told: the label, saying it may not
 * be for the bot, and the one way to stay quiet (`SLACK_NO_REPLY`). It is all a live run is told
 * of it beside the fenced text, so it holds the rule itself, within the protocol's 100 characters.
 */
export const SLACK_REPLY_FOLLOW_UP_AUTHOR = `${SLACK_FOLLOW_UP_AUTHOR}, in a plain reply: if not for you, end with exactly ${SLACK_NO_REPLY}`;

/** The label a follow-up's author gets: a plain reply's says it may stay unanswered. */
export function slackFollowUpAuthor(via: SlackVia): string {
  return via === 'reply' ? SLACK_REPLY_FOLLOW_UP_AUTHOR : SLACK_FOLLOW_UP_AUTHOR;
}

/** What follows a message's timestamp in `slack_request.taken` when a plain reply took it. */
const TAKEN_BY_REPLY = ':reply';

/**
 * A message a request took, as `slack_request.taken` keeps it: its timestamp, and whether a plain
 * reply took it, which a turn's quiet answer needs (`isQuietTurn`).
 */
export function takenEntry(ts: string, via: SlackVia): string {
  return via === 'reply' ? `${ts}${TAKEN_BY_REPLY}` : ts;
}

/** A taken message's timestamp, and whether a plain reply took it. */
export function readTaken(entry: string): { ts: string; reply: boolean } {
  return entry.endsWith(TAKEN_BY_REPLY)
    ? { ts: entry.slice(0, -TAKEN_BY_REPLY.length), reply: true }
    : { ts: entry, reply: false };
}

/**
 * Whether a done turn is a quiet one, which Consola answers with nothing in the thread: its
 * answer is exactly the marker (`SLACK_NO_REPLY`, trimmed), and every message it took was a plain
 * reply, which alone is offered the marker. A mention or a direct message always gets an answer:
 * a turn that took one posts the marker as it came.
 */
export function isQuietTurn(session: CloudSession, taken: readonly string[]): boolean {
  return (
    session.agentRun?.summary?.trim() === SLACK_NO_REPLY &&
    taken.length > 0 &&
    taken.every((entry) => readTaken(entry).reply)
  );
}

/**
 * A follow-up's key for a message in a request's thread: the message's channel and timestamp,
 * which name it in its Slack workspace. So the same message is the same key, however often Slack
 * sends it (as two events, or again under a new event id), and its host delivers it once.
 *
 * The Slack workspace is left out to stay within the protocol's 128 characters for the longest ids
 * Consola takes (64 each). It changes nothing: a host compares keys only among its own session's
 * follow-ups, and those all come from that session's one thread, in the one Slack workspace its
 * factory's app is in.
 */
export function slackFollowUpKey(message: SlackMessage): string {
  return `slack:${message.channelId}:${message.ts}`;
}

/**
 * What Consola tells only the author when their message in a request's thread did not reach its
 * orchestrator. A message that did gets 👀, and nothing more. One whose run has ended starts a new
 * request in the thread instead, so it is never told the run ended.
 */
export const FOLLOW_UP_WORDS = {
  /** The run is on its way up: no host to hand it to yet, or its first message not yet sent. */
  starting:
    "The run in this thread is still starting, so I couldn't pass your message on. Send it again in a moment.",
  /** The host could not be reached, or would not take it: sending it again is safe. */
  unreachable:
    "I couldn't reach the run in this thread, so your message didn't get to it. Try again in a moment.",
} as const;

/**
 * What Consola tells only the person who pressed Slack's Stop button when the run could not be
 * stopped. A stop that worked is answered in the thread as any stopped run is.
 */
export const STOP_WORDS = {
  /** The run's record could not be read or changed. */
  failed: "I couldn't stop the run in this thread. Try again in a moment.",
} as const;

/** A control character: a line break, a tab, an escape. */
const CONTROL = /\p{Cc}+/gu;

/**
 * A request from Slack's title, which the app gives its session: `<factory> · Slack: <the
 * message's first line>`, on one line, cut to `AGENT_RUN_TITLE_MAX`, as an automation's is.
 */
export function slackRequestTitle(factoryName: string, text: string): string {
  const whole = `${factoryName} · Slack: ${firstLineOf(text, AGENT_RUN_TITLE_MAX)}`
    .replaceAll(CONTROL, ' ')
    .trim();
  const characters = [...whole];
  if (characters.length <= AGENT_RUN_TITLE_MAX) return whole;
  return `${characters
    .slice(0, AGENT_RUN_TITLE_MAX - 1)
    .join('')
    .trimEnd()}…`;
}

/** Where a request from Slack came from: the factory, its orchestrator, and the message. */
export function slackOrigin(
  factory: { id: string; name: string },
  agent: string,
  slack: { teamId: string; message: SlackMessage; permalink: string },
): SlackOrigin {
  const { message } = slack;
  return {
    kind: 'slack',
    factoryId: factory.id,
    factoryName: factory.name,
    agent,
    via: message.via,
    message: {
      teamId: slack.teamId,
      channelId: message.channelId,
      threadTs: message.threadTs,
      messageTs: message.ts,
      permalink: slack.permalink,
      title: firstLineOf(message.text, TITLE_MAX),
    },
  };
}

/**
 * The start the runner is handed for a request from Slack with id `runId`: factory-spec's plan
 * for the message (`planSlackRequest`), with the skills of the plugins `installed` for the
 * workspace that fit, on the repository's default branch (no `checkout`), or in an empty folder
 * for a request with no repository, read back with the protocol's reader so the app never sends
 * what a runner would refuse (`readPlannedStart`). A plan that cannot be made (no orchestrator)
 * or that the reader refuses is `ok: false`, with the reason, for the log.
 */
export function slackRequestStart(
  team: AgentTeam,
  request: PlannedSlackRequest,
  runId: string,
  installed?: InstalledSkills,
): PlannedStart {
  return readPlannedStart(() =>
    planSlackRequest(
      team,
      request,
      { factoryDir: AGENT_RUN_FACTORY_DIR, repositoryDir: SESSION_REPOSITORY_DIR, runId },
      installed,
    ),
  );
}

// Answering in the thread: once per state of each turn, as the session moves.

/** Whether the turn's answer has been posted: it is done, or stopped. A question is not one. */
export function turnAnswered(posted: SlackPosted | null): boolean {
  return posted === 'done' || posted === 'stopped';
}

/**
 * Whether a change to a session reports its run active: it leaves the session running, with a
 * report of the runner's that says the run works or waits on a person. Read from the change
 * itself, not from the session read later, so a turn that works and ends between two reads still
 * shows it worked.
 */
export function reportsRunActive(
  expected: CloudSession['status'],
  changes: { status?: CloudSession['status']; agentRun?: CloudSession['agentRun'] },
): boolean {
  const state = changes.agentRun?.state;
  return (changes.status ?? expected) === 'running' && (state === 'working' || state === 'waiting');
}

/**
 * Whether a new turn of a request began: its turn's answer was posted, and since then the run was
 * seen active again, working or waiting on a person, in the change that called for this
 * (`seenActive`, `reportsRunActive`) or in the session as read now. Only that opens one: a
 * follow-up delivered after the answer does not, since until the host reports on it the session
 * still holds the report that answer answered, and any change read then would post it again. A
 * run that waited on a person and works again is still the same turn.
 */
export function opensTurn(
  session: CloudSession,
  posted: SlackPosted | null,
  seenActive = false,
): boolean {
  if (!turnAnswered(posted) || session.status !== 'running') return false;
  const { status } = standingOf(session);
  return seenActive || status === 'running' || status === 'waiting';
}

/** What Consola says in a request's thread as its run moves. */
export type SlackAnswer = {
  /** The message, as plain text: what notifications show, and all that shows without blocks. */
  readonly text: string;
  /** Slack's `markdown` block, for the orchestrator's summary. */
  readonly blocks?: ReadonlyArray<{ readonly type: 'markdown'; readonly text: string }>;
};

/** The most text Slack takes in its `markdown` blocks, all of them in one message together. */
export const SLACK_MARKDOWN_MAX = 12_000;

/** The longest `text` Consola sends: Slack splits a longer one into several messages. */
export const SLACK_TEXT_MAX = 4000;

/** How a cut summary ends, before the run's page. */
export const SUMMARY_CUT = '… the rest is in the run';

/** The longest error Consola quotes in a thread, in characters. */
const ERROR_MAX = 500;

/**
 * What Consola has to say in a request's thread for where its run stands: the first time a turn
 * waits on a person (`waiting`), when it finished (`done`), or when it failed or was cancelled
 * (`stopped`). Null while it is queued or working.
 */
export function slackStateOf(session: CloudSession): SlackPosted | null {
  switch (standingOf(session).status) {
    case 'waiting':
      return 'waiting';
    case 'completed':
      return 'done';
    case 'failed':
    case 'cancelled':
      return 'stopped';
    default:
      return null;
  }
}

/**
 * Whether Consola posts `state` for a turn it last posted `posted` for: each state once, a
 * question only before the turn has ended, and nothing after its end.
 */
export function shouldPost(posted: SlackPosted | null, state: SlackPosted | null): boolean {
  if (state === null) return false;
  if (state === 'waiting') return posted === null;
  return posted === null || posted === 'waiting';
}

/**
 * Text from outside Consola (an agent's summary, a runner's message), with Slack's broadcasts
 * (`<!channel>`, `<!here>`, `<!everyone>`, a user group's `<!subteam^…>`) made plain words, so it
 * never notifies a whole channel. A mention of one person (`<@U…>`) stays.
 */
export function withoutBroadcasts(text: string): string {
  return text
    .replaceAll(/<!(channel|here|everyone)(?:\|[^>]*)?>/g, '@$1')
    .replaceAll(/<!subteam\^[^>]*>/g, '@group');
}

/** `text` cut to `max` characters, at whole characters, ending `ending` when it is cut. */
function cutSummary(text: string, max: number, ending: string): string {
  const characters = [...text];
  if (characters.length <= max) return text;
  const kept = characters.slice(0, Math.max(0, max - [...ending].length)).join('');
  return `${kept.trimEnd()}${ending}`;
}

/** A sentence's words to follow a colon: its last full stop dropped, its first letter small. */
function afterColon(sentence: string): string {
  const one = sentence.replaceAll(/\s+/g, ' ').trim().replace(/[.]+$/, '');
  return /^[A-Z][a-z]/.test(one) ? `${one[0]?.toLowerCase()}${one.slice(1)}` : one;
}

/**
 * What Consola says in a request's thread for `state`, with the run's page (`runUrl`):
 *
 * - the first time a turn waits: "I need an answer to carry on: <link>", where it is answered;
 * - done: the orchestrator's summary in Slack's `markdown` block, and in plain text for
 *   notifications, with no link: the thread's first post linked the run. Cut to Slack's limits,
 *   each ends "… the rest is in the run: <link>"; a run that left no summary says so, with it;
 * - failed or cancelled: "The run stopped: <why, in words>. <link>".
 */
export function slackAnswerFor(
  state: SlackPosted,
  session: CloudSession,
  runUrl: string,
): SlackAnswer {
  if (state === 'waiting') return { text: `I need an answer to carry on: ${runUrl}` };
  if (state === 'stopped') {
    const error = agentRunError(session);
    const why =
      error === null
        ? 'it was stopped before it finished'
        : afterColon([...withoutBroadcasts(error)].slice(0, ERROR_MAX).join(''));
    return { text: `The run stopped: ${why}. ${runUrl}` };
  }
  const summary = withoutBroadcasts(session.agentRun?.summary?.trim() ?? '');
  if (summary === '') return { text: `Done. The run left no summary: ${runUrl}` };
  const ending = `${SUMMARY_CUT}: ${runUrl}`;
  return {
    text: cutSummary(summary, SLACK_TEXT_MAX, ending),
    blocks: [{ type: 'markdown', text: cutSummary(summary, SLACK_MARKDOWN_MAX, ending) }],
  };
}
