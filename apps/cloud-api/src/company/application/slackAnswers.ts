import { standingOf } from '../domain/agentRun.js';
import { hasNativeStatus } from '../domain/slack.js';
import type { SlackPosted, SlackRequestThread } from '../domain/slack.js';
import { isInstalled } from '../domain/slackEvents.js';
import type { InstalledSlackApp } from '../domain/slackEvents.js';
import {
  isQuietTurn,
  opensTurn,
  reportsRunActive,
  runPageUrl,
  shouldPost,
  slackAnswerFor,
  slackStateOf,
} from '../domain/slackRequests.js';
import type { CloudSessionStore } from './ports.js';
import { botOf } from './slackBot.js';
import type { Bot, BotPorts } from './slackBot.js';
import type { SlackAppStore, SlackRequestStore } from './slackPorts.js';
import { markAnswered, showStatus } from './slackStatus.js';
import type { SlackStatusPorts } from './slackStatus.js';

/*
 * Answering in the thread (CON-144). Consola, not the orchestrator, posts in a request's Slack
 * thread, and no Slack token or tool goes into the sandbox. A request has turns: its own message
 * opens the first, and each follow-up the run takes after a turn was answered opens the next. As
 * the request's session moves, Consola says so in the thread once per state of each turn: the
 * first time the turn waits on a person, when it finished, and when it stopped. It shows that the
 * run works as well (`slackStatus.ts`): ✅ or ❌ in place of 👀 on the messages the turn took once it
 * is answered, and Slack's own status in the thread where the app may show it.
 */

/** What answering in a request's thread needs. */
export type SlackAnswerPorts = BotPorts &
  SlackStatusPorts & {
    apps: Pick<SlackAppStore, 'get' | 'markNeedsReinstall'>;
    requests: SlackRequestStore;
    /** The web app's address (`PUBLIC_URL`): where the run's page is. */
    publicUrl: string;
    /** Runs `task` once the change that called for it is done, so no writer of a session waits on Slack. */
    later: (task: () => Promise<void>) => void;
  };

/** The factory's app and its bot, or null (logged) when there is no bot to speak with. */
async function speakerOf(
  ports: SlackAnswerPorts,
  thread: SlackRequestThread,
  what: string,
): Promise<{ app: InstalledSlackApp; bot: Bot } | null> {
  const app = await ports.apps.get(thread.workspaceId, thread.factoryId);
  if (app === null || !isInstalled(app)) {
    ports.log.warn(
      `Could not say in Slack that run ${thread.sessionId} ${what}: factory ${thread.factoryId} has no app in Slack now.`,
      { sessionId: thread.sessionId, factoryId: thread.factoryId },
    );
    return null;
  }
  const bot = botOf(ports, app);
  return bot === null ? null : { app, bot };
}

/**
 * Says in a request's Slack thread where its run stands now, if that is something to say and has
 * not been said for its turn (`slackStateOf`, `shouldPost`). First, a run seen working or waiting
 * again after its turn was answered opens the next turn (`opensTurn`, `nextTurn`): seen in the
 * change that called for this (`seen.runActive`, which `answeringInSlack` reads from the change
 * itself, so a turn that works and ends before this runs still opens), or in the session as read
 * now. Nothing else opens one, so a change that lands while the session still holds the report
 * the last answer answered never posts it again. What was said is moved
 * before it is said, by a compare-and-set on the turn and what was posted for it (`markPosted`),
 * so each state of a turn is posted once, however many changes call for it at once: a post that
 * then fails is logged, and not tried again.
 *
 * A turn's answer (done or stopped), once posted, marks the messages the turn took ✅ or ❌
 * (`markAnswered`), and they are let go (`release`). Slack's own status follows (`showStatus`):
 * `processing` while the run works (again every half hour at most), `suspended` once it waits on a
 * person, `active` once a turn is answered. A session with no Slack thread says nothing. A Slack
 * failure never changes the session or its run: the bot logs it with ids, and a dead token marks
 * the factory's app as needing adding to Slack again. Answers what was said, or null.
 */
export async function answerInThread(
  sessions: Pick<CloudSessionStore, 'find'>,
  ports: SlackAnswerPorts,
  sessionId: string,
  seen: { runActive: boolean } = { runActive: false },
): Promise<SlackPosted | null> {
  try {
    let thread = await ports.requests.ofSession(sessionId);
    if (thread === null) return null;
    const session = await sessions.find(sessionId);
    if (session === null) return null;
    const place = { sessionId, channel: thread.channelId, threadTs: thread.threadTs };

    if (opensTurn(session, thread.posted, seen.runActive)) {
      // Whoever opens it says so; another change that got there first has.
      if (!(await ports.requests.nextTurn(sessionId, thread))) return null;
      thread = { ...thread, turn: thread.turn + 1, posted: null };
    }
    const state = slackStateOf(session);
    if (state === null) {
      // Nothing to post: only Slack's own status to keep, for an app that shows it, said quietly.
      if (standingOf(session) !== 'running') return null;
      const app = await ports.apps.get(thread.workspaceId, thread.factoryId);
      const shows =
        app !== null && isInstalled(app) && !app.needsReinstall && hasNativeStatus(app.install);
      if (!shows) return null;
      const bot = botOf(ports, app);
      if (bot !== null) await showStatus(ports, app, bot, place, 'processing');
      return null;
    }
    if (!shouldPost(thread.posted, state)) return null;
    if (!(await ports.requests.markPosted(sessionId, thread, state))) return null;

    const speaker = await speakerOf(ports, thread, `is ${state}`);
    if (speaker === null) return null;
    const { app, bot } = speaker;
    if (state === 'done' && isQuietTurn(session, thread.taken)) {
      // Plain replies the run found were not for it: nothing is said, and 👀 goes.
      await markAnswered(bot, thread.channelId, thread.taken, 'quiet');
      await ports.requests.release(sessionId, thread.taken);
      await showStatus(ports, app, bot, place, 'active');
      ports.log.info(
        `Said nothing in Slack for run ${sessionId}'s turn ${thread.turn}: it was not for the bot.`,
        { sessionId },
      );
      return null;
    }
    const answer = slackAnswerFor(state, session, runPageUrl(ports.publicUrl, sessionId));
    const posted = await bot.post({
      channel: thread.channelId,
      threadTs: thread.threadTs,
      text: answer.text,
      ...(answer.blocks === undefined ? {} : { blocks: [...answer.blocks] }),
    });
    if (state === 'waiting') {
      await showStatus(ports, app, bot, place, 'suspended');
    } else {
      if (posted && thread.taken.length > 0) {
        await markAnswered(bot, thread.channelId, thread.taken, state);
        await ports.requests.release(sessionId, thread.taken);
      }
      await showStatus(ports, app, bot, place, 'active');
    }
    if (!posted) return null;
    ports.log.info(
      `Said in Slack that run ${sessionId} is ${state}, for its turn ${thread.turn}.`,
      {
        sessionId,
      },
    );
    return state;
  } catch (error) {
    ports.log.error(`Could not answer in Slack for run ${sessionId}.`, { sessionId, err: error });
    return null;
  }
}

/**
 * The cloud session store, with each request from Slack answered in its thread: after every change
 * that lands (`update`'s compare-and-set won), `answerInThread` runs once the change is done
 * (`later`), so a runner's update, a person's stop or a start that failed never waits on Slack.
 * It sits beside `keepingRunsInStep`, and every writer of a session goes through both.
 */
export function answeringInSlack(
  sessions: CloudSessionStore,
  ports: SlackAnswerPorts,
): CloudSessionStore {
  return {
    ...sessions,
    async update(sessionId, expected, changes) {
      const won = await sessions.update(sessionId, expected, changes);
      // What this change itself reported, which a later read may no longer show.
      const runActive = reportsRunActive(expected, changes);
      if (won) {
        ports.later(async () => {
          await answerInThread(sessions, ports, sessionId, { runActive });
        });
      }
      return won;
    },
  };
}
