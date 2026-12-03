import { once } from 'node:events';
import { get } from 'node:http';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { serve } from '@hono/node-server';
import type { HttpBindings } from '@hono/node-server';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import { addClientAddress } from './clientAddress.js';
import type { Connection } from './clientAddress.js';

/** A connection from `remoteAddress`, as far as `addClientAddress` reads one. */
function from(remoteAddress: string | undefined): Connection {
  return { incoming: { socket: { remoteAddress } } as IncomingMessage };
}

/** An app that runs on Node's server alone. */
type OnNode = Hono<{ Bindings: HttpBindings }>;

const API = 'http://localhost:3100/api/auth/sign-in/social';

/** What `request`, having come over `connection`, says it was forwarded for. */
function forwarded(request: Request, connection: Connection): string | null {
  addClientAddress(request, connection);
  return request.headers.get('x-forwarded-for');
}

describe('addClientAddress', () => {
  it('leaves a request that came off no socket as it is', () => {
    const request = new Request(API, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    expect(forwarded(request, undefined)).toBe('203.0.113.7');
    expect(forwarded(request, {})).toBe('203.0.113.7');
  });

  it('adds the connection’s address to what the request carried', () => {
    const request = new Request(API, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    expect(forwarded(request, from('::ffff:10.0.0.4'))).toBe('203.0.113.7, 10.0.0.4');
    expect(forwarded(new Request(API), from('::1'))).toBe('::1');
  });

  it('drops what the request carried when the connection’s address is not known', () => {
    const request = new Request(API, { headers: { 'x-forwarded-for': '203.0.113.7' } });
    expect(forwarded(request, from(undefined))).toBeNull();
  });

  it('leaves the rest of the request alone', async () => {
    const headers = { 'content-type': 'application/json', cookie: 'a=b' };
    const request = new Request(API, { method: 'POST', headers, body: '{"provider":"google"}' });
    addClientAddress(request, from('10.0.0.4'));
    expect(Object.fromEntries(request.headers)).toEqual({
      ...headers,
      'x-forwarded-for': '10.0.0.4',
    });
    expect(request.bodyUsed).toBe(false);
    expect(await request.json()).toEqual({ provider: 'google' });
  });
});

describe('addClientAddress, over a socket', () => {
  let close = async () => {};
  afterEach(() => close());

  /** Serves `app` on loopback: its address. */
  async function listen(app: OnNode): Promise<string> {
    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    close = async () => {
      server.close();
      await once(server, 'close');
    };
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  it('changes the one header object the request keeps, and leaves the body to be read', async () => {
    const app: OnNode = new Hono();
    app.post('/echo', async (c) => {
      const request = c.req.raw;
      const before = request.headers;
      addClientAddress(request, c.env);
      // A clone is the web request the server makes of it: it carries the header too.
      const cloned = c.req.query('clone') === 'yes' ? request.clone() : request;
      return c.json({
        same: request.headers === before,
        method: request.method,
        forwarded: request.headers.get('x-forwarded-for'),
        cloned: cloned.headers.get('x-forwarded-for'),
        length: (await cloned.text()).length,
      });
    });
    const url = await listen(app);
    for (const clone of ['no', 'yes']) {
      const answer = await fetch(`${url}/echo?clone=${clone}`, {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.7', connection: 'close' },
        body: 'x'.repeat(1_000_000),
      });
      expect(await answer.json()).toEqual({
        same: true,
        method: 'POST',
        forwarded: '203.0.113.7, 127.0.0.1',
        cloned: '203.0.113.7, 127.0.0.1',
        length: 1_000_000,
      });
    }
  });

  it('reads a header sent twice as one', async () => {
    const app: OnNode = new Hono();
    app.get('/echo', (c) => {
      addClientAddress(c.req.raw, c.env);
      return c.text(c.req.raw.headers.get('x-forwarded-for') ?? '');
    });
    const url = await listen(app);
    const headers = { 'x-forwarded-for': ['192.0.2.1', '203.0.113.7'], connection: 'close' };
    const [answer] = (await once(get(`${url}/echo`, { headers }), 'response')) as [IncomingMessage];
    expect(await text(answer)).toBe('192.0.2.1, 203.0.113.7, 127.0.0.1');
  });
});
