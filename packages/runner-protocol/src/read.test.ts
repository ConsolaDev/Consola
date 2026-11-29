import { describe, expect, it } from 'vitest';
import { sameJson, utf8Length } from './read.js';

describe('utf8Length', () => {
  it.each([
    '',
    'plain ASCII',
    'café',
    '東京',
    'a rocket 🚀 and a flag 🇪🇸',
    'a lone high surrogate \ud800 here',
    'a lone low surrogate \udc00 here',
    'one at the end \ud83d',
    '\u0000 and \u007f and \u0080 and ߿ and ࠀ and ￿',
  ])('counts %j as an encoder writes it', (text) => {
    expect(utf8Length(text)).toBe(Buffer.byteLength(text, 'utf8'));
  });
});

describe('sameJson', () => {
  it.each<[string, unknown, unknown]>([
    ['the same scalars', 1, 1],
    ['null and null', null, null],
    [
      'keys in another order',
      { a: 1, b: { c: [1, 2], d: 'x' } },
      { b: { d: 'x', c: [1, 2] }, a: 1 },
    ],
    ['empty lists and objects', { a: [], b: {} }, { b: {}, a: [] }],
  ])('says %s are the same', (_name, left, right) => {
    expect(sameJson(left, right)).toBe(true);
  });

  it.each<[string, unknown, unknown]>([
    ['other scalars', 1, 2],
    ['a number and its text', 1, '1'],
    ['null and an object', null, {}],
    ['lists in another order', [1, 2], [2, 1]],
    ['a list and an object', [], {}],
    ['a key more', { a: 1 }, { a: 1, b: 2 }],
    ['another key', { a: 1 }, { b: 1 }],
    ['a value deep inside', { a: [{ b: [1] }] }, { a: [{ b: [2] }] }],
  ])('says %s are not', (_name, left, right) => {
    expect(sameJson(left, right)).toBe(false);
    expect(sameJson(right, left)).toBe(false);
  });

  it('compares values nested deeper than a function can recurse, without throwing', () => {
    const depth = 200_000;
    const deep = () => JSON.parse(`${'['.repeat(depth)}1${']'.repeat(depth)}`) as unknown;
    expect(sameJson(deep(), deep())).toBe(true);
    const other = JSON.parse(`${'['.repeat(depth)}2${']'.repeat(depth)}`) as unknown;
    expect(sameJson(deep(), other)).toBe(false);
  });
});
