import { describe, expect, it } from 'vite-plus/test';

import {
  endRunMatching,
  splitQualifiedMcpToolName,
  trimEndMatching,
  trimMatching,
  trimStartMatching,
  withoutLastWord,
} from './textScan.ts';
import { expectQuick, LONG } from '../testing/quick.ts';

/** Every string of up to `maxLength` of `alphabet`'s pieces, each once. */
function* allStrings(alphabet: readonly string[], maxLength: number): Generator<string> {
  const seen = new Set<string>();
  let level = [''];
  yield '';
  for (let length = 1; length <= maxLength; length += 1) {
    const next: string[] = [];
    for (const shorter of level) {
      for (const piece of alphabet) {
        const value = shorter + piece;
        next.push(value);
        if (!seen.has(value)) {
          seen.add(value);
          yield value;
        }
      }
    }
    level = next;
  }
}

describe('the trims', () => {
  it('answer as the expressions they stand for, on every short string', () => {
    const differ: string[] = [];
    for (const value of allStrings(['.', '/', '-', '_', '"', ' ', '\n', 'a'], 5)) {
      if (
        trimEndMatching(value, /\./) !== value.replaceAll(/[.]+$/g, '') ||
        trimEndMatching(value, /[./_-]/) !== value.replaceAll(/[./_-]+$/g, '') ||
        trimStartMatching(value, /\//) !== value.replace(/^\/+/, '') ||
        trimMatching(value, /"/) !== value.replaceAll(/^"+|"+$/g, '') ||
        trimMatching(value, /[./\s_-]/) !== value.replaceAll(/^[./\s_-]+|[./\s_-]+$/g, '') ||
        endRunMatching(value, /[./]/u) !== (/[./]+$/u.exec(value)?.[0] ?? '')
      ) {
        differ.push(value);
      }
    }
    expect(differ).toEqual([]);
  });

  it('keep a character outside the class, a surrogate pair included', () => {
    expect(trimEndMatching('v1.2...', /\./)).toBe('v1.2');
    expect(trimMatching(String.raw`""C:\Program Files""`, /"/)).toBe(String.raw`C:\Program Files`);
    expect(endRunMatching('https://example.test/a).', /[),.;!?]/u)).toBe(').');
    expect(endRunMatching('emoji 😀!', /[),.;!?]/u)).toBe('!');
    expect(trimEndMatching('...', /\./)).toBe('');
  });

  it('take time in proportion to a long run that does not reach the end', () => {
    const run = '.'.repeat(LONG);
    expectQuick(() => expect(trimEndMatching(`${run}x`, /\./)).toBe(`${run}x`));
    expectQuick(() => expect(trimMatching(`x${'"'.repeat(LONG)}x`, /"/)).toHaveLength(LONG + 2));
    expectQuick(() => expect(endRunMatching(`a${'!'.repeat(LONG)}x`, /[!]/u)).toBe(''));
  });
});

describe('withoutLastWord', () => {
  it('answers as `\\s+(?:…)\\s*$` does, case folding included', () => {
    const alphabet = [
      ' ',
      '\t',
      '\n',
      '\u00a0',
      'complete',
      'completed',
      'COMPLETE',
      'Started',
      'ſtarted',
      'x',
    ];
    const differ: string[] = [];
    for (const value of allStrings(alphabet, 4)) {
      if (
        withoutLastWord(value, /^(?:complete|completed)$/i) !==
          value.replace(/\s+(?:complete|completed)\s*$/i, '') ||
        withoutLastWord(value, /^(?:complete|completed|started)$/iu) !==
          value.replace(/\s+(?:complete|completed|started)\s*$/iu, '')
      ) {
        differ.push(value);
      }
    }
    expect(differ).toEqual([]);
  });

  it('drops the word and the white space around it, and nothing else', () => {
    const word = /^(?:complete|completed)$/i;
    expect(withoutLastWord('Read file  Completed \n', word)).toBe('Read file');
    expect(withoutLastWord('completed', word)).toBe('completed');
    expect(withoutLastWord('Read incomplete', word)).toBe('Read incomplete');
    expect(withoutLastWord('Read file', word)).toBe('Read file');
  });

  it('takes time in proportion to a long run of white space', () => {
    const word = /^(?:complete|completed)$/i;
    const value = `${'\t'.repeat(LONG)}x`;
    expectQuick(() => expect(withoutLastWord(value, word)).toBe(value));
  });
});

describe('splitQualifiedMcpToolName', () => {
  it('answers as `^mcp__(.+?)__(.+)$` does, on every short name', () => {
    const differ: string[] = [];
    for (const tail of allStrings(['_', 'a', 'B', '\n', ' '], 6)) {
      for (const name of [`mcp__${tail}`, `MCP__${tail}`, tail]) {
        const match = /^mcp__(.+?)__(.+)$/i.exec(name);
        const split = splitQualifiedMcpToolName(name);
        if (split?.server !== match?.[1] || split?.tool !== match?.[2]) differ.push(name);
      }
    }
    expect(differ).toEqual([]);
  });

  it('splits at the first `__` after the server name', () => {
    expect(splitQualifiedMcpToolName('mcp__catalog_portal__list__items')).toEqual({
      server: 'catalog_portal',
      tool: 'list__items',
    });
    expect(splitQualifiedMcpToolName('mcp__t3-code__t3_thread_send')).toEqual({
      server: 't3-code',
      tool: 't3_thread_send',
    });
    expect(splitQualifiedMcpToolName('mcp____tool')).toBeUndefined();
    expect(splitQualifiedMcpToolName('mcp__server__')).toBeUndefined();
  });

  it('takes time in proportion to a long name that does not split', () => {
    const name = `mcp__a__${'a__a'.repeat(LONG)}\n`;
    expectQuick(() => expect(splitQualifiedMcpToolName(name)).toBeUndefined());
  });
});
