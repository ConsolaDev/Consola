/*
 * A skill's, a command's or a subagent's Markdown file, read as leniently as Claude Code reads it:
 * any key is taken, and frontmatter that is not YAML is read line by line. Internal.
 */
import { isMap, isScalar, LineCounter, parseDocument } from 'yaml';
import { splitFrontmatter } from '../frontmatter';
import { documentValue } from '../yamlValue';
import { FRONTMATTER_CHARS_MAX, FRONTMATTER_TOTAL_MAX } from './limits';
import { descriptionOf, isRecord, own, plainValue } from './text';
import type { JsonRecord } from './text';

export type Markdown = {
  /** The frontmatter's keys, or none. */
  data: JsonRecord;
  body: string;
  /** Why the frontmatter was not read as written. */
  problem?: string;
};

/** How much frontmatter may still be read as YAML. */
export type YamlBudget = { left: number };

/** A fence line with spaces after it, which Claude Code takes as a fence. */
const loosened = (text: string): string =>
  text.replace(/^(\uFEFF?---)[ \t]+(?=\r?\n)/, '$1').replace(/(\n---)[ \t]+(?=\r?\n|$)/, '$1');

const KEY_LINE = /^([A-Za-z_][A-Za-z0-9_-]{0,63})[ \t]*:(?:[ \t]+(.*))?$/;
/** A whole value in quotes, with nothing after it but a comment. */
const IN_QUOTES = /^(?:"([^"]*)"|'([^']*)')[ \t]*(?:#.*)?$/;

/** A value as its line writes it: out of its quotes, or with no comment after it. */
function plainScalar(written: string): string {
  const value = written.trim();
  const found = IN_QUOTES.exec(value);
  if (found) return found[1] ?? found[2] ?? '';
  const comment = value.startsWith('#') ? 0 : value.search(/[ \t]#/);
  return comment === -1 ? value : value.slice(0, comment).trimEnd();
}

/** `key: value` by line, for frontmatter that is not YAML: a value goes on over its indented lines. */
function readLines(yaml: string): JsonRecord {
  const values = new Map<string, string | null>();
  let key: string | undefined;
  for (const line of yaml.split(/\r?\n/)) {
    const found = KEY_LINE.exec(line);
    if (found) {
      [, key] = found;
      const value = plainScalar(found[2] ?? '');
      // A key written twice says nothing: which one is meant is not known.
      values.set(key, values.has(key) ? null : /^[|>][+-]?$/.test(value) ? '' : value);
    } else if (key !== undefined && /^[ \t]/.test(line)) {
      const value = values.get(key);
      if (typeof value === 'string') values.set(key, `${value} ${line.trim()}`.trim());
    }
  }
  const data: JsonRecord = {};
  for (const [name, value] of values) if (name !== '__proto__') data[name] = value;
  return data;
}

type YamlRead = { data: JsonRecord; repeats: boolean } | { line: number | undefined };

function readYaml(yaml: string, firstLine: number, budget: YamlBudget): YamlRead {
  if (yaml.length > FRONTMATTER_CHARS_MAX || yaml.length > budget.left) return { line: undefined };
  budget.left -= yaml.length;
  try {
    const lines = new LineCounter();
    const doc = parseDocument(yaml, {
      lineCounter: lines,
      prettyErrors: false,
      logLevel: 'silent',
      // Comparing every key with every other takes far too long over a hostile file's keys.
      uniqueKeys: false,
    });
    const [error] = doc.errors;
    if (error !== undefined) return { line: firstLine - 1 + lines.linePos(error.pos[0]).line };
    const read = documentValue(doc);
    const data = read.ok ? plainValue(read.value ?? {}) : undefined;
    if (!isRecord(data)) return { line: firstLine };
    let repeats = false;
    const seen = new Set<string>();
    for (const pair of isMap(doc.contents) ? doc.contents.items : []) {
      const key = String(isScalar(pair.key) ? pair.key.value : pair.key);
      if (seen.has(key)) {
        // Which of the two is meant is not known.
        data[key] = null;
        repeats = true;
      }
      seen.add(key);
    }
    return { data, repeats };
  } catch {
    // YAML nested deeper than its reader can follow.
    return { line: undefined };
  }
}

export function readMarkdown(
  text: string,
  budget: YamlBudget = { left: FRONTMATTER_TOTAL_MAX },
): Markdown {
  const split = splitFrontmatter(loosened(text));
  if (split.kind === 'none') {
    const late = /^\s{1,200}---[ \t]*\r?\n/.test(split.body.slice(0, 300));
    return late
      ? { data: {}, body: split.body, problem: 'Its frontmatter is not on its first line.' }
      : { data: {}, body: split.body };
  }
  if (split.kind === 'unclosed') {
    return { data: {}, body: text, problem: 'Its frontmatter never ends (a line of `---`).' };
  }
  const read = readYaml(split.yaml, split.firstLine, budget);
  if ('data' in read) {
    return read.repeats
      ? { data: read.data, body: split.body, problem: 'Its frontmatter writes one key twice.' }
      : { data: read.data, body: split.body };
  }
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

const NO = new Set(['false', 'no', 'off', 'n', '0']);

const isNo = (value: unknown): boolean =>
  (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') &&
  NO.has(String(value).trim().toLowerCase());

/**
 * Whether only a person may run it (`disable-model-invocation`). Unless the file says no in a way
 * that can be read, a yes: what cannot be read is never offered to an agent. A file that was read
 * as written and says nothing is for both.
 */
export function isPersonOnly(file: Markdown): boolean {
  const said = own(file.data, 'disable-model-invocation');
  const saysNothing = said === undefined || said === null || said === '';
  if (saysNothing) return file.problem !== undefined;
  return !isNo(said);
}
