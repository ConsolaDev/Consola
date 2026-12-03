import type { PluginFailure, PluginReading } from './plugins';

/**
 * Reading a plugin as someone opens it (CON-268). A drawer or an install dialog asks for it to be
 * read; the server answers how that stands, and nothing goes on there without a page asking again.
 * This is when a page asks again and when it stops, and what it shows meanwhile.
 */

/** How long a page waits to ask again about a plugin that is being read. */
export const READING_AGAIN_MS = 2000;
/** The same, once it has been asked about for a while: something is slow, so it is asked less. */
export const READING_SLOW_MS = 10_000;
/** How many times it is asked quickly: each ask waits on the server for some seconds itself. */
export const READING_ASKS_QUICK = 15;
/** How long it waits for a limit nobody said the end of. */
export const WAITING_AGAIN_MS = 30_000;
/** How often a preview that does not follow a reading is asked for again: for half a minute in all. */
const PREVIEW_ASKS = 4;
/** A little past the time given, so the server's clock has passed it too. */
const PAST_RESUMES_MS = 1000;
/** A timer holds at most about 24 days; a page open for so long asks sooner, which costs nothing. */
const ASK_LATEST_MS = 60 * 60_000;

/**
 * How long until a page asks about a plugin again, in milliseconds, or null when there is nothing
 * left to ask: it was read, it can't be, or GitHub did not answer, which the person tries again.
 * `asks` is how many times this page asked before.
 */
export function askAgainIn(reading: PluginReading, asks: number, now: Date): number | null {
  switch (reading.state) {
    case 'ready':
    case 'refused':
    case 'failed':
      return null;
    case 'reading':
      return asks < READING_ASKS_QUICK ? READING_AGAIN_MS : READING_SLOW_MS;
    case 'waiting': {
      const wait = msUntil(reading.resumesAt, now);
      return wait === null ? WAITING_AGAIN_MS : Math.min(wait + PAST_RESUMES_MS, ASK_LATEST_MS);
    }
  }
}

/**
 * A plugin that the server says is ready, whose preview it then says is not read: how long until both
 * are asked for again, or null once that was enough. `times` is how often it happened in a row. It
 * settles in a moment when the plugin only moved between the two; if it does not, the person is told.
 */
export function previewAgainIn(times: number): number | null {
  return times < PREVIEW_ASKS ? READING_AGAIN_MS * 2 ** times : null;
}

/** How long until a time, or null for none, one that has passed and one that cannot be read. */
function msUntil(at: string | null, now: Date): number | null {
  if (at === null) return null;
  const wait = new Date(at).getTime() - now.getTime();
  return Number.isNaN(wait) || wait <= 0 ? null : wait;
}

/** What a page shows of a plugin it opened, `held` once it was read. */
export type OpenedPlugin<Held = unknown> =
  /** Being read, or not asked yet. */
  | { kind: 'reading' }
  /** A limit holds it back; it goes on by itself while the page is open. */
  | { kind: 'waiting'; resumesAt: string | null }
  /** GitHub did not answer. */
  | { kind: 'unread' }
  | { kind: 'refused'; problem: string | null }
  | { kind: 'loaded'; held: Held }
  | { kind: 'failed'; failure: PluginFailure };

/** What a page shows for an answer that is not `ready`, whose preview it goes on to read. */
export function openedOf(reading: PluginReading): OpenedPlugin<never> | null {
  switch (reading.state) {
    case 'ready':
      return null;
    case 'refused':
      return { kind: 'refused', problem: reading.problem };
    case 'reading':
      return { kind: 'reading' };
    case 'waiting':
      return { kind: 'waiting', resumesAt: reading.resumesAt };
    case 'failed':
      return { kind: 'unread' };
  }
}

/** Whether it is still on its way, so the page goes on asking. */
export function isOnItsWay(opened: OpenedPlugin): boolean {
  return opened.kind === 'reading' || opened.kind === 'waiting';
}
