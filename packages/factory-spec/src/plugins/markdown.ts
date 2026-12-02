/*
 * A skill's, a command's or a subagent's Markdown file, read as leniently as Claude Code reads it:
 * any key is taken, and frontmatter that is not YAML is read line by line. Internal.
 */
import { readFrontmatter, splitFrontmatter } from '../frontmatter';
import { FRONTMATTER_CHARS_MAX } from './limits';
import { descriptionOf, isRecord, own, plainValue } from './text';
import type { JsonRecord } from './text';

export type Markdown = {
  /** The frontmatter's keys, or none. */
  data: JsonRecord;
  body: string;
  /** Why the frontmatter was not read as written. */
  problem?: string;
};

/** A fence line with spaces after it, which Claude Code takes as a fence. */
const loosened = (text: string): string =>
  text.replace(/^(﻿?---)[ \t]+(?=\r?\n)/, '$1').replace(/(\n---)[ \t]+(?=\r?\n|$)/, '$1');

const KEY_LINE = /^([A-Za-z_][A-Za-z0-9_-]{0,63})[ \t]*:(?:[ \t]+(.*))?$/;

function unquoted(value: string): string {
  const quote = value[0];
  return value.length > 1 && (quote === '"' || quote === "'") && value.endsWith(quote)
    ? value.slice(1, -1)
    : value;
}

/** `key: value` by line, for frontmatter that is not YAML: a value goes on over its indented lines. */
function readLines(yaml: string): JsonRecord {
  const data: JsonRecord = {};
  let key: string | undefined;
  for (const line of yaml.split(/\r?\n/)) {
    const found = KEY_LINE.exec(line);
    if (found) {
      key = found[1] in data || found[1] === '__proto__' ? undefined : found[1];
      const value = (found[2] ?? '').trim();
      if (key !== undefined) data[key] = /^[|>][+-]?$/.test(value) ? '' : unquoted(value);
    } else if (key !== undefined && /^[ \t]/.test(line)) {
      data[key] = `${String(data[key])} ${line.trim()}`.trim();
    }
  }
  return data;
}

function readYaml(
  yaml: string,
  firstLine: number,
): { data: JsonRecord } | { line: number | undefined } {
  if (yaml.length > FRONTMATTER_CHARS_MAX) return { line: undefined };
  try {
    const read = readFrontmatter(yaml, firstLine);
    if (!read.ok) return { line: read.errors[0]?.line };
    const value = plainValue(read.value ?? {});
    return isRecord(value) ? { data: value } : { line: firstLine };
  } catch {
    // YAML nested deeper than its reader can follow.
    return { line: undefined };
  }
}

export function readMarkdown(text: string): Markdown {
  const split = splitFrontmatter(loosened(text));
  if (split.kind === 'none') return { data: {}, body: split.body };
  if (split.kind === 'unclosed') {
    return { data: {}, body: text, problem: 'Its frontmatter never ends (a line of `---`).' };
  }
  const read = readYaml(split.yaml, split.firstLine);
  if ('data' in read) return { data: read.data, body: split.body };
  const where = read.line === undefined ? '' : ` (line ${read.line})`;
  return {
    data: readLines(split.yaml.slice(0, FRONTMATTER_CHARS_MAX)),
    body: split.body,
    problem: `Its frontmatter is not YAML Consola can read${where}, so it was read line by line.`,
  };
}

/** Its `description`, or the first line of its text, as Claude Code takes it. */
export function describedBy(file: Markdown): string {
  const given = descriptionOf(own(file.data, 'description'));
  if (given !== undefined) return given;
  for (const line of file.body.split('\n', 200)) {
    const words = line.trim().replace(/^#{1,6}[ \t]+/, '');
    if (words !== '' && words !== '---') return descriptionOf(words) ?? '';
  }
  return '';
}

/** A yes as Claude Code's frontmatter writes it. */
export const isYes = (value: unknown): boolean =>
  value === true ||
  value === 1 ||
  (typeof value === 'string' && ['true', 'yes', 'on', '1'].includes(value.trim().toLowerCase()));
