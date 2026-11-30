import {
  trimEndMatching,
  trimMatching,
  trimStartMatching,
} from '@consola/harness-core/shared/textScan';
import { describe, expect, it } from 'vite-plus/test';

import { encodeEdgeWhitespace } from './codexFileCitations.ts';
import { fileBasename, normalizeProjectPathForComparison } from './path.ts';

/**
 * The orchestration trims a run at the end (or at both ends) of a path, a URL or a line with
 * harness-core's scans, where t3's code used `/[…]+$/` and `/^[…]+|[…]+$/g`, which take time in
 * the square of a long run that does not reach the end (CodeQL's js/polynomial-redos). Each pair
 * is a class the orchestration hands a scan and the expression it replaced.
 */
const TRIMMED_AT_THE_END: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/\//, /\/+$/g],
  [/\//u, /\/+$/u],
  [/[\\/]/, /[\\/]+$/g],
  [/[/\\]/, /[/\\]+$/],
  [/-/, /-+$/],
  [/,/, /,+$/],
  [/\n/, /\n+$/],
  [/\0/, /\0+$/],
  [/\./, /[.]+$/g],
  [/[\r\n]/u, /[\r\n]+$/u],
  [/[!"'*,.:;?_~]/, /[!"'*,.:;?_~]+$/],
];

const TRIMMED_AT_BOTH_ENDS: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/-/, /^-+|-+$/g],
  [/[\\/]/, /^[\\/]+|[\\/]+$/g],
  [/"/, /^"+|"+$/g],
];

const ALPHABET = ['/', '\\', '-', ',', '.', '"', '!', '\n', '\r', '\0', ' ', '\t', 'a'];

/** Every string of up to `maxLength` of `alphabet`'s characters. */
function* allStrings(alphabet: readonly string[], maxLength: number): Generator<string> {
  let level = [''];
  yield '';
  for (let length = 1; length <= maxLength; length += 1) {
    const next: string[] = [];
    for (const shorter of level) {
      for (const char of alphabet) {
        next.push(shorter + char);
        yield shorter + char;
      }
    }
    level = next;
  }
}

/** Runs `run` and expects it done within a second, which a scan in the square of 100k is not. */
function expectQuick(run: () => void): void {
  const start = process.hrtime.bigint();
  run();
  expect(Number(process.hrtime.bigint() - start) / 1e6).toBeLessThan(1000);
}

describe('the trims the orchestration hands harness-core', () => {
  it('answer as the expressions they replaced, on every short string', () => {
    const differ: string[] = [];
    for (const value of allStrings(ALPHABET, 4)) {
      for (const [charClass, expression] of TRIMMED_AT_THE_END) {
        // `replace`, not `replaceAll`: a pair keeps its expression's flags, `g` or not.
        if (trimEndMatching(value, charClass) !== value.replace(expression, '')) {
          differ.push(`${String(expression)} ${JSON.stringify(value)}`);
        }
      }
      for (const [charClass, expression] of TRIMMED_AT_BOTH_ENDS) {
        if (trimMatching(value, charClass) !== value.replaceAll(expression, '')) {
          differ.push(`${String(expression)} ${JSON.stringify(value)}`);
        }
      }
      if (trimStartMatching(value, /\s/) !== value.replace(/^\s+/, '')) {
        differ.push(`/^\\s+/ ${JSON.stringify(value)}`);
      }
      const encoded = value.replaceAll(/^\s+|\s+$/g, (whitespace) =>
        encodeURIComponent(whitespace),
      );
      if (encodeEdgeWhitespace(value) !== encoded) {
        differ.push(`encodeEdgeWhitespace ${JSON.stringify(value)}`);
      }
    }
    expect(differ).toEqual([]);
  });

  it('take time in proportion to a long run that does not reach the end', () => {
    const LONG = 100_000;
    expectQuick(() => expect(fileBasename(`/${'/'.repeat(LONG)}a`)).toBe('a'));
    expectQuick(() =>
      expect(normalizeProjectPathForComparison(`C:${'\\'.repeat(LONG)}a`)).toHaveLength(LONG + 3),
    );
    expectQuick(() =>
      expect(encodeEdgeWhitespace(`a${' '.repeat(LONG)}a`)).toBe(`a${' '.repeat(LONG)}a`),
    );
  });
});
