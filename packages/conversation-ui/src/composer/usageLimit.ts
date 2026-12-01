/**
 * What the usage-limit banner says, as data and words (`UsageLimitBanner.tsx` draws it). The app
 * knows whether the conversation's harness stopped on its usage limit and when that resets (the
 * desktop asks the harness's own CLI, never the thread); the view only says it, counts down to it,
 * and hands the person's presses back.
 */

/** A conversation stopped on its harness's usage limit, as the app hands it to the composer. */
export interface ComposerUsageLimit {
  /**
   * When the limit resets (epoch ms), as the app learned it from the harness; null when it gave
   * no time. Nothing here guesses one: with none, nothing is offered that waits for it.
   */
  readonly resetsAt: number | null;
  /**
   * The conversation carries on by itself once the limit resets, when the app can do that:
   * whether the person asked for it, and the way to ask or take it back. Left out, not offered.
   */
  readonly resume?: ComposerUsageLimitChoice | undefined;
  /**
   * The session waits out of the person's way until the limit resets: whether it does now, and
   * the way to change that. Left out, not offered.
   */
  readonly snooze?: ComposerUsageLimitChoice | undefined;
}

/** One of the banner's choices: on or off, and the app's way to change it, which settles once done. */
export interface ComposerUsageLimitChoice {
  readonly on: boolean;
  /** Settles once the app has it; a refusal rejects, and its words are said under the banner. */
  readonly change: (on: boolean) => Promise<void>;
}

/** The banner's title, t3's. */
export const USAGE_LIMIT_TITLE = 'Usage limit reached';
/** What the banner says with no reset time: the harness gave none, and none is guessed. */
export const NO_RESET_TIME_WORDS = 'The CLI gave no reset time';

/** The choices' words, before and after each is chosen, as t3's chat words them. */
export const RESUME_AT_RESET = 'Resume at reset';
export const CANCEL_AUTO_RESUME = 'Cancel auto-resume';
export const SNOOZE_UNTIL_RESET = 'Snooze until reset';
export const WAKE_NOW = 'Wake now';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * How long until `at`, as a person says it: "in 2h 14m", "in 3d 4h", "in 14m"; under a minute,
 * "any moment now". It counts whole minutes left, so it changes as each one passes.
 */
export function untilWords(at: number, now: number): string {
  const left = at - now;
  if (left < MINUTE_MS) return 'any moment now';
  const minutes = Math.floor(left / MINUTE_MS);
  const days = Math.floor(minutes / (24 * 60));
  const hours = Math.floor((minutes % (24 * 60)) / 60);
  const rest = minutes % 60;
  if (days > 0) return hours > 0 ? `in ${days}d ${hours}h` : `in ${days}d`;
  if (hours > 0) return rest > 0 ? `in ${hours}h ${rest}m` : `in ${hours}h`;
  return `in ${rest}m`;
}

/** Whether two times fall on the same day of the page's calendar. */
function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/**
 * When `at` is, in the page's own words for a time: the clock alone today ("18:00", or "6:00 PM"),
 * the weekday within the week ahead ("Tue 18:00"), else the date ("Mar 12, 18:00").
 */
export function resetClockWords(at: number, now: number, locale?: string): string {
  const when = new Date(at);
  if (!Number.isFinite(when.getTime())) return '';
  const clock: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' };
  if (sameDay(when, new Date(now))) return new Intl.DateTimeFormat(locale, clock).format(when);
  const options: Intl.DateTimeFormatOptions =
    at - now < 6 * DAY_MS
      ? { weekday: 'short', ...clock }
      : { month: 'short', day: 'numeric', ...clock };
  return new Intl.DateTimeFormat(locale, options).format(when);
}

/**
 * The banner's line beside its title, and the sentence a screen reader is told. A known reset
 * says when, and how long until it; once the person chose to carry on there, the line says that
 * instead, in a person's words.
 */
export interface UsageLimitLine {
  /** What comes before the time ("Resets at"), or the whole line with no time known. */
  readonly lead: string;
  /** When it resets, in the page's words; null with no time known. */
  readonly clock: string | null;
  /** How long until then ("in 2h 14m"); null with no time known. */
  readonly until: string | null;
}

export function usageLimitLine(
  limit: ComposerUsageLimit,
  now: number,
  locale?: string,
): UsageLimitLine {
  if (limit.resetsAt === null) return { lead: NO_RESET_TIME_WORDS, clock: null, until: null };
  const clock = resetClockWords(limit.resetsAt, now, locale);
  const until = untilWords(limit.resetsAt, now);
  if (limit.resume?.on === true) return { lead: 'Picks up where it left off at', clock, until };
  if (limit.snooze?.on === true) return { lead: 'Snoozed until it resets at', clock, until };
  return { lead: 'Resets at', clock, until };
}

/**
 * What a screen reader is told as the banner comes, or its choice changes: never the countdown,
 * which would speak every minute.
 */
export function usageLimitAnnouncement(
  limit: ComposerUsageLimit,
  now: number,
  locale?: string,
): string {
  const { lead, clock } = usageLimitLine(limit, now, locale);
  return clock === null
    ? `${USAGE_LIMIT_TITLE}. ${lead}.`
    : `${USAGE_LIMIT_TITLE}. ${lead} ${clock}.`;
}

/**
 * When the countdown next reads differently (epoch ms): just past the next whole minute of what is
 * left, since a whole minute still reads as that minute (`untilWords` counts whole minutes left, and
 * "any moment now" only under one), and at the reset itself once under a minute. Null once the
 * reset has come, or with none.
 */
export function nextTick(resetsAt: number | null, now: number): number | null {
  if (resetsAt === null || resetsAt <= now) return null;
  const left = resetsAt - now;
  if (left < MINUTE_MS) return resetsAt;
  return now + (left % MINUTE_MS) + 1;
}
