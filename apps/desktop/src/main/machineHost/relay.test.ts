import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import * as conversation from '@consola/conversation';
import * as frameParts from '@consola/conversation/socketFrameParts';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import type { WebSocket as ServerSocket } from 'ws';
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  SOCKET_FRAME_MAX_BYTES,
  SOCKET_FRAME_PARTS_QUERY_PARAM,
  frameFits,
  machineSocketUrl,
  openRelay,
} from './relay';
import type { RelayPort } from './relay';

const made: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise((done) => {
          server.closeAllConnections();
          server.close(done);
        }),
    ),
  );
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Node's port as Electron's `MessagePortMain` reads to a relay. */
const relayPortOf = (port: MessagePort): RelayPort => ({
  postMessage: (message) => port.postMessage(message),
  start: () => port.start(),
  close: () => port.close(),
  on: (event, listener) =>
    event === 'message'
      ? port.on('message', (data: unknown) => listener({ data }))
      : port.on('close', () => listener({ data: undefined })),
});

/** A stand-in for the host's socket route on a Unix socket: it hands the test each socket it serves. */
async function host(options: { refuse?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'consola-relay-'));
  made.push(dir);
  const socketPath = join(dir, 'host.sock');
  const sockets: Array<{
    socket: ServerSocket;
    url: string;
    frames: Array<{ data: string | Buffer; binary: boolean }>;
  }> = [];
  const server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, stream, head) => {
    if (options.refuse) {
      stream.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
      return;
    }
    wss.handleUpgrade(request, stream, head, (socket) => {
      const served = {
        socket,
        url: request.url ?? '',
        frames: [] as Array<{ data: string | Buffer; binary: boolean }>,
      };
      socket.on('message', (data, binary) => {
        served.frames.push({
          data: binary ? (data as Buffer) : (data as Buffer).toString('utf8'),
          binary,
        });
      });
      sockets.push(served);
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(socketPath, done));
  return { socketPath, sockets };
}

const until = async (check: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

const closedOf = (port: MessagePort) =>
  new Promise<void>((resolve) => port.once('close', () => resolve()));

describe('a relay between a window and the host', () => {
  it('holds the cap and the protocol the client and the host hold', () => {
    expect(SOCKET_FRAME_MAX_BYTES).toBe(frameParts.SOCKET_FRAME_MAX_BYTES);
    expect(SOCKET_FRAME_PARTS_QUERY_PARAM).toBe(frameParts.SOCKET_FRAME_PARTS_QUERY_PARAM);
    expect(ORCHESTRATION_PROTOCOL_QUERY_PARAM).toBe(
      conversation.ORCHESTRATION_PROTOCOL_QUERY_PARAM,
    );
    expect(ORCHESTRATION_PROTOCOL_VERSION).toBe(conversation.ORCHESTRATION_PROTOCOL_VERSION);
    for (const frame of ['', 'abc', 'é'.repeat(10), new Uint8Array(12)]) {
      expect(frameFits(frame, 12)).toBe(frameParts.socketFrameFits(frame, 12));
    }
    expect(frameFits('é'.repeat(7), 12)).toBe(false);
  });

  it("opens the host's socket for that one session, and carries each frame both ways unchanged", async () => {
    const { socketPath, sockets } = await host();
    const { port1, port2 } = new MessageChannel();
    const relay = await openRelay({ socketPath, sessionId: 'c0ffee', port: relayPortOf(port1) });
    await until(() => sockets.length === 1);
    const url = new URL(sockets[0]?.url ?? '', 'http://host');
    expect(url.pathname).toBe('/ws');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      orchestrationProtocol: '2',
      frameParts: '1',
      session: 'c0ffee',
    });

    const received: unknown[] = [];
    port2.on('message', (data: unknown) => received.push(data));
    port2.postMessage('{"_tag":"Request","id":"1"}');
    port2.postMessage(new Uint8Array([1, 2, 3]));
    await until(() => (sockets[0]?.frames.length ?? 0) === 2);
    expect(sockets[0]?.frames).toEqual([
      { data: '{"_tag":"Request","id":"1"}', binary: false },
      { data: Buffer.from([1, 2, 3]), binary: true },
    ]);
    sockets[0]?.socket.send('{"_tag":"Chunk"}');
    sockets[0]?.socket.send(Buffer.from([9]), { binary: true });
    await until(() => received.length === 2);
    expect(received).toEqual(['{"_tag":"Chunk"}', new Uint8Array([9])]);
    relay.close();
    await relay.closed;
  });

  it('closes the socket when the port closes, and the port when the socket closes; the other end hears', async () => {
    const { socketPath, sockets } = await host();
    const first = new MessageChannel();
    const one = await openRelay({ socketPath, sessionId: 'one', port: relayPortOf(first.port1) });
    await until(() => sockets.length === 1);
    const socketClosed = new Promise<void>((resolve) =>
      sockets[0]?.socket.once('close', () => resolve()),
    );
    first.port2.close();
    await socketClosed;
    await one.closed;

    const second = new MessageChannel();
    const portClosed = closedOf(second.port2);
    const two = await openRelay({ socketPath, sessionId: 'two', port: relayPortOf(second.port1) });
    await until(() => sockets.length === 2);
    sockets[1]?.socket.close(4401, 'Session two was closed.');
    await portClosed;
    await two.closed;
  });

  it("refuses a window's frame over the cap, or a message that is no frame, and closes both ends", async () => {
    const { socketPath, sockets } = await host();
    for (const message of ['x'.repeat(SOCKET_FRAME_MAX_BYTES + 1), { not: 'a frame' }]) {
      const { port1, port2 } = new MessageChannel();
      const portClosed = closedOf(port2);
      const lines: string[] = [];
      const relay = await openRelay({
        socketPath,
        sessionId: 'big',
        port: relayPortOf(port1),
        log: (line) => lines.push(line),
      });
      const served = sockets.at(-1);
      const socketClosed = new Promise<number>((resolve) =>
        served?.socket.once('close', (code) => resolve(code)),
      );
      port2.postMessage(message);
      expect(await socketClosed).toBe(1009);
      await portClosed;
      await relay.closed;
      expect(served?.frames).toEqual([]);
      expect(lines).toHaveLength(1);
    }
  });

  it("closes on a host's frame over the cap, never posting it", async () => {
    const { socketPath, sockets } = await host();
    const { port1, port2 } = new MessageChannel();
    const received: unknown[] = [];
    port2.on('message', (data: unknown) => received.push(data));
    const portClosed = closedOf(port2);
    const relay = await openRelay({
      socketPath,
      sessionId: 'big',
      port: relayPortOf(port1),
      log: () => undefined,
    });
    await until(() => sockets.length === 1);
    sockets[0]?.socket.send('y'.repeat(SOCKET_FRAME_MAX_BYTES + 1));
    await portClosed;
    await relay.closed;
    expect(received).toEqual([]);
  });

  it('rejects, closing the port, when the host refuses the socket', async () => {
    const { socketPath } = await host({ refuse: true });
    const { port1, port2 } = new MessageChannel();
    const portClosed = closedOf(port2);
    await expect(
      openRelay({
        socketPath,
        sessionId: 'nobody',
        port: relayPortOf(port1),
        log: () => undefined,
      }),
    ).rejects.toThrow(/refused the socket for nobody \(401\)/);
    await portClosed;
  });

  it('names a Unix socket and the session in its URL', () => {
    expect(machineSocketUrl('/tmp/consola-abc/host.sock', 'c0ffee')).toBe(
      'ws+unix:///tmp/consola-abc/host.sock:/ws?orchestrationProtocol=2&frameParts=1&session=c0ffee',
    );
  });
});
