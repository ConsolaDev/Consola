import { hasNativeStatus } from '../domain/slack.js';
import type { InstalledSlackApp } from '../domain/slackEvents.js';
import { ANSWERED_REACTION, readTaken, SEEN_REACTION } from '../domain/slackRequests.js';
import type { Clock } from './ports.js';
import type { Bot } from './slackBot.js';
import type { SlackAgentStatus } from './slackPorts.js';
import type { Log } from './ports.js';

/*
 * Showing in Slack that a factory's bot works on a request, in two layers. Reactions work for every
 * app: 👀 on each message Consola took, replaced by ✅ or ❌ once its turn's answer is posted. And
 * Slack's own working status in the thread (`agents.sessions.setStatus`), for an app Slack granted
 * `assistant:write`, an app declared an agent: `processing` while the run works, `suspended` while
 * it waits on a person, `active` once a turn is answered. Neither ever changes a session or a run.
 */

/** How long `processing` lasts before Slack turns it back to `active` itself: an hour. */
export const PROCESSING_LASTS_SECONDS = 60 * 60;

/** How often a run that keeps working shows `processing` again, at most: every half hour. */
export const PROCESSING_AGAIN_SECONDS = 30 * 60;

/** The most sessions whose last `processing` is remembered, before the oldest are forgotten. */
const PROCESSING_REMEMBERED_MAX = 1000;

/**
 * What showing Slack's own status remembers in this process: the apps whose status calls Slack
 * refused (by app id, with its code), never asked again until the process restarts, so a free
 * plan's `feature_disabled` is not tried on every update; and when each session last showed
 * `processing`, so a run that keeps working shows it again only every `PROCESSING_AGAIN_SECONDS`.
 */
export type SlackStatusMemory = {
  readonly refused: Map<string, string>;
  readonly processingAt: Map<string, number>;
};

export function slackStatusMemory(): SlackStatusMemory {
  return { refused: new Map(), processingAt: new Map() };
}

/** What showing Slack's own status needs. */
export type SlackStatusPorts = {
  clock: Clock;
  statusMemory: SlackStatusMemory;
  log: Log;
};

/** Where a request's status shows: its session, and its thread. */
export type StatusPlace = { sessionId: string; channel: string; threadTs: string };

/**
 * Sets the thread's agent status in Slack, for an app Slack granted `assistant:write`
 * (`hasNativeStatus`) and whose status calls it has not refused in this process. `processing`
 * goes again only once `PROCESSING_AGAIN_SECONDS` have passed since the session last showed it,
 * unless `fresh` (a request started, a follow-up delivered); `title` names the session Slack makes
 * for the thread. A refusal (`feature_disabled` on a free plan, an app not declared an agent…) is
 * logged by its code and remembered for the app; a rate limit or no answer is not. Never throws.
 */
export async function showStatus(
  ports: SlackStatusPorts,
  app: InstalledSlackApp,
  bot: Bot,
  place: StatusPlace,
  status: SlackAgentStatus,
  options: { fresh?: boolean; title?: string } = {},
): Promise<void> {
  if (!hasNativeStatus(app.install)) return;
  const memory = ports.statusMemory;
  if (memory.refused.has(app.install.appId)) return;
  const now = ports.clock.nowSeconds();
  if (status === 'processing' && options.fresh !== true) {
    const last = memory.processingAt.get(place.sessionId);
    if (last !== undefined && now - last < PROCESSING_AGAIN_SECONDS) return;
  }
  let answer: Awaited<ReturnType<Bot['setStatus']>>;
  try {
    answer = await bot.setStatus({
      channel: place.channel,
      threadTs: place.threadTs,
      status,
      ...(options.title === undefined || options.title === '' ? {} : { title: options.title }),
    });
  } catch {
    answer = { code: 'unavailable' };
  }
  if (answer === 'set') {
    if (status === 'processing') remember(memory, place.sessionId, now);
    else memory.processingAt.delete(place.sessionId);
    return;
  }
  if (answer.code === 'unavailable' || answer.code === 'ratelimited') return;
  memory.refused.set(app.install.appId, answer.code);
  ports.log.warn(
    `Slack's own status is off for the app of factory ${app.factoryId} until Consola restarts: Slack refused it (${answer.code}).`,
    { factoryId: app.factoryId },
  );
}

/** Remembers when the session showed `processing`, forgetting what is long past once there is much. */
function remember(memory: SlackStatusMemory, sessionId: string, now: number): void {
  memory.processingAt.delete(sessionId);
  memory.processingAt.set(sessionId, now);
  if (memory.processingAt.size <= PROCESSING_REMEMBERED_MAX) return;
  // Oldest first: past the most kept, or past the hour Slack keeps `processing`, it goes.
  for (const [id, at] of memory.processingAt) {
    const fresh = now - at < PROCESSING_LASTS_SECONDS;
    if (memory.processingAt.size <= PROCESSING_REMEMBERED_MAX && fresh) break;
    memory.processingAt.delete(id);
  }
}

/**
 * Marks the messages a turn took (`taken`, their timestamps) as answered: 👀 off, then ✅ for a
 * done turn or ❌ for a stopped one. Each failure is logged by the bot, and the next is tried.
 */
export async function markAnswered(
  bot: Bot,
  channel: string,
  taken: readonly string[],
  state: keyof typeof ANSWERED_REACTION | 'quiet',
): Promise<void> {
  for (const entry of taken) {
    const { ts } = readTaken(entry);
    await bot.unreact({ channel, ts, name: SEEN_REACTION });
    // A quiet turn's messages were not for the bot: 👀 goes, and nothing takes its place.
    if (state !== 'quiet') await bot.react({ channel, ts, name: ANSWERED_REACTION[state] });
  }
}
