import { describe, expect, it } from 'vitest';
import { requestIdFrom } from './index.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('requestIdFrom', () => {
  it.each(['abc', 'req-1.2_3:4', 'A'.repeat(128)])("keeps the caller's id %s", (id) => {
    expect(requestIdFrom(id)).toBe(id);
  });

  it.each([
    ['no header', undefined],
    ['a null header', null],
    ['an empty header', ''],
    ['one too long', 'A'.repeat(129)],
    ['one with a space', 'a b'],
    ['one with a line break', 'a\n{"level":"error"}'],
    ['one with a quote', 'a"b'],
  ])('makes a new id for %s', (_, header) => {
    expect(requestIdFrom(header)).toMatch(UUID);
  });

  it('makes a different id each time', () => {
    expect(requestIdFrom(undefined)).not.toBe(requestIdFrom(undefined));
  });
});
