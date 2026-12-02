/*
 * Requests from the web: a person starts a session with a factory (from its New session page) by
 * writing its first message, and the factory's orchestrator takes it, as it takes a request from
 * Slack. The session and its run are the person's alone. These are the rules the app keeps about
 * the message.
 */

/** The longest first message a person may send a factory from the web app, in characters. */
export const WEB_REQUEST_TEXT_MAX = 20_000;

export const REQUEST_TEXT_PROBLEMS = ['empty', 'too_long', 'invalid'] as const;

/**
 * Why a first message is refused: nothing but blanks (`empty`), past `WEB_REQUEST_TEXT_MAX`
 * characters once trimmed (`too_long`), or holding what no database text can (`invalid`: a NUL,
 * or a lone surrogate).
 */
export type RequestTextProblem = (typeof REQUEST_TEXT_PROBLEMS)[number];

/** A UTF-16 surrogate with no partner, which no UTF-8 text can hold. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * A first message as the app takes it: trimmed, something left, at most `WEB_REQUEST_TEXT_MAX`
 * characters (counted as a person counts them, by code point), and no NUL or lone surrogate. Its
 * lines and their words are the person's, kept as written. Never throws.
 */
export function checkRequestText(
  text: string,
): { ok: true; value: string } | { ok: false; problem: RequestTextProblem } {
  if (text.includes('\u0000') || LONE_SURROGATE.test(text)) {
    return { ok: false, problem: 'invalid' };
  }
  const value = text.trim();
  if (value === '') return { ok: false, problem: 'empty' };
  if ([...value].length > WEB_REQUEST_TEXT_MAX) return { ok: false, problem: 'too_long' };
  return { ok: true, value };
}
