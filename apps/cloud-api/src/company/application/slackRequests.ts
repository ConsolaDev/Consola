import { FAILURE_WORDS } from '../domain/agentRun.js';
import { CELL_FAILURE_CODES } from '../domain/cloudSession.js';
import type { CellFailureCode, CloudSession } from '../domain/cloudSession.js';
import { admitCaller } from '../domain/caller.js';
import { factoriesSeenBy } from '../domain/factory.js';
import type { Factory } from '../domain/factory.js';
import { followUpReach } from '../domain/followUp.js';
import type { SlackRequestThread } from '../domain/slack.js';
import { fromAnotherWorkspace, inThread, readSlackEvent } from '../domain/slackEvents.js';
import type {
  InstalledSlackApp,
  SlackEventCallback,
  SlackMessage,
  SlackStop,
} from '../domain/slackEvents.js';
import {
  factoryPageUrl,
  FOLLOW_UP_WORDS,
  runPageUrl,
  SEEN_REACTION,
  slackFollowUpAuthor,
  slackFollowUpKey,
  slackOrigin,
  slackRequestStart,
  slackRequestTitle,
  slackStatusTitle,
  START_WORDS,
  STOP_WORDS,
  takenEntry,
  WHO_MAY_TALK_WORDS,
} from '../domain/slackRequests.js';
import { slackThreadAuthors, slackThreadOf } from '../domain/slackThread.js';
import { stopSession } from './cloudSessions.js';
import { prepareOrchestratorStart, startOrchestratorSession } from './orchestratorStart.js';
import { sendFollowUp } from './followUps.js';
import type { FollowUpAnswer } from './followUps.js';
import { botOf } from './slackBot.js';
import type { Bot, BotPorts } from './slackBot.js';
import { linkedPersonOf, requestSlackLink } from './slackLinks.js';
import type { LinkTokens, SlackAppStore, SlackLinkStore, SlackRequestStore } from './slackPorts.js';
import { showStatus } from './slackStatus.js';
import type { SlackStatusPorts } from './slackStatus.js';
import type {
  AgentRunPorts,
  CloudSessionPorts,
  FollowUpPorts,
  MembershipReader,
  TeamStore,
} from './ports.js';
import type { WorkspaceRole } from '../../shared/workspaceRole.js';

/*
 * Requests from Slack (CON-144). A person mentions a factory's bot, or sends it a direct message,
 * and that starts a request for the factory's orchestrator, which Consola answers in the same
 * thread. A thread with requests of the factory is one conversation with its bot: any message
 * there, a plain reply included, goes to the latest request's run as a follow-up while its session
 * runs, and otherwise starts a new request that is told what the thread said so far. Who may talk
 * comes first: a linked member of the workspace who can see the factory. Each refusal is a reply
 * only that person sees, but for a plain reply, which is ignored.
 */

/** What handling Slack's events needs: starting a request, following one up, and stopping one. */
export type SlackRequestPorts = AgentRunPorts &
  FollowUpPorts &
  BotPorts &
  SlackStatusPorts &
  Pick<CloudSessionPorts, 'gateway'> & {
    apps: Pick<SlackAppStore, 'markNeedsReinstall'>;
    links: SlackLinkStore;
    requests: SlackRequestStore;
    tokens: LinkTokens;
    membership: MembershipReader;
    teams: TeamStore;
    /** The web app's address (`PUBLIC_URL`): where its links lead. */
    publicUrl: string;
  };

/** What became of one message to a factory's bot. */
export type SlackMessageOutcome =
  /**
   * No message to take: a channel message, a bot's, an edit, a reaction, an aside, the message
   * that started a request in its thread, sent again, or a plain reply from someone who may not
   * talk to the factory.
   */
  | { kind: 'dropped'; reason: string }
  /** The bot cannot speak (its app needs adding to Slack again): nothing more is done. */
  | { kind: 'no-bot' }
  /** Refused, with a reply only the author sees. */
  | {
      kind: 'slack-connect' | 'link-sent' | 'link-pending' | 'not-a-member' | 'not-seen' | 'empty';
    }
  /** The factory is gone. */
  | { kind: 'factory-gone' }
  /** The author may talk to the factory, and asked for something. */
  | { kind: 'admitted'; personId: string; role: WorkspaceRole; factory: Factory }
  /**
   * A message in the thread of a request whose session runs, handed to its orchestrator as a
   * follow-up: what `sendFollowUp` answered (`not_running` never: that starts a new request), or
   * `failed` when it threw (the sessions could not be read, or no pass could be signed).
   */
  | {
      kind: 'follow-up';
      sessionId: string;
      answer: Exclude<FollowUpAnswer['kind'], 'not_running'> | 'failed';
    }
  /**
   * Not started, with a reply in the thread that says why: `plugins-unread` when the plugins
   * installed for the workspace could not be read.
   */
  | {
      kind: 'no-orchestrator' | 'connections' | CellFailureCode | 'no-permalink' | 'plugins-unread';
    }
  /**
   * Started: the session, its thread, its run, and the start handed to the pool. When the pool
   * could not take it, the session ended `failed`, and the thread hears so from the session's
   * follower.
   */
  | { kind: 'started'; session: CloudSession }
  /**
   * The session was recorded, but what had to follow failed (the database did not answer): the
   * session ended `failed`, so it is never left `starting`, and its run says why.
   */
  | { kind: 'start-failed'; session: CloudSession }
  /** Slack's Stop button stopped the latest request in its thread that was starting or running. */
  | { kind: 'stopped'; sessionId: string }
  /** Slack's Stop button, in a thread with no request of the factory starting or running. */
  | { kind: 'nothing-running' };

/**
 * A reply only the author sees. In a direct message the channel is theirs and the bot's alone, so
 * it is a message there, as `sayLinked` sends one; elsewhere it is ephemeral
 * (`chat.postEphemeral`). Either goes in their thread when they wrote in one.
 */
function replyToAuthor(bot: Bot, message: SlackMessage, text: string): Promise<boolean> {
  const thread = inThread(message) ? { threadTs: message.threadTs } : {};
  if (message.via === 'dm') return bot.post({ channel: message.channelId, ...thread, text });
  return bot.whisper({ channel: message.channelId, user: message.userId, ...thread, text });
}

/**
 * Whether the message's author may talk to the factory, in the design's order:
 *
 * 1. Slack Connect: an author of another Slack workspace than the app's is refused, with no link,
 *    and so is one in a channel shared with another organisation whom the event names no
 *    workspace for (`fromAnotherWorkspace`);
 * 2. no link: they get a one-time link to their Consola account (`requestSlackLink`), for them
 *    alone, unless one sent them for the factory and channel is still open, which they are
 *    pointed to instead, so writing again makes no new link;
 * 3. no longer a member of the workspace, read live (`MembershipReader`);
 * 4. a member who cannot see the factory (`factoriesSeenBy`).
 *
 * Each refusal is a reply only the author sees, in plain words. A message with no text is
 * answered the same way, asking for one.
 *
 * A plain reply in a thread (`via: reply`) is not addressed to the bot: people talk in threads.
 * Its refusal is said to nobody, no link is made, and it is `dropped`, with the refusal in the log.
 */
export async function admitSlackMessage(
  ports: SlackRequestPorts,
  app: InstalledSlackApp,
  bot: Bot,
  message: SlackMessage,
  where: { sharedChannel: boolean } = { sharedChannel: false },
): Promise<SlackMessageOutcome> {
  const { workspaceId, factoryId } = app;
  const about = `Slack user ${message.userId} of factory ${factoryId}`;
  const quiet = message.via === 'reply';
  /** A plain reply not taken: logged, and said to nobody. */
  const ignore = (why: string): SlackMessageOutcome => {
    ports.log.warn(`Did not take the reply of ${about}: ${why}.`, { workspaceId, factoryId });
    return { kind: 'dropped', reason: `a reply Consola does not take (${why})` };
  };
  const refuse = async (
    kind: 'slack-connect' | 'link-sent' | 'link-pending' | 'not-a-member' | 'not-seen' | 'empty',
    text: string,
  ): Promise<SlackMessageOutcome> => {
    if (quiet) return ignore(kind);
    await replyToAuthor(bot, message, text);
    ports.log.warn(`Did not take the message of ${about}: ${kind}.`, { workspaceId, factoryId });
    return { kind };
  };

  if (fromAnotherWorkspace(message, app.install.teamId, where.sharedChannel)) {
    return refuse('slack-connect', WHO_MAY_TALK_WORDS.slackConnect);
  }
  const personId = await linkedPersonOf(ports.links, {
    workspaceId,
    slackTeamId: app.install.teamId,
    slackUserId: message.userId,
  });
  if (personId === null) {
    // A plain reply is never sent a link: its author did not write to the bot.
    if (quiet) return ignore('not-linked');
    const writer = {
      workspaceId,
      factoryId,
      slackTeamId: app.install.teamId,
      slackUserId: message.userId,
      channelId: message.channelId,
    };
    // Only the link's hash is kept, so it cannot be sent again: one still open is pointed to.
    const open = await ports.links.openRequestOf(writer, new Date(ports.clock.nowSeconds() * 1000));
    if (open !== null) return refuse('link-pending', WHO_MAY_TALK_WORDS.linkPending);
    const { url } = await requestSlackLink(ports, writer, ports.publicUrl);
    return refuse('link-sent', WHO_MAY_TALK_WORDS.link(url));
  }
  const role = await ports.membership.roleOf(personId, workspaceId);
  if (role === null) return refuse('not-a-member', WHO_MAY_TALK_WORDS.notAMember);

  const factory = await ports.factories.get(workspaceId, factoryId);
  if (factory === null) {
    ports.log.warn(`Did not take the message of ${about}: the factory is gone.`, {
      workspaceId,
      factoryId,
    });
    return { kind: 'factory-gone' };
  }
  const teams = await ports.teams.list(workspaceId);
  if (factoriesSeenBy({ personId, role }, teams, [factory]).length === 0) {
    return refuse('not-seen', WHO_MAY_TALK_WORDS.notSeen);
  }
  if (message.text === '') return refuse('empty', WHO_MAY_TALK_WORDS.empty);
  return { kind: 'admitted', personId, role, factory };
}

/**
 * Hands a message in a thread with requests of the factory (`threads`, oldest first) to the latest
 * one's orchestrator, as a follow-up (`sendFollowUp`), for an author `admitSlackMessage` admitted
 * first, while that request's session takes follow-ups (`followUpReach`: running, with a host
 * address), whatever its run reads, a finished turn (`completed`) included. Null when it does
 * not, so the message starts a new request in the thread (`startSlackRequest`): the thread holds
 * none of the factory, its latest request's session has ended, or its host turned the follow-up
 * away as running nothing (`not_running`, a host that went idle between the read and the send).
 *
 * Only the factory's own requests in the thread count (`SlackRequestStore.inThread`), so a mention
 * of another factory's bot in the same thread never reaches this one's run. It comes before the
 * start's checks: the run is going already and its host is reached directly, so the factory's
 * files, its servers and its runner as they are now do not matter.
 *
 * The message that started a request in the thread, sent again (as another event), is dropped: a
 * request is never its own follow-up, nor started twice. Otherwise the follow-up is keyed by the
 * message (`slackFollowUpKey`), so the same message is delivered once, and its author is the
 * linked person with a nameless label (`SLACK_FOLLOW_UP_AUTHOR`). Then:
 *
 * - `delivered`: the request takes the message (`take`), for the next answer posted to mark;
 *   Consola reacts 👀 on the message and shows Slack's own status, and says nothing more. It
 *   opens no turn: the run seen working on it does;
 * - `already_delivered`: the same message reached it before, and nothing is said;
 * - a session still `starting`, or a host not ready yet: a reply only the author sees, in their
 *   thread, to send it again in a moment (`FOLLOW_UP_WORDS`);
 * - anything else, or a throw: a reply only the author sees, that it could not be reached.
 *
 * The text goes only into the follow-up: the log hears ids and what became of it.
 */
export async function followUpInThread(
  ports: SlackRequestPorts,
  app: InstalledSlackApp,
  bot: Bot,
  message: SlackMessage,
  admitted: { personId: string; factory: Factory },
  threads: readonly SlackRequestThread[],
): Promise<SlackMessageOutcome | null> {
  const { factory, personId } = admitted;
  if (threads.some((thread) => thread.messageTs === message.ts)) {
    const reason = 'the message that started a request in this thread, sent again';
    ports.log.warn(
      `Dropped the message of Slack user ${message.userId} to factory ${factory.id}: ${reason}.`,
      { factoryId: factory.id },
    );
    return { kind: 'dropped', reason };
  }
  const latest = threads.at(-1);
  if (latest === undefined) return null;
  const session = await ports.sessions.find(latest.sessionId);
  const reach = followUpReach(session, app.workspaceId);
  if (reach.kind === 'not_running') return null;

  const sessionId = latest.sessionId;
  const about = `run ${sessionId} with the message of Slack user ${message.userId} to factory ${factory.id}`;
  let answer: FollowUpAnswer['kind'] | 'failed';
  if (reach.kind === 'starting') {
    answer = 'starting';
    ports.log.warn(`Did not follow up ${about}: starting.`, { sessionId, factoryId: factory.id });
  } else {
    try {
      const sent = await sendFollowUp(
        ports,
        { workspaceId: app.workspaceId, sessionId },
        {
          key: slackFollowUpKey(message),
          text: message.text,
          author: { personId, label: slackFollowUpAuthor(message.via) },
        },
      );
      answer = sent.kind;
      const delivered = answer === 'delivered' || answer === 'already_delivered';
      const fields = { sessionId, factoryId: factory.id };
      if (delivered) ports.log.info(`Followed up ${about}: ${answer}.`, fields);
      else ports.log.warn(`Followed up ${about}: ${answer}.`, fields);
    } catch (error) {
      ports.log.error(`Could not follow up ${about}.`, {
        sessionId,
        factoryId: factory.id,
        err: error,
      });
      answer = 'failed';
    }
  }
  switch (answer) {
    case 'not_running':
      // Its host is gone: the message starts a new request in the thread.
      return null;
    case 'delivered':
      // The next answer posted answers it: the turn under way, which the host keeps working until
      // a message queued behind it is answered too, or the next one once the run takes it. The
      // delivery opens no turn: the run seen working again does (`answerInThread`).
      await ports.requests.take(sessionId, takenEntry(message.ts, message.via));
      await bot.react({ channel: message.channelId, ts: message.ts, name: SEEN_REACTION });
      await showStatus(
        ports,
        app,
        bot,
        { sessionId, channel: message.channelId, threadTs: message.threadTs },
        'processing',
        { fresh: true },
      );
      break;
    case 'already_delivered':
      break;
    case 'starting':
      await replyToAuthor(bot, message, FOLLOW_UP_WORDS.starting);
      break;
    default:
      await replyToAuthor(bot, message, FOLLOW_UP_WORDS.unreachable);
  }
  return { kind: 'follow-up', sessionId, answer };
}

/**
 * What a request is told of the thread its message was written in: its earlier messages, read
 * from Slack (`Bot.thread`) and kept to what fits (`slackThreadOf`). None for a message that
 * starts a thread; and none, with the failure logged by ids and Slack's code, when Slack would not
 * give it: the request starts without it. A message Slack says is from another organisation is
 * left out, and each author the run is told of who may not talk to the factory (`membersOf`) is
 * marked so: the thread is anyone's words, never only the factory's people's.
 */
async function threadContextOf(
  ports: SlackRequestPorts,
  app: InstalledSlackApp,
  bot: Bot,
  message: SlackMessage,
  factory: Factory,
  about: string,
  sharedChannel: boolean,
): Promise<{ thread?: ReturnType<typeof slackThreadOf> }> {
  if (!inThread(message)) return {};
  const read = await bot.thread({
    channel: message.channelId,
    threadTs: message.threadTs,
    before: message.ts,
  });
  if (!read.ok) {
    ports.log.warn(`Read no thread for ${about}: ${read.code}. It starts without it.`, {
      factoryId: factory.id,
    });
    return {};
  }
  const context = {
    botUserId: app.install.botUserId,
    appTeamId: app.install.teamId,
    sharedChannel,
    before: message.ts,
  };
  const members = await membersOf(ports, app, factory, slackThreadAuthors(read.entries, context));
  return { thread: slackThreadOf(read.entries, context, members) };
}

/**
 * Which of the Slack users `authors` may talk to the factory, as `admitSlackMessage` judges an
 * author: linked to a person (`linkedPersonOf`) who is a member of the workspace, read live, and
 * sees the factory (`factoriesSeenBy`). Each is asked once, by ids alone, and nothing is logged; a
 * store that does not answer leaves that author out, so they read as not a member.
 */
async function membersOf(
  ports: SlackRequestPorts,
  app: InstalledSlackApp,
  factory: Factory,
  authors: readonly string[],
): Promise<Set<string>> {
  const members = new Set<string>();
  if (authors.length === 0) return members;
  const { workspaceId } = app;
  try {
    const teams = await ports.teams.list(workspaceId);
    for (const slackUserId of authors) {
      const personId = await linkedPersonOf(ports.links, {
        workspaceId,
        slackTeamId: app.install.teamId,
        slackUserId,
      });
      if (personId === null) continue;
      const role = await ports.membership.roleOf(personId, workspaceId);
      if (role === null) continue;
      if (factoriesSeenBy({ personId, role }, teams, [factory]).length > 0) {
        members.add(slackUserId);
      }
    }
  } catch {
    // Unread: whoever was not found yet reads as not a member, which is the safe side.
  }
  return members;
}

/**
 * Starts a request from Slack for an admitted author, per the design's "Starting a request", once
 * `followUpInThread` found no request of the factory in the thread whose session still runs
 * (`threads` are the factory's requests there, oldest first). The checks come first, each refusal
 * said in the thread in words, and nothing is recorded or sent:
 *
 * 1. every request for the factory's orchestrator's (`prepareOrchestratorStart`): a team with no
 *    issues and an orchestrator, every server its agents name resolving (the first problem is
 *    what the thread hears), the first repository the factory lists or none (an empty folder, with
 *    no git token), and the pool's facts taking it and the orchestrator's harness (`startRefusal`),
 *    in the words `startAgentRun` records, and the plugins installed for the workspace, read
 *    (`plugins-unread` otherwise);
 * 2. Slack gives the message's permalink, which the run names;
 * 3. the plan reads (`slackRequestStart`), with the skills of the installed plugins that fit (the
 *    others named in one log line), told what the thread said before the message when it was
 *    written in one (`threadContextOf`);
 * 4. the run reaches the MCP servers its agents use, as every start checks
 *    (`startOrchestratorSession`, `connections`).
 *
 * Then it starts as every request for an orchestrator does (`startOrchestratorSession`): the
 * session is recorded (an agent run, `personId` null, its origin the message), the thread with it
 * (`slack_request`, which the session's row must hold first, its first turn taking the message),
 * and its run, a request started by the author's person, and the start is handed to the pool,
 * with its way to its agents' servers. If it went, Consola reacts 👀 on the message, shows Slack's own status in the thread, and, for
 * the first request of the factory in the thread alone, says there where to follow along: only
 * the first thing Consola posts in a thread links its run. Its title is
 * `<factory> · Slack: <first line>`.
 */
export async function startSlackRequest(
  ports: SlackRequestPorts,
  app: InstalledSlackApp,
  bot: Bot,
  message: SlackMessage,
  admitted: { personId: string; factory: Factory },
  threads: readonly SlackRequestThread[] = [],
  where: { sharedChannel: boolean } = { sharedChannel: false },
): Promise<SlackMessageOutcome> {
  const { workspaceId } = app;
  const { factory, personId } = admitted;
  const about = `the request of Slack user ${message.userId} to factory ${factory.id}`;
  const say = (text: string) =>
    bot.post({ channel: message.channelId, threadTs: message.threadTs, text });
  const decline = async (
    kind: 'no-orchestrator' | 'connections' | CellFailureCode | 'no-permalink' | 'plugins-unread',
    text: string,
  ) => {
    await say(text);
    ports.log.warn(`Did not start ${about}: ${kind}.`, { factoryId: factory.id });
    return { kind };
  };
  const factoryUrl = factoryPageUrl(ports.publicUrl, factory.id);

  const prepared = await prepareOrchestratorStart(ports, workspaceId, factory, about);
  if (!prepared.ok) {
    const { refusal } = prepared;
    switch (refusal.kind) {
      case 'no-orchestrator':
        return decline('no-orchestrator', START_WORDS.noOrchestrator(factoryUrl));
      case 'connections':
        return decline('connections', refusal.message);
      case 'plugins-unread':
        return decline('plugins-unread', START_WORDS.pluginsUnread);
      default:
        return decline(refusal.kind, FAILURE_WORDS[refusal.kind]);
    }
  }
  const { team, orchestrator, repository, installed } = prepared.value;
  const refusedFor = (code: CellFailureCode) => decline(code, FAILURE_WORDS[code]);

  const permalink = await bot.permalink({ channel: message.channelId, ts: message.ts });
  if (permalink === null) return decline('no-permalink', START_WORDS.noPermalink);

  const id = ports.ids.newId();
  const now = ports.clock.nowSeconds();
  const start = slackRequestStart(
    team,
    {
      kind: message.via,
      text: message.text,
      slackUserId: message.userId,
      channelId: message.channelId,
      permalink,
      repository,
      ...(await threadContextOf(ports, app, bot, message, factory, about, where.sharedChannel)),
    },
    id,
    installed.skills,
  );
  if (!start.ok) {
    ports.log.warn(`Did not start ${about}: ${start.reason}`, {
      sessionId: id,
      factoryId: factory.id,
    });
    return refusedFor(CELL_FAILURE_CODES.agentRunInvalid);
  }

  // The thread is recorded with the session, before its run: its row needs the session's first.
  let threadRecorded = false;
  const started = await startOrchestratorSession(ports, {
    id,
    now,
    about,
    workspaceId,
    factory,
    prepared: prepared.value,
    personId: null,
    origin: slackOrigin(factory, orchestrator.name, {
      teamId: app.install.teamId,
      message,
      permalink,
    }),
    title: slackRequestTitle(factory.name, message.text),
    startedBy: personId,
    agentRun: start.value,
    plugins: start.plugins,
    afterInsert: async () => {
      await ports.requests.record({
        workspaceId,
        sessionId: id,
        factoryId: factory.id,
        slackTeamId: app.install.teamId,
        channelId: message.channelId,
        threadTs: message.threadTs,
        messageTs: message.ts,
        startedBy: personId,
        turn: 0,
        posted: null,
        taken: [takenEntry(message.ts, message.via)],
        createdAt: new Date(now * 1000),
      });
      threadRecorded = true;
    },
  });
  // Nothing was recorded: the run cannot reach the servers its agents use.
  if (started.kind === 'connections') return decline('connections', started.message);
  if (started.kind === 'start-failed') {
    // With its thread recorded, the session's follower says there that the run stopped.
    if (!threadRecorded) await say(START_WORDS.somethingWentWrong);
    return started;
  }
  const held = started.session;
  if (held.status === 'failed') return { kind: 'started', session: held };

  const first = threads.length === 0;
  await bot.react({ channel: message.channelId, ts: message.ts, name: SEEN_REACTION });
  if (first) await say(START_WORDS.onIt(runPageUrl(ports.publicUrl, id)));
  await showStatus(
    ports,
    app,
    bot,
    { sessionId: id, channel: message.channelId, threadTs: message.threadTs },
    'processing',
    // Slack names the thread's agent session as it makes it: for the first request there.
    first ? { fresh: true, title: slackStatusTitle(message.text) } : { fresh: true },
  );
  return { kind: 'started', session: held };
}

/**
 * The session id of the caller a stop from Slack is made as (`Caller.sessionId`). Only a GitHub
 * Connect reads a caller's session id, to bind it to the browser it began in, and a stop never
 * reaches one, so a fixed id that names no session serves.
 */
const SLACK_STOP_SESSION_ID = 'slack-stop';

/**
 * The latest request in the thread (`threads`, oldest first) whose session, in the app's
 * workspace, is starting or running; null when none is.
 */
async function latestRunningOf(
  ports: SlackRequestPorts,
  workspaceId: string,
  threads: readonly SlackRequestThread[],
): Promise<CloudSession | null> {
  for (const thread of threads.toReversed()) {
    const session = await ports.sessions.find(thread.sessionId);
    if (session === null || session.workspaceId !== workspaceId) continue;
    if (session.status === 'starting' || session.status === 'running') return session;
  }
  return null;
}

/**
 * Stops the work in a thread where someone pressed Slack's Stop button (`agent_session_stopped`).
 * The person is admitted as a mention's author is (`admitSlackMessage`: Slack Connect refused,
 * linked, a member, who sees the factory), each refusal said to them alone. Then the latest
 * request of the factory in the thread whose session is starting or running is stopped as a
 * person's stop stops it (`stopSession`), as that person: the session's follower then says in the
 * thread that the run stopped, and the thread's status goes back to `active` with it. With no
 * such request (none in the thread, or each one ended), the thread's status alone goes back to
 * `active`: Slack leaves it `processing` until the app moves it.
 */
export async function stopInThread(
  ports: SlackRequestPorts,
  app: InstalledSlackApp,
  bot: Bot,
  stop: SlackStop,
  where: { sharedChannel: boolean },
): Promise<SlackMessageOutcome> {
  // Admitted as a mention is. Its text is never read: it only must not be empty, which a mention's
  // refusal would ask the person to fix.
  const asMention: SlackMessage = { ...stop, via: 'mention', text: 'stop' };
  const admitted = await admitSlackMessage(ports, app, bot, asMention, where);
  if (admitted.kind !== 'admitted') return admitted;
  const { personId, role, factory } = admitted;
  const place = { channel: stop.channelId, threadTs: stop.threadTs };
  const about = `Slack user ${stop.userId} of factory ${factory.id}`;

  const threads = await ports.requests.inThread({
    factoryId: factory.id,
    channelId: stop.channelId,
    threadTs: stop.threadTs,
  });
  const running = await latestRunningOf(ports, app.workspaceId, threads);
  if (running !== null) {
    const admission = admitCaller({
      signedIn: {
        personId,
        sessionId: SLACK_STOP_SESSION_ID,
        activeWorkspaceId: app.workspaceId,
      },
      shownWorkspaceId: app.workspaceId,
      role,
    });
    // Always admitted: the person is signed in as themselves, in the app's workspace, with a role.
    if (admission.ok) {
      const stopped = await stopSession(ports, admission.caller, running.id);
      ports.log.info(`Stopped run ${running.id} for ${about}: ${stopped.kind}.`, {
        sessionId: running.id,
      });
      if (stopped.kind === 'ok') return { kind: 'stopped', sessionId: running.id };
    }
  }
  ports.log.info(
    `Stopped nothing for ${about}: no run of the factory starts or runs in the thread.`,
  );
  // No session shows `processing` here, so the one named is only forgotten, if remembered at all.
  const sessionId = threads.at(-1)?.sessionId ?? '';
  await showStatus(ports, app, bot, { sessionId, ...place }, 'active');
  return { kind: 'nothing-running' };
}

/**
 * Handles one event a factory's app received, after Slack had its answer: a mention of the bot, a
 * direct message to it, or a plain reply in a thread with a request of the factory
 * (`readSlackEvent`), whose author may talk to the factory (`admitSlackMessage`, always first), is
 * a follow-up for the latest request in its thread while its session runs (`followUpInThread`),
 * and otherwise starts a request for its orchestrator (`startSlackRequest`). A press of Slack's
 * Stop button stops the request working in its thread (`stopInThread`). Anything else is dropped,
 * and said in the log. Whatever fails is logged with ids, never thrown, and the person is told,
 * in the thread or, for a stop, to them alone, as far as Slack answers: Slack has had its answer,
 * and will not send the event again.
 */
export async function handleSlackEvent(
  ports: SlackRequestPorts,
  app: InstalledSlackApp,
  callback: SlackEventCallback,
): Promise<SlackMessageOutcome | { kind: 'failed' }> {
  const about = `Slack event ${callback.eventId} (${callback.eventType}) for factory ${app.factoryId}`;
  const read = readSlackEvent(callback.event, app.install.botUserId);
  if (read.kind === 'dropped') {
    ports.log.debug(`Dropped ${about}: ${read.reason}.`, { factoryId: app.factoryId });
    return read;
  }
  const bot = botOf(ports, app);
  if (bot === null) return { kind: 'no-bot' };
  if (read.kind === 'stop') {
    const { stop } = read;
    try {
      return await stopInThread(ports, app, bot, stop, { sharedChannel: callback.sharedChannel });
    } catch (error) {
      ports.log.error(`Could not handle ${about}.`, { factoryId: app.factoryId, err: error });
      await bot.whisper({
        channel: stop.channelId,
        user: stop.userId,
        threadTs: stop.threadTs,
        text: STOP_WORDS.failed,
      });
      return { kind: 'failed' };
    }
  }
  const { message } = read;
  try {
    const admitted = await admitSlackMessage(ports, app, bot, message, {
      sharedChannel: callback.sharedChannel,
    });
    if (admitted.kind !== 'admitted') return admitted;
    const threads = await ports.requests.inThread({
      factoryId: admitted.factory.id,
      channelId: message.channelId,
      threadTs: message.threadTs,
    });
    if (message.via === 'reply' && threads.length === 0) {
      const reason = 'a reply in a thread that holds no request of this factory';
      ports.log.debug(`Dropped ${about}: ${reason}.`, { factoryId: app.factoryId });
      return { kind: 'dropped', reason };
    }
    const followedUp = await followUpInThread(ports, app, bot, message, admitted, threads);
    if (followedUp !== null) return followedUp;
    return await startSlackRequest(ports, app, bot, message, admitted, threads, {
      sharedChannel: callback.sharedChannel,
    });
  } catch (error) {
    // Slack has its answer and will not send the event again: the person hears that it failed.
    ports.log.error(`Could not handle ${about}.`, { factoryId: app.factoryId, err: error });
    await bot.post({
      channel: message.channelId,
      threadTs: message.threadTs,
      text: START_WORDS.somethingWentWrong,
    });
    return { kind: 'failed' };
  }
}
