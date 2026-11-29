import { describe, expect, it } from '@effect/vitest';
import * as Result from 'effect/Result';

import { isLoopbackHost, readHostAddress } from './address.ts';
import type { HostAddressRefusal } from './address.ts';

const SESSION = 'session-sprocket';
const TAG = '0123456789abcdef0123';

const refusalOf = (address: string, gatewaySessionId?: string): HostAddressRefusal | null => {
  const read = readHostAddress(address, gatewaySessionId === undefined ? {} : { gatewaySessionId });
  return Result.isFailure(read) ? read.failure : null;
};

describe('readHostAddress', () => {
  it('keeps an https origin, with or without its slash and default port', () => {
    expect(readHostAddress('https://catalog-portal.sprocket.example')).toEqual(
      Result.succeed('https://catalog-portal.sprocket.example'),
    );
    expect(readHostAddress('https://catalog-portal.sprocket.example:443/')).toEqual(
      Result.succeed('https://catalog-portal.sprocket.example'),
    );
    expect(readHostAddress('https://catalog-portal.sprocket.example:8443')).toEqual(
      Result.succeed('https://catalog-portal.sprocket.example:8443'),
    );
  });

  it('takes plain http on loopback alone, where the pass never crosses a network', () => {
    for (const address of [
      'http://localhost:3200',
      'http://127.0.0.1:41000',
      'http://127.8.0.1',
      'http://[::1]:41000',
      `http://${SESSION}-${TAG}.sessions.localhost:3200`,
    ]) {
      expect(refusalOf(address), address).toBeNull();
    }
    for (const address of [
      'http://catalog-portal.sprocket.example',
      'http://10.0.0.7:41000',
      'http://localhost.sprocket.example',
      'http://128.0.0.1',
    ]) {
      expect(refusalOf(address), address).toBe('plain-http-off-loopback');
    }
  });

  it('refuses more than an origin: a path, a query, a fragment or user info', () => {
    for (const address of [
      'https://catalog-portal.sprocket.example/sessions/1',
      'https://catalog-portal.sprocket.example/?pass=x',
      'https://catalog-portal.sprocket.example?',
      'https://catalog-portal.sprocket.example/#top',
      'https://catalog-portal.sprocket.example#',
      'https://person@catalog-portal.sprocket.example',
      'https://person:secret@catalog-portal.sprocket.example',
    ]) {
      expect(refusalOf(address), address).toBe('not-an-origin');
    }
  });

  it("refuses a socket's address and anything that is not http", () => {
    expect(refusalOf('ws://127.0.0.1:41000')).toBe('not-http');
    expect(refusalOf('wss://catalog-portal.sprocket.example')).toBe('not-http');
    expect(refusalOf('file:///tmp/host')).toBe('not-http');
    expect(refusalOf('catalog-portal.sprocket.example')).toBe('not-a-url');
    expect(refusalOf('')).toBe('not-a-url');
  });

  it("takes the session gateway's address for the session, and no other", () => {
    expect(refusalOf(`https://${SESSION}-${TAG}.sessions.sprocket.example`, SESSION)).toBeNull();
    expect(refusalOf(`http://${SESSION}-${TAG}.sessions.localhost:3200`, SESSION)).toBeNull();
    for (const address of [
      // Another session's address, or one with no tag, a short one, or one not in hex.
      `https://session-other-${TAG}.sessions.sprocket.example`,
      `https://${SESSION}.sessions.sprocket.example`,
      `https://${SESSION}-0123456789abcdef.sessions.sprocket.example`,
      `https://${SESSION}-0123456789abcdefghij.sessions.sprocket.example`,
      // The session's label alone, or under no domain.
      `https://${SESSION}-${TAG}`,
      // A sandbox's own address.
      'https://41000-sandbox-sprocket.e2b.app',
    ]) {
      expect(refusalOf(address, SESSION), address).toBe('not-the-session-gateway-address');
    }
    // The address rules come first: a gateway address is an origin over https too.
    expect(refusalOf(`http://${SESSION}-${TAG}.sessions.sprocket.example`, SESSION)).toBe(
      'plain-http-off-loopback',
    );
  });
});

describe('isLoopbackHost', () => {
  it("reads a URL's host name", () => {
    expect(isLoopbackHost(new URL('http://[0:0:0:0:0:0:0:1]/').hostname)).toBe(true);
    expect(isLoopbackHost(new URL('http://LOCALHOST/').hostname)).toBe(true);
    expect(isLoopbackHost(new URL('http://127.0.0.1.sprocket.example/').hostname)).toBe(false);
  });
});
