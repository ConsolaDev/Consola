import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { Server as TcpServer, Socket } from 'node:net';
import { inspect } from 'node:util';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { LIMITS } from '../../domain/limits.js';
import { Refused } from '../../domain/refused.js';
import type { RefusalReason } from '../../domain/refused.js';
import { guardedFetch, placeOf } from './guardedFetch.js';
import type { Lookup } from './guardedFetch.js';

/**
 * Every server here is a stub on loopback, and every "public" answer a fake lookup gives is in a
 * documentation range (203.0.113.0/24, 2001:db8::/32), which routes nowhere: no test reaches the
 * network.
 */
const PUBLIC_V4 = { address: '203.0.113.7', family: 4 } as const;
const PUBLIC_V6 = { address: '2001:db8::7', family: 6 } as const;
const NAME = 'catalog-portal.sprocket.example';

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((close) => close()));
});

type Stub = { port: number; origin: string; requests: string[] };

/** An HTTP server on 127.0.0.1 that records each request's method and path. */
async function startStub(
  handle: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<Stub> {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    handle(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { port: address.port, origin: `http://127.0.0.1:${address.port}`, requests };
}

/** A TCP server on 127.0.0.1 that counts the connections made to it and runs `onSocket` on each. */
async function startListener(
  onSocket: (socket: Socket) => void = (socket) => socket.destroy(),
): Promise<{ port: number; connections: () => number }> {
  let connections = 0;
  const sockets = new Set<Socket>();
  const server: TcpServer = createTcpServer((socket) => {
    connections += 1;
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    onSocket(socket);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return { port: address.port, connections: () => connections };
}

/** A lookup that answers from a list, one answer per call, and remembers what it was asked. */
function answering(...answers: Array<Awaited<ReturnType<Lookup>>>): Lookup & { asked: string[] } {
  const asked: string[] = [];
  const lookup = async (host: string) => {
    asked.push(host);
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    if (answer === undefined) throw new Error('no answer left');
    return answer;
  };
  return Object.assign(lookup, { asked });
}

const guard = (options: Partial<Parameters<typeof guardedFetch>[0]> = {}) =>
  guardedFetch({ allowLoopback: false, maxBytes: 1024, timeoutMs: 5000, ...options });

async function refusalOf(work: Promise<unknown>): Promise<RefusalReason> {
  try {
    await work;
  } catch (error) {
    if (error instanceof Refused) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

/** The error `work` fails with. */
const failureOf = async (work: Promise<unknown>): Promise<Error> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof Error) return error;
    throw new Error('expected an Error', { cause: error });
  }
  throw new Error('expected a failure');
};

/** Whether `hello` holds a whole TLS record. */
const wholeRecord = (hello: Buffer): boolean =>
  hello.length >= 5 && hello.length >= 5 + hello.readUInt16BE(3);

/** The protocols a TLS ClientHello offers by ALPN (RFC 7301), read from its bytes. */
function alpnOffered(hello: Buffer): string[] {
  let at = 5 + 4 + 2 + 32; // record header, handshake header, version, random
  at += 1 + hello.readUInt8(at); // session id
  at += 2 + hello.readUInt16BE(at); // cipher suites
  at += 1 + hello.readUInt8(at); // compression methods
  const end = at + 2 + hello.readUInt16BE(at);
  at += 2;
  while (at + 4 <= end) {
    const type = hello.readUInt16BE(at);
    const length = hello.readUInt16BE(at + 2);
    if (type === 16) {
      const offered: string[] = [];
      for (let entry = at + 6; entry < at + 4 + length; entry += 1 + hello.readUInt8(entry)) {
        offered.push(hello.toString('latin1', entry + 1, entry + 1 + hello.readUInt8(entry)));
      }
      return offered;
    }
    at += 4 + length;
  }
  return [];
}

describe('placeOf', () => {
  it.each([
    // Public, and loopback.
    ['203.0.113.7', 4, 'public'],
    ['8.8.8.8', 4, 'public'],
    ['2001:db8::7', 6, 'public'],
    ['::ffff:8.8.8.8', 6, 'public'],
    ['64:ff9b::808:808', 6, 'public'],
    ['::ffff:0:808:808', 6, 'public'],
    ['127.0.0.1', 4, 'loopback'],
    ['::1', 6, 'loopback'],
    ['::ffff:127.0.0.1', 6, 'loopback'],
    // The desktop's block list, and the IPv4 an IPv6 address carries.
    ['10.0.0.5', 4, 'private'],
    ['169.254.169.254', 4, 'private'],
    ['100.64.0.9', 4, 'private'],
    ['::ffff:a9fe:a9fe', 6, 'private'],
    ['64:ff9b::7f00:1', 6, 'private'],
    ['fd00::5', 6, 'private'],
    ['fe80::1%en0', 6, 'private'],
    ['::', 6, 'private'],
    ['::a9fe:a9fe', 6, 'private'],
    // 6to4 and Teredo, whichever address they carry.
    ['2002:808:808::1', 6, 'private'],
    ['2002:a00:5::', 6, 'private'],
    ['2002:7f00:1::', 6, 'private'],
    ['2002:a9fe:a9fe::1', 6, 'private'],
    ['2001::1', 6, 'private'],
    ['2001:0:4136:e378:8000:63bf:f5ff:fffa', 6, 'private'],
    // Local-use NAT64, and NAT64's well-known prefix outside its /96.
    ['64:ff9b:1::808:808', 6, 'private'],
    ['64:ff9b:1:abcd:a:0:500:0', 6, 'private'],
    ['64:ff9b:0:1::808:808', 6, 'private'],
    // SIIT carrying a private address (never loopback), site-local, discard.
    ['::ffff:0:a00:5', 6, 'private'],
    ['::ffff:0:7f00:1', 6, 'private'],
    ['fec0::1', 6, 'private'],
    ['100::1', 6, 'private'],
    ['100::ffff:ffff:ffff:ffff', 6, 'private'],
    // What is no address of the family it claims.
    ['sprocket', 4, 'private'],
    ['::1', 4, 'private'],
  ] as const)('places %s (IPv%i) as %s', (address, family, place) => {
    expect(placeOf(address, family)).toBe(place);
  });
});

describe('guardedFetch', () => {
  it('refuses http to a public host', async () => {
    const lookup = answering([PUBLIC_V4]);
    for (const allowLoopback of [false, true]) {
      const fetch = guard({ allowLoopback, lookup });
      expect(await refusalOf(fetch(`http://${NAME}/mcp`))).toBe('not_https');
      expect(await refusalOf(fetch('http://203.0.113.7/mcp'))).toBe('not_https');
      expect(await refusalOf(fetch(`ftp://${NAME}/mcp`))).toBe('not_https');
    }
    expect(lookup.asked).toEqual([]);
  });

  it('refuses a host that resolves to 10.0.0.5', async () => {
    for (const allowLoopback of [false, true]) {
      const lookup = answering([{ address: '10.0.0.5', family: 4 }]);
      expect(await refusalOf(guard({ allowLoopback, lookup })(`https://${NAME}/mcp`))).toBe(
        'private_address',
      );
      expect(lookup.asked).toEqual([NAME]);
    }
  });

  it.each([
    ['a public address first', [PUBLIC_V4, { address: '10.0.0.5', family: 4 }]],
    ['a private address first', [{ address: '10.0.0.5', family: 4 }, PUBLIC_V4]],
    ['a unique-local IPv6 address', [PUBLIC_V6, { address: 'fd00::5', family: 6 }]],
    ['an IPv4-mapped private address', [PUBLIC_V4, { address: '::ffff:10.0.0.5', family: 6 }]],
    ['a loopback address', [PUBLIC_V4, { address: '127.0.0.1', family: 4 }]],
    ['a CGNAT address', [PUBLIC_V6, { address: '100.64.0.9', family: 4 }]],
    ['something that is no address', [PUBLIC_V4, { address: 'sprocket', family: 4 }]],
    ['a 6to4 address carrying 10.0.0.5', [PUBLIC_V6, { address: '2002:a00:5::', family: 6 }]],
    [
      'a Teredo address',
      [PUBLIC_V6, { address: '2001:0:4136:e378:8000:63bf:f5ff:fffa', family: 6 }],
    ],
    ['an SIIT address carrying 10.0.0.5', [PUBLIC_V4, { address: '::ffff:0:a00:5', family: 6 }]],
    ['a site-local address', [PUBLIC_V6, { address: 'fec0::5', family: 6 }]],
    ['a discard address', [PUBLIC_V6, { address: '100::5', family: 6 }]],
  ] as const)(
    'refuses a host whose answers mix a public and a private address: %s',
    async (_, answers) => {
      const lookup = answering([...answers]);
      expect(await refusalOf(guard({ lookup })(`https://${NAME}/mcp`))).toBe('private_address');
    },
  );

  it('refuses 169.254.169.254 and ::ffff:169.254.169.254', async () => {
    const lookup = answering([PUBLIC_V4]);
    for (const allowLoopback of [false, true]) {
      const fetch = guard({ allowLoopback, lookup });
      for (const host of [
        '169.254.169.254',
        '[::ffff:169.254.169.254]',
        '[::ffff:a9fe:a9fe]',
        '[64:ff9b::a9fe:a9fe]',
        '[::a9fe:a9fe]',
        '[fe80::1]',
        '[fd00:ec2::254]',
        // 6to4 and Teredo (RFC 7526, deprecated), whichever address they carry.
        '[2002:a9fe:a9fe::1]',
        '[2002:7f00:1::]',
        '[2002:a00:5::]',
        '[2001::1]',
        '[2001:0:4136:e378:8000:63bf:f5ff:fffa]',
        // Local-use NAT64 (RFC 8215), whose prefix length (so where it carries an IPv4 address)
        // only its network knows, and NAT64's well-known prefix outside its /96.
        '[64:ff9b:1::a9fe:a9fe]',
        '[64:ff9b:1:abcd:a:0:500:0]',
        '[64:ff9b:0:1::a9fe:a9fe]',
        // SIIT's IPv4-translated addresses, site-local and discard.
        '[::ffff:0:a9fe:a9fe]',
        '[fec0::a9fe:a9fe]',
        '[100::a9fe:a9fe]',
      ]) {
        expect([host, await refusalOf(fetch(`https://${host}/latest/meta-data/`))]).toEqual([
          host,
          'private_address',
        ]);
      }
      expect(await refusalOf(fetch('http://169.254.169.254/latest/meta-data/'))).toBe('not_https');
    }
    expect(lookup.asked).toEqual([]);

    for (const address of [
      { address: '169.254.169.254', family: 4 },
      { address: '::ffff:169.254.169.254', family: 6 },
      { address: '::ffff:a9fe:a9fe', family: 6 },
      { address: '64:ff9b::a9fe:a9fe', family: 6 },
      { address: 'fe80::1%en0', family: 6 },
      { address: '2002:a9fe:a9fe::1', family: 6 },
      { address: '2001::1', family: 6 },
      { address: '64:ff9b:1::a9fe:a9fe', family: 6 },
      { address: '::ffff:0:a9fe:a9fe', family: 6 },
      { address: 'fec0::1', family: 6 },
      { address: '100::1', family: 6 },
    ] as const) {
      const fetch = guard({ allowLoopback: true, lookup: answering([address]) });
      expect([address.address, await refusalOf(fetch(`https://${NAME}/`))]).toEqual([
        address.address,
        'private_address',
      ]);
    }
  });

  it.each([300, 301, 302, 303, 304, 307, 308])('refuses a redirect (%i)', async (status) => {
    const stub = await startStub((_, response) => {
      response.writeHead(status, { location: '/elsewhere', 'x-sprocket-secret': 'sprocket-key' });
      response.end('sprocket-redirect-body');
    });
    const work = guard({ allowLoopback: true })(`${stub.origin}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}',
    });
    const error = await failureOf(work);
    expect(error).toEqual(new Refused('redirect'));
    expect(error).toBeInstanceOf(Refused);
    expect(inspect(error, { depth: 10 })).not.toMatch(
      /sprocket-key|sprocket-redirect-body|elsewhere/,
    );
    expect(stub.requests).toEqual(['POST /mcp']);
  });

  it('cuts an answer past its size', async () => {
    const big = 'x'.repeat(2048);
    const stub = await startStub((request, response) => {
      if (request.url === '/declared') {
        response.writeHead(200, { 'content-length': String(big.length) });
        response.end(big);
      } else if (request.url === '/streamed') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(big.slice(0, 1000));
        response.end(big.slice(1000));
      } else if (request.url === '/gzipped') {
        response.writeHead(200, { 'content-encoding': 'gzip' });
        response.end(gzipSync(big));
      } else {
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.write('y'.repeat(512));
        response.end('y'.repeat(512));
      }
    });
    const fetch = guard({ allowLoopback: true, maxBytes: 1024 });

    expect(await refusalOf(fetch(`${stub.origin}/declared`))).toBe('too_large');
    const streamed = await fetch(`${stub.origin}/streamed`);
    expect(streamed.status).toBe(200);
    expect(await refusalOf(streamed.text())).toBe('too_large');
    // What counts is what the server's answer becomes, so a small compressed answer that unpacks
    // past the size is cut too.
    const gzipped = await fetch(`${stub.origin}/gzipped`);
    expect(await refusalOf(gzipped.text())).toBe('too_large');
    expect((await (await fetch(`${stub.origin}/exactly`)).text()).length).toBe(1024);
  });

  it('cuts an answer past its size however it is read', async () => {
    const stub = await startStub((_, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write(`{"padding":"${'x'.repeat(1000)}`);
      response.end(`${'x'.repeat(1000)}"}`);
    });
    const fetch = guard({ allowLoopback: true, maxBytes: 1024 });
    expect(await refusalOf((await fetch(`${stub.origin}/a`)).arrayBuffer())).toBe('too_large');
    expect(await refusalOf((await fetch(`${stub.origin}/b`)).json())).toBe('too_large');
    expect(await refusalOf((await fetch(`${stub.origin}/c`)).blob())).toBe('too_large');

    const body = (await fetch(`${stub.origin}/d`)).body;
    if (body === null) throw new Error('expected a body');
    const reader = body.getReader();
    let read = 0;
    const reading = async () => {
      for (;;) {
        const step = await reader.read();
        if (step.done) return;
        read += step.value.byteLength;
      }
    };
    expect(await refusalOf(reading())).toBe('too_large');
    expect(read).toBeLessThanOrEqual(1024);
  });

  it('looks a name up once per connection, never per request', async () => {
    const held: ServerResponse[] = [];
    const connections: number[] = [];
    const stub = await startStub((request, response) => {
      connections.push(request.socket.remotePort ?? 0);
      if (request.url === '/third') {
        response.end('third');
        return;
      }
      // Both first requests are held until both arrived, so the second needs a connection of its
      // own.
      held.push(response);
      if (held.length === 2) for (const each of held.splice(0)) each.end('ok');
    });
    const lookup = answering([{ address: '127.0.0.1', family: 4 }]);
    const fetch = guard({ allowLoopback: true, lookup });
    const both = await Promise.all([
      fetch(`http://localhost:${stub.port}/first`),
      fetch(`http://localhost:${stub.port}/second`),
    ]);
    expect(await Promise.all(both.map((answer) => answer.text()))).toEqual(['ok', 'ok']);
    expect(lookup.asked).toEqual(['localhost', 'localhost']);

    // A third request goes over a connection kept alive, once one is back in the pool: nothing to
    // look up.
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(await (await fetch(`http://localhost:${stub.port}/third`)).text()).toBe('third');
    expect(lookup.asked).toEqual(['localhost', 'localhost']);
    expect(new Set(connections).size).toBe(2);
  });

  it('opens at most LIMITS.connectionsPerOrigin connections to one server, and queues the rest', async () => {
    const held: ServerResponse[] = [];
    const sockets = new Set<number>();
    const stub = await startStub((request, response) => {
      sockets.add(request.socket.remotePort ?? 0);
      held.push(response);
    });
    const fetch = guard({ allowLoopback: true });
    const asked = LIMITS.connectionsPerOrigin + 8;
    const answers = Array.from({ length: asked }, (_, index) =>
      fetch(`${stub.origin}/held-${index}`),
    );
    const settled = async (count: number) => {
      for (let tries = 0; tries < 200 && held.length < count; tries += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      // A little longer, for any request past the cap to show up if it were let through.
      await new Promise((resolve) => setTimeout(resolve, 100));
    };
    await settled(LIMITS.connectionsPerOrigin);
    expect([held.length, sockets.size]).toEqual([
      LIMITS.connectionsPerOrigin,
      LIMITS.connectionsPerOrigin,
    ]);
    // Released, the held requests make room for the ones queued behind them.
    for (const each of held.splice(0)) each.end('ok');
    await settled(asked - LIMITS.connectionsPerOrigin);
    for (const each of held.splice(0)) each.end('ok');
    expect((await Promise.all(answers)).map((answer) => answer.status)).toEqual(
      new Array<number>(asked).fill(200),
    );
    expect(sockets.size).toBe(LIMITS.connectionsPerOrigin);
  });

  it('takes http to 127.0.0.1 only with allowLoopback', async () => {
    const stub = await startStub((request, response) => {
      let body = '';
      request.setEncoding('utf8');
      request.on('data', (chunk: string) => (body += chunk));
      request.on('end', () => {
        response.writeHead(201, { 'content-type': 'application/json', 'mcp-session-id': 's-1' });
        response.end(
          JSON.stringify({
            method: request.method,
            session: request.headers['mcp-session-id'],
            body,
          }),
        );
      });
    });
    const port = stub.port;
    const localhost = answering([{ address: '127.0.0.1', family: 4 }]);

    const closed = guard({ allowLoopback: false, lookup: localhost });
    for (const origin of [stub.origin, `http://localhost:${port}`, `http://[::1]:${port}`]) {
      expect(await refusalOf(closed(`${origin}/mcp`))).toBe('not_https');
    }
    expect(stub.requests).toEqual([]);

    const open = guard({ allowLoopback: true, lookup: localhost });
    const answer = await open(`${stub.origin}/mcp`, {
      method: 'POST',
      headers: { 'mcp-session-id': 's-1' },
      body: '{"jsonrpc":"2.0"}',
    });
    expect(answer.status).toBe(201);
    expect(answer.headers.get('mcp-session-id')).toBe('s-1');
    expect(await answer.json()).toEqual({
      method: 'POST',
      session: 's-1',
      body: '{"jsonrpc":"2.0"}',
    });
    // A Request goes as its parts do.
    const asRequest = await open(new Request(`${stub.origin}/mcp`, { method: 'DELETE' }));
    expect(asRequest.status).toBe(201);
    // `localhost` is resolved by the guard's lookup, and connected to as it answered.
    expect((await open(`http://localhost:${port}/mcp`)).status).toBe(201);
    expect(localhost.asked).toEqual(['localhost']);
    expect(stub.requests).toEqual(['POST /mcp', 'DELETE /mcp', 'GET /mcp']);

    // Over http, every answer has to be this machine's.
    const mixed = guard({
      allowLoopback: true,
      lookup: answering([{ address: '127.0.0.1', family: 4 }, PUBLIC_V4]),
    });
    expect(await refusalOf(mixed(`http://localhost:${port}/mcp`))).toBe('not_https');
  });

  it('connects to the address it checked, and to no other', async () => {
    const listener = await startListener();
    const toListener = () => answering([{ address: '127.0.0.1', family: 4 }]);
    const url = `https://${NAME}:${listener.port}/mcp`;

    // Loopback is no public address: refused before any connection is made.
    expect(await refusalOf(guard({ lookup: toListener() })(url))).toBe('private_address');
    expect(listener.connections()).toBe(0);

    // With loopback allowed, the connection goes where the lookup said (the name resolves nowhere
    // else); the TLS handshake then fails against a plain listener, and that is no refusal.
    const error = await failureOf(guard({ allowLoopback: true, lookup: toListener() })(url));
    expect(error).not.toBeInstanceOf(Refused);
    expect(listener.connections()).toBe(1);
  });

  it('checks every connection, so a name that later resolves to 10.0.0.5 is refused', async () => {
    const stub = await startStub((_, response) => {
      response.writeHead(200, { connection: 'close' });
      response.end('ok');
    });
    const lookup = answering(
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '10.0.0.5', family: 4 }],
    );
    const fetch = guard({ allowLoopback: true, lookup });
    expect(await (await fetch(`http://localhost:${stub.port}/first`)).text()).toBe('ok');
    expect(await refusalOf(fetch(`http://localhost:${stub.port}/second`))).toBe('not_https');
    expect(lookup.asked).toEqual(['localhost', 'localhost']);
    expect(stub.requests).toEqual(['GET /first']);

    const listener = await startListener();
    const rebinding = answering(
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '10.0.0.5', family: 4 }],
    );
    const tls = guard({ allowLoopback: true, lookup: rebinding });
    await failureOf(tls(`https://${NAME}:${listener.port}/first`));
    expect(await refusalOf(tls(`https://${NAME}:${listener.port}/second`))).toBe('private_address');
    expect(listener.connections()).toBe(1);
  });

  it('offers a server only HTTP/1.1, so no HTTP/2 parser faces it', async () => {
    let hello = Buffer.alloc(0);
    const listener = await startListener((socket) => {
      socket.on('data', (chunk: Buffer) => {
        hello = Buffer.concat([hello, chunk]);
        if (wholeRecord(hello)) socket.destroy();
      });
    });
    const lookup = answering([{ address: '127.0.0.1', family: 4 }]);
    await failureOf(guard({ allowLoopback: true, lookup })(`https://${NAME}:${listener.port}/mcp`));
    expect(wholeRecord(hello)).toBe(true);
    expect(alpnOffered(hello)).toEqual(['http/1.1']);
  });

  it('resolves names with the system when it is given no lookup', async () => {
    const listener = await startListener();
    expect(await refusalOf(guard()(`https://localhost:${listener.port}/mcp`))).toBe(
      'private_address',
    );
    expect(listener.connections()).toBe(0);
  });

  it('gives up on a server that does not answer in time', async () => {
    const stub = await startStub((request, response) => {
      if (request.url === '/stalls-the-body') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: one\n\n');
      }
    });
    const fetch = guard({ allowLoopback: true, timeoutMs: 300 });
    expect(await refusalOf(fetch(`${stub.origin}/never-answers`))).toBe('timeout');
    const stalled = await fetch(`${stub.origin}/stalls-the-body`);
    expect(await refusalOf(stalled.text())).toBe('timeout');
  });

  it('leaves its caller’s own abort as the caller’s', async () => {
    const stub = await startStub(() => undefined);
    const caller = new AbortController();
    const work = guard({ allowLoopback: true })(`${stub.origin}/mcp`, { signal: caller.signal });
    setTimeout(() => caller.abort(), 50);
    const error = await failureOf(work);
    expect(error).not.toBeInstanceOf(Refused);
    expect(error.name).toBe('AbortError');
  });

  it('never carries what the server sent into an error', async () => {
    const listener = await startListener((socket) => {
      socket.on('data', () => {
        socket.end(
          'HTTP/1.1 200 OK\r\nX-Sprocket-Key: sprocket-upstream-secret\r\nContent-Length: nope\r\n\r\nsprocket-upstream-body',
        );
      });
    });
    const error = await failureOf(
      guard({ allowLoopback: true })(`http://127.0.0.1:${listener.port}/mcp`),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(inspect(error, { depth: 10, showHidden: true })).not.toMatch(
      /sprocket-upstream-secret|sprocket-upstream-body/,
    );

    const cut = await startListener((socket) => {
      socket.on('data', () => {
        socket.write(
          'HTTP/1.1 200 OK\r\nContent-Length: 4096\r\n\r\nsprocket-upstream-body-and-then-nothing',
        );
        setTimeout(() => socket.destroy(), 20);
      });
    });
    const answer = await guard({ allowLoopback: true, maxBytes: 8192 })(
      `http://127.0.0.1:${cut.port}/mcp`,
    );
    const failure = await failureOf(answer.text());
    expect(inspect(failure, { depth: 10, showHidden: true })).not.toMatch(/sprocket-upstream-body/);
  });

  it('never quotes the address it was given', async () => {
    const lookup = answering([{ address: '10.0.0.5', family: 4 }]);
    for (const url of [
      `https://sprocket:sprocket-password@${NAME}/mcp?key=sprocket-query-key`,
      `https://${NAME}/mcp?key=sprocket-query-key`,
      'http://203.0.113.7/mcp?key=sprocket-query-key',
    ]) {
      const error = await failureOf(guard({ lookup })(url));
      expect(inspect(error, { depth: 10, showHidden: true })).not.toMatch(
        /sprocket-password|sprocket-query-key/,
      );
    }
  });

  it('says an answer the platform cannot carry could not be reached, and lets it go', async () => {
    let closed = 0;
    const odd = await startListener((socket) => {
      socket.on('close', () => (closed += 1));
      socket.on('data', () => {
        // A status no Response takes, and a body that never ends.
        socket.write('HTTP/1.1 999 Sprocket\r\nContent-Length: 100000\r\n\r\nok');
      });
    });
    const error = await failureOf(
      guard({ allowLoopback: true, maxBytes: 1_000_000 })(`http://127.0.0.1:${odd.port}/mcp`),
    );
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toBe('fetch failed');
    await expect.poll(() => closed, { timeout: 5000 }).toBe(1);

    // A reason phrase that is no ByteString is not passed on: the status is enough.
    const accented = await startListener((socket) => {
      socket.on('data', () => {
        socket.end(
          Buffer.concat([
            Buffer.from('HTTP/1.1 200 '),
            Buffer.from('Ökay ✓', 'utf8'),
            Buffer.from('\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok'),
          ]),
        );
      });
    });
    const answer = await guard({ allowLoopback: true })(`http://127.0.0.1:${accented.port}/mcp`);
    expect(answer.status).toBe(200);
    expect(answer.statusText).toBe('');
    expect(await answer.text()).toBe('ok');
  });

  it('says a name that resolves to nothing could not be reached, with no refusal', async () => {
    const missing = Object.assign(new Error(`getaddrinfo ENOTFOUND ${NAME}`), {
      code: 'ENOTFOUND',
    });
    const failing: Lookup = async () => {
      throw missing;
    };
    for (const lookup of [failing, answering([])]) {
      const error = await failureOf(guard({ lookup })(`https://${NAME}/mcp`));
      expect(error).toBeInstanceOf(TypeError);
      expect(error).not.toBeInstanceOf(Refused);
    }
  });
});
