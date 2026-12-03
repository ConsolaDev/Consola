import { describe, expect, it } from 'vitest';
import { forwardedFor } from './clientAddress.js';

describe('forwardedFor', () => {
  it('ends what the request carried with its connection’s own address', () => {
    expect(forwardedFor('203.0.113.7', '127.0.0.1')).toBe('203.0.113.7, 127.0.0.1');
    expect(forwardedFor('198.51.100.1, 203.0.113.7', '10.0.0.4')).toBe(
      '198.51.100.1, 203.0.113.7, 10.0.0.4',
    );
  });

  it('is the connection’s address alone when the request carried none', () => {
    expect(forwardedFor(null, '203.0.113.7')).toBe('203.0.113.7');
    expect(forwardedFor('', '203.0.113.7')).toBe('203.0.113.7');
    expect(forwardedFor('  ', '203.0.113.7')).toBe('203.0.113.7');
  });

  it('keeps what the request carried as it was written, however odd', () => {
    expect(forwardedFor('not an address,, ', '203.0.113.7')).toBe('not an address,,, 203.0.113.7');
  });

  it.each([
    ['::ffff:10.0.0.1', '10.0.0.1'],
    ['::FFFF:10.0.0.1', '10.0.0.1'],
    ['fe80::1%eth0', 'fe80::1'],
    ['::1', '::1'],
    ['2001:db8::1', '2001:db8::1'],
    ['::ffff:a00:1', '::ffff:a00:1'],
  ])('writes the connection’s address %s as %s', (peer, plain) => {
    expect(forwardedFor(null, peer)).toBe(plain);
  });

  it('is no header when the connection’s address is not known', () => {
    expect(forwardedFor('203.0.113.7', null)).toBeNull();
    expect(forwardedFor('203.0.113.7', '')).toBeNull();
    expect(forwardedFor(null, null)).toBeNull();
  });
});
