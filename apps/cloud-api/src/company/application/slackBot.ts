import { isDeadTokenError } from '../domain/slack.js';
import type { InstalledSlackApp } from '../domain/slackEvents.js';
import type { SlackThreadEntry } from '../domain/slackThread.js';
import type {
  SecretSealer,
  SlackAgentStatus,
  SlackAnswer,
  SlackApi,
  SlackAppStore,
  SlackBlock,
  SlackError,
} from './slackPorts.js';
import type { Log } from './ports.js';

/*
 * A factory's bot, speaking in Slack with its own token. Every call is best effort: one Slack
 * refuses or does not answer is logged with ids, and never changes a session or a run. A token
 * Slack says is dead marks the factory's app as needing to be added to Slack again.
 */

/** What speaking as a factory's bot needs. */
export type BotPorts = {
  slack: SlackApi;
  apps: Pick<SlackAppStore, 'markNeedsReinstall'>;
  sealer: SecretSealer;
  /** Hears each call that failed, one line of ids and Slack's code, never a token or a text. */
  log: Log;
};

/** A factory's bot, with its token opened. Each call answers what Slack said, or null. */
export type Bot = {
  /** Posts what everyone in the channel sees, in a thread when one is named. */
  post(message: {
    channel: string;
    threadTs?: string;
    text: string;
    blocks?: SlackBlock[];
  }): Promise<boolean>;
  /** Posts what only `user` sees (`chat.postEphemeral`), in a thread when one is named. */
  whisper(message: {
    channel: string;
    user: string;
    threadTs?: string;
    text: string;
  }): Promise<boolean>;
  /** Reacts to a message with the emoji `name` (`eyes`). */
  react(message: { channel: string; ts: string; name: string }): Promise<boolean>;
  /** Takes its reaction `name` off a message. One that is not there is no failure. */
  unreact(message: { channel: string; ts: string; name: string }): Promise<boolean>;
  /** A message's permalink. */
  permalink(message: { channel: string; ts: string }): Promise<string | null>;
  /**
   * A thread's messages before `before` (left out itself), oldest first, read page by page
   * (`conversations.replies`) up to `THREAD_PAGES_MAX` pages; or why not: Slack's error code, or
   * `thread_too_long` past the pages, `unavailable` when Slack did not answer.
   */
  thread(thread: {
    channel: string;
    threadTs: string;
    before: string;
  }): Promise<{ ok: true; entries: SlackThreadEntry[] } | { ok: false; code: string }>;
  /**
   * Sets the app's agent session's status in a thread (`agents.sessions.setStatus`): `set`, or
   * Slack's error code, or `unavailable` when Slack did not answer.
   */
  setStatus(status: {
    channel: string;
    threadTs: string;
    status: SlackAgentStatus;
    title?: string;
  }): Promise<'set' | { code: string }>;
};

/** How many messages one page of a thread holds, at most. */
export const THREAD_PAGE_LIMIT = 200;

/** How many pages of a thread the bot reads at most: past them, the thread is too long to read. */
export const THREAD_PAGES_MAX = 10;

/**
 * The factory's bot, or null when it cannot speak: its app needs adding to Slack again, or its
 * token does not open with this server's key. Either is logged.
 */
export function botOf(ports: BotPorts, app: InstalledSlackApp): Bot | null {
  const about = `factory ${app.factoryId}`;
  if (app.needsReinstall) {
    ports.log.warn(`The bot of ${about} cannot speak: its app needs adding to Slack again.`, {
      factoryId: app.factoryId,
    });
    return null;
  }
  const token = app.sealed.botToken === null ? null : ports.sealer.open(app.sealed.botToken);
  if (token === null) {
    ports.log.warn(
      `The bot of ${about} cannot speak: its token does not open with this server's CONNECTION_SECRETS_KEY.`,
      { factoryId: app.factoryId },
    );
    return null;
  }

  /** What Slack answered `method`, each failure logged, and a dead token marked. */
  async function heard<T>(
    method: string,
    call: () => Promise<SlackAnswer<T>>,
  ): Promise<SlackAnswer<T>> {
    let answer: SlackAnswer<T>;
    let thrown: unknown;
    try {
      answer = await call();
    } catch (error) {
      answer = { ok: false, error: { kind: 'unavailable', reason: 'the call threw' } };
      thrown = error;
    }
    if (answer.ok) return answer;
    const { error } = answer;
    if (error.kind === 'unavailable') {
      ports.log.warn(`Slack did not answer ${method} for ${about}: ${error.reason}.`, {
        factoryId: app.factoryId,
        err: thrown,
      });
      return answer;
    }
    if (!isDeadTokenError(error.code)) {
      ports.log.warn(`Slack refused ${method} for ${about}: ${error.code}.`, {
        factoryId: app.factoryId,
      });
      return answer;
    }
    ports.log.warn(
      `Slack refused the bot token of ${about} on ${method} (${error.code}): its app needs adding to Slack again.`,
      { factoryId: app.factoryId },
    );
    try {
      await ports.apps.markNeedsReinstall({
        workspaceId: app.workspaceId,
        factoryId: app.factoryId,
        appId: app.install.appId,
      });
    } catch (markError) {
      ports.log.error(`The app of ${about} could not be marked as needing adding to Slack again.`, {
        factoryId: app.factoryId,
        err: markError,
      });
    }
    return answer;
  }

  async function said<T>(method: string, call: () => Promise<SlackAnswer<T>>): Promise<T | null> {
    const answer = await heard(method, call);
    return answer.ok ? answer.value : null;
  }

  /** Slack's error code, or `unavailable` when it did not answer. */
  const codeOf = (error: SlackError): string =>
    error.kind === 'refused' ? error.code : 'unavailable';

  /** `answer`, with Slack's refusal `harmless` read as done. */
  const unlessHarmless = (answer: SlackAnswer<null>, harmless: string): SlackAnswer<true> =>
    answer.ok || (answer.error.kind === 'refused' && answer.error.code === harmless)
      ? { ok: true, value: true }
      : answer;

  return {
    async post(message) {
      const posted = await said('chat.postMessage', () => ports.slack.postMessage(token, message));
      return posted !== null;
    },
    async whisper(message) {
      const posted = await said('chat.postEphemeral', () =>
        ports.slack.postEphemeral(token, message),
      );
      return posted !== null;
    },
    async react({ channel, ts, name }) {
      // Reacting twice is no failure: the reaction is there.
      const reacted = await said('reactions.add', async () =>
        unlessHarmless(
          await ports.slack.addReaction(token, { channel, timestamp: ts, name }),
          'already_reacted',
        ),
      );
      return reacted !== null;
    },
    async unreact({ channel, ts, name }) {
      // A reaction that is not there is gone already.
      const removed = await said('reactions.remove', async () =>
        unlessHarmless(
          await ports.slack.removeReaction(token, { channel, timestamp: ts, name }),
          'no_reaction',
        ),
      );
      return removed !== null;
    },
    async permalink({ channel, ts }) {
      const found = await said('chat.getPermalink', () =>
        ports.slack.getPermalink(token, { channel, messageTs: ts }),
      );
      return found?.permalink ?? null;
    },
    async thread({ channel, threadTs, before }) {
      const entries: SlackThreadEntry[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < THREAD_PAGES_MAX; page += 1) {
        const answer = await heard('conversations.replies', () =>
          ports.slack.threadReplies(token, {
            channel,
            ts: threadTs,
            latest: before,
            ...(cursor === undefined ? {} : { cursor }),
            limit: THREAD_PAGE_LIMIT,
          }),
        );
        if (!answer.ok) return { ok: false, code: codeOf(answer.error) };
        entries.push(...answer.value.messages);
        if (answer.value.nextCursor === null) return { ok: true, entries };
        cursor = answer.value.nextCursor;
      }
      return { ok: false, code: 'thread_too_long' };
    },
    async setStatus(status) {
      const answer = await heard('agents.sessions.setStatus', () =>
        ports.slack.setAgentStatus(token, status),
      );
      return answer.ok ? 'set' : { code: codeOf(answer.error) };
    },
  };
}
