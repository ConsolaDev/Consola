/**
 * When something was said, as a person reads it: the time alone today ("09:41"), its day too
 * otherwise, and the year only when it is another one. In the person's own locale and time zone.
 */

import { useMemo, useState } from 'react';

export interface SaidAt {
  /** The short time, drawn. */
  readonly label: string;
  /** The whole date and time, its tooltip. */
  readonly full: string;
  /** For the `<time>` element. */
  readonly iso: string;
}

const sameDay = (one: Date, other: Date) =>
  one.getFullYear() === other.getFullYear() &&
  one.getMonth() === other.getMonth() &&
  one.getDate() === other.getDate();

const CLOCK: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const DAY: Intl.DateTimeFormatOptions = {
  ...CLOCK,
  weekday: 'short',
  day: 'numeric',
  month: 'short',
};

/** How a time is said: a formatter costs far more to make than to use, so each is made once. */
const STYLES = {
  clock: CLOCK,
  day: DAY,
  year: { ...DAY, year: 'numeric' },
  full: { dateStyle: 'full', timeStyle: 'short' },
} satisfies Record<string, Intl.DateTimeFormatOptions>;
const formatters = new Map<string, Intl.DateTimeFormat>();

function format(style: keyof typeof STYLES, date: Date, locale: string | undefined): string {
  const key = `${style} ${locale ?? ''}`;
  const formatter = formatters.get(key) ?? new Intl.DateTimeFormat(locale, STYLES[style]);
  formatters.set(key, formatter);
  return formatter.format(date);
}

/** How `at` reads, as of when the view that says it was first drawn. */
export function useSaidAt(at: number | null | undefined): SaidAt | null {
  const [drawnAt] = useState(() => Date.now());
  return useMemo(() => (at == null ? null : saidAt(at, drawnAt)), [at, drawnAt]);
}

/** How `at` reads at `now`, or null for a time that is none. */
export function saidAt(at: number, now: number, locale?: string): SaidAt | null {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const today = new Date(now);
  const style = sameDay(date, today)
    ? 'clock'
    : date.getFullYear() === today.getFullYear()
      ? 'day'
      : 'year';
  return {
    label: format(style, date, locale),
    full: format('full', date, locale),
    iso: date.toISOString(),
  };
}
