import { describe, expect, it } from 'vitest';
import { HOST_HEADERS_MAX, isHostHeaders, readHostHeaders } from './hostHeaders.js';

const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

describe('readHostHeaders', () => {
  it('reads up to the cap of lowercase headers with values a header can carry', () => {
    const headers = {
      'e2b-traffic-access-token': 'tok-sprocket',
      'x-a': 'v a l u e',
      'x-b': '!~"#$%&()*+,-./:;<=>?@[\\]^_`{|}',
      '0-c': 'a'.repeat(1024),
    };
    expect(Object.keys(headers)).toHaveLength(HOST_HEADERS_MAX);
    expect(readHostHeaders(wire(headers))).toEqual({ ok: true, value: headers });
    expect(readHostHeaders(wire({}))).toEqual({ ok: true, value: {} });
    expect(isHostHeaders({ 'x-token': 'tok' })).toBe(true);
  });

  it.each([
    ['null', null],
    ['a string', 'x-token: tok'],
    ['a list', [['x-token', 'tok']]],
    ['too many', Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`x-t-${n}`, 'tok']))],
    ['a name with an underscore', { x_token: 'tok' }],
    ['a name too long', { [`x-${'a'.repeat(63)}`]: 'tok' }],
    ['cookie', { cookie: 'tok' }],
    ['a proxy header', { 'proxy-authorization': 'tok' }],
    ['a forwarded header', { 'x-forwarded-host': 'tok' }],
    ['transfer-encoding', { 'transfer-encoding': 'chunked' }],
    ['a tab', { 'x-token': 'to\tk' }],
    ['a trailing space', { 'x-token': 'tok ' }],
    ['a value not ASCII', { 'x-token': 'tök' }],
  ])('refuses %s, naming the field it was given', (_name, value) => {
    const read = readHostHeaders(wire(value), 'headers');
    expect(read).toEqual({ ok: false, reason: expect.stringContaining('`headers`') });
    expect(isHostHeaders(value)).toBe(false);
  });
});
