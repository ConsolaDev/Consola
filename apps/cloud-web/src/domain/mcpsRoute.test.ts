import { describe, expect, it } from 'vitest';
import { hashOfMcps, mcpsRouteOfHash } from './mcpsRoute';
import type { McpsRoute } from './mcpsRoute';

const ROUTES: McpsRoute[] = [
  { kind: 'list' },
  { kind: 'connection', connectionId: '0b7c-1' },
  { kind: 'plugin', installId: 'i-1', server: 'tracker' },
  { kind: 'plugin', installId: 'i-1', server: 'a/b c?d%#é' },
  { kind: 'service', serviceId: 'notion' },
];

describe('where the MCPs page is', () => {
  it('is read back from the address it has', () => {
    for (const route of ROUTES) expect(mcpsRouteOfHash(hashOfMcps(route))).toEqual(route);
    expect(hashOfMcps({ kind: 'list' })).toBe('#/mcps');
    expect(hashOfMcps({ kind: 'connection', connectionId: 'c-1' })).toBe('#/mcps/c-1');
  });

  it('keeps no query, and takes a slash at its end', () => {
    expect(mcpsRouteOfHash('#/mcps?x=1')).toEqual({ kind: 'list' });
    expect(mcpsRouteOfHash('#/mcps/c-1/?x=1')).toEqual({ kind: 'connection', connectionId: 'c-1' });
  });

  it('is its list for an address it cannot read', () => {
    for (const hash of [
      '#/mcps/',
      '#/mcps/plugins',
      '#/mcps/plugins/i-1',
      '#/mcps/plugins/i-1/a/b',
      '#/mcps/services',
      '#/mcps/services/a/b',
      '#/mcps/c-1/more',
      '#/mcps/%E0%A4%A',
      `#/mcps/${'x'.repeat(400)}`,
    ]) {
      expect(mcpsRouteOfHash(hash)).toEqual({ kind: 'list' });
    }
  });

  it('is left where it was by an address that is not its own', () => {
    for (const hash of ['', '#/settings/general', '#/mcpsx', '#/plugins/i-1']) {
      expect(mcpsRouteOfHash(hash)).toBeNull();
    }
  });
});
