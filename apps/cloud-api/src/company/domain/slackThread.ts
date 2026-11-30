// The Slack thread a request is made in, as its run is told of it: what was said there before the
// request's own message, so a request such as "summarize this thread" knows what the thread holds.
// Consola reads it from Slack (`conversations.replies`) and hands it to factory-spec's
// `planSlackRequest`, which fences it as untrusted context.

import type { SlackThread } from '@consola/factory-spec';
import { isAside } from './slackEvents.js';

/** One message of a thread, as Slack's `conversations.replies` gives it. Text from outside. */
export type SlackThreadEntry = {
  /** Its timestamp, its id in the channel. */
  readonly ts: string;
  /** Who wrote it: their Slack user id, or null for an app that posts as no user. */
  readonly userId: string | null;
  /** Slack's `subtype`, or null for a plain message. */
  readonly subtype: string | null;
  readonly text: string;
};

/** The most messages of a thread a run is told of: the newest. */
export const SLACK_THREAD_MESSAGES_MAX = 100;

/** The most characters of a thread's messages a run is told of: the newest, whole where they fit. */
export const SLACK_THREAD_TEXT_MAX = 20_000;

/** How a message cut to fit ends. */
const CUT = '…';

/**
 * The kinds of message that say something, which the thread keeps: plain ones, an app's, one sent
 * to the channel too, a file shared with a comment, a `/me`. The rest (joins, topic changes…) go.
 */
const SAYS_SOMETHING: ReadonlySet<string | null> = new Set([
  null,
  'bot_message',
  'thread_broadcast',
  'file_share',
  'me_message',
]);

/** A timestamp's seconds and the digits after its dot, to compare two exactly. */
function partsOf(ts: string): [bigint, string] {
  const [seconds = '0', fraction = ''] = ts.split('.');
  return [BigInt(seconds), fraction.padEnd(12, '0')];
}

/** Whether timestamp `a` comes before `b`. */
export function tsBefore(a: string, b: string): boolean {
  const [aSeconds, aFraction] = partsOf(a);
  const [bSeconds, bFraction] = partsOf(b);
  return aSeconds === bSeconds ? aFraction < bFraction : aSeconds < bSeconds;
}

/** When a message was written, as an ISO 8601 time, from its timestamp (whole milliseconds). */
export function tsTime(ts: string): string {
  const [seconds, fraction] = partsOf(ts);
  return new Date(Number(seconds) * 1000 + Number(fraction.slice(0, 3))).toISOString();
}

/** `text` cut to `max` characters, at whole characters, ending `…` when it is cut. */
function cut(text: string, max: number): string {
  const characters = [...text];
  if (characters.length <= max) return text;
  return `${characters.slice(0, Math.max(0, max - 1)).join('')}${CUT}`;
}

/**
 * What a run is told of the thread a message was written in: the messages before it (`before`,
 * its own timestamp, which is left out), oldest first, each with who wrote it, marked when the
 * factory's bot did (`botUserId`), and when. Only messages that say something are kept: none
 * empty, no aside (`isAside`), no join or other notice. Of those, the newest
 * `SLACK_THREAD_MESSAGES_MAX`, whole while their text fits `SLACK_THREAD_TEXT_MAX` (the newest
 * one cut to it, should it alone not), and how many earlier ones were left out.
 */
export function slackThreadOf(
  entries: readonly SlackThreadEntry[],
  context: { botUserId: string; before: string },
): SlackThread {
  const said = entries
    .filter(
      (entry) =>
        tsBefore(entry.ts, context.before) &&
        SAYS_SOMETHING.has(entry.subtype) &&
        entry.text.trim() !== '' &&
        !isAside(entry.text),
    )
    .toSorted((a, b) => (tsBefore(a.ts, b.ts) ? -1 : tsBefore(b.ts, a.ts) ? 1 : 0));

  const kept: Array<{ entry: SlackThreadEntry; text: string }> = [];
  let room = SLACK_THREAD_TEXT_MAX;
  for (let index = said.length - 1; index >= 0; index -= 1) {
    const entry = said[index];
    if (entry === undefined || kept.length >= SLACK_THREAD_MESSAGES_MAX) break;
    const size = [...entry.text].length;
    if (size > room) {
      // The newest message alone is longer than the room: it is cut to fit, and nothing older.
      if (kept.length === 0) kept.push({ entry, text: cut(entry.text, room) });
      break;
    }
    kept.push({ entry, text: entry.text });
    room -= size;
  }
  kept.reverse();
  return {
    messages: kept.map(({ entry, text }) => ({
      author: entry.userId,
      fromBot: entry.userId !== null && entry.userId === context.botUserId,
      at: tsTime(entry.ts),
      text,
    })),
    leftOut: said.length - kept.length,
  };
}
