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
  const day: Intl.DateTimeFormatOptions = sameDay(date, today)
    ? {}
    : {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        ...(date.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
      };
  return {
    label: new Intl.DateTimeFormat(locale, { ...day, ...CLOCK }).format(date),
    full: new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeStyle: 'short' }).format(date),
    iso: date.toISOString(),
  };
}
