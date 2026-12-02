/*
 * Text that someone else wrote, made safe to keep and to show: no NUL, no half of a character, no
 * character that hides or reorders what is around it, and never longer than its cap. Internal.
 */
import { redacted } from './credentials';
import {
  DESCRIPTION_CHARS_MAX,
  JSON_DEPTH_MAX,
  LINE_CHARS_MAX,
  MARKETPLACE_TEXT_MAX,
  NAME_CHARS_MAX,
  PROBLEMS_MAX,
  VALUE_CHARS_MAX,
} from './limits';
import type { PluginProblem } from './types';

export type JsonRecord = Record<string, unknown>;

export const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The record's own value for a key: never one it inherits (`constructor`). */
export const own = (record: JsonRecord, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

/** A key is set when it is there with a value: `null` sets nothing. */
export const isSet = (record: JsonRecord, key: string): boolean => {
  const value = own(record, key);
  return value !== undefined && value !== null;
};

/** A name every object answers to (`constructor`, `__proto__`), which is no key to keep things by. */
export const isObjectMember = (name: string): boolean =>
  name === 'prototype' || name in Object.prototype;

/** A whole pair of surrogates, or half of one. */
const SURROGATES = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;

/** The text as a database and a UTF-8 encoder take it: no NUL, and a half of a pair is U+FFFD. */
export const wellFormed = (text: string): string =>
  text.replace(/\0/g, '').replace(SURROGATES, (found) => (found.length === 2 ? found : '�'));

/** Controls, and the characters that hide or reorder text (zero width, bidirectional marks, tags). */
const INVISIBLE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F­؜᠎​-‏‪-‮⁠-⁯﻿￹-￻]|\uDB40[\uDC00-\uDC7F]/g;

/** At most `max` characters, the last one `…` when there were more. Never half of a pair. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = max - 1;
  const last = text.charCodeAt(end - 1);
  return `${text.slice(0, last >= 0xd8_00 && last <= 0xdb_ff ? end - 1 : end)}…`;
}

/** The text on one line, visible and cut. */
export const oneLine = (text: string, max: number = LINE_CHARS_MAX): string =>
  // Cut first too, so the work below is bounded whatever the text's length.
  cut(
    wellFormed(text.slice(0, max * 4))
      .replace(INVISIBLE, '')
      .replace(/\s+/g, ' ')
      .trim(),
    max,
  );

/** The text over its lines, visible. At most `max` characters of it are read. */
export const visibleText = (text: string, max: number): string =>
  wellFormed(text.slice(0, max)).replace(/\r\n?/g, '\n').replace(INVISIBLE, '').trim();

/**
 * A value's text on one line, or undefined when it is no text or longer than one Consola keeps. Never
 * cut, so a check on it is a check on the whole of what was written.
 */
export const wholeLine = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= VALUE_CHARS_MAX
    ? oneLine(value, VALUE_CHARS_MAX)
    : undefined;

/** A value's text on one line, or undefined when it is no text or an empty one. */
export function lineOf(value: unknown, max: number = LINE_CHARS_MAX): string | undefined {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value !== 'string') return undefined;
  return oneLine(value, max) || undefined;
}

export const descriptionOf = (value: unknown): string | undefined =>
  lineOf(value, DESCRIPTION_CHARS_MAX);

/** What someone wrote, quoted inside a problem: never a credential it holds. */
export const quoted = (value: unknown): string =>
  `\`${
    typeof value === 'string'
      ? cut(redacted(oneLine(value, 320)).text, 80).replace(/`/g, "'")
      : typeof value
  }\``;

/** A plugin's or a marketplace's name: one that is safe in an address and as a folder. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
export const BAD_NAME =
  'a name is letters, digits, `.`, `_` and `-`, starts with a letter or a digit, and has at most 100 characters';

export const nameOf = (value: unknown): string | undefined =>
  typeof value === 'string' &&
  value.length <= NAME_CHARS_MAX &&
  NAME.test(value) &&
  !value.includes('..') &&
  !isObjectMember(value)
    ? value
    : undefined;

/** A component's name, which may hold spaces and other letters, or undefined when it is none. */
export function labelOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const label = oneLine(value, NAME_CHARS_MAX + 1);
  if (label === '' || label.length > NAME_CHARS_MAX || isObjectMember(label)) return undefined;
  return label;
}

/** How names are compared, so two that one filesystem would take for the same are found. */
export const foldName = (name: string): string => name.normalize('NFC').toLowerCase();

/** Problems in the order found, each once, and no more than the cap. */
export class Problems {
  private readonly found: PluginProblem[] = [];
  private readonly seen = new Set<string>();
  /** How many came past the cap. They are counted and not kept. */
  private more = 0;

  add(path: string, message: string): void {
    const key = JSON.stringify([path, message]);
    if (this.seen.has(key)) return;
    if (this.found.length === PROBLEMS_MAX) {
      this.more += 1;
      return;
    }
    this.seen.add(key);
    this.found.push({ path, message });
  }

  list(): PluginProblem[] {
    if (this.more === 0) return [...this.found];
    return [...this.found, { path: '', message: `There are ${this.more} more problems.` }];
  }
}

/** The line a JSON error names, when it says where. Its words are never used: they quote the text. */
function jsonErrorLine(text: string, error: unknown): string {
  const at = error instanceof Error ? /position (\d+)/.exec(error.message) : null;
  if (!at) return '';
  return ` (line ${text.slice(0, Number(at[1])).split('\n').length})`;
}

/**
 * A parsed value with its strings well formed and its keys safe: `__proto__` is left out, and so is
 * anything nested past the cap. Copies, so nothing it returns is shared with what came in.
 */
export function plainValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return wellFormed(value);
  if (typeof value !== 'object' || value === null) return value;
  if (depth >= JSON_DEPTH_MAX) return null;
  if (Array.isArray(value)) return value.map((item) => plainValue(item, depth + 1));
  const plain: JsonRecord = {};
  for (const [key, item] of Object.entries(value)) {
    const name = wellFormed(key);
    if (name !== '__proto__') plain[name] = plainValue(item, depth + 1);
  }
  return plain;
}

/** A JSON file's value, or why there is none. */
export function readJson(
  text: string,
): { ok: true; value: unknown } | { ok: false; message: string } {
  if (text.length > MARKETPLACE_TEXT_MAX) {
    return { ok: false, message: 'It is larger than the 2 MB Consola reads.' };
  }
  const source = text.startsWith('﻿') ? text.slice(1) : text;
  try {
    const value: unknown = JSON.parse(source);
    return { ok: true, value: plainValue(value) };
  } catch (error) {
    return { ok: false, message: `It is not valid JSON${jsonErrorLine(source, error)}.` };
  }
}

/** A JSON file that holds an object, or why there is none. */
export function readJsonObject(
  text: string,
): { ok: true; value: JsonRecord } | { ok: false; message: string } {
  const read = readJson(text);
  if (!read.ok) return read;
  if (!isRecord(read.value)) return { ok: false, message: 'It holds no JSON object (`{ … }`).' };
  return { ok: true, value: read.value };
}
