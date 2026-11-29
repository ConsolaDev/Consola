// A stand-in for the machine host (`@consola/host`'s `consola-machine-host`), which a desktop E2E
// test names in `CONSOLA_TEST_MACHINE_HOST`: main starts it as it starts the host, on Electron's
// own Node, with `--state-dir <dir> --socket <path> --end-with-stdin`.
//
// It keeps the host's wire as main reads it: one ready line on stdout; `POST /machine/sessions`
// answers `201` with the session (each open is written to `<state-dir>/opens.jsonl`, so the test
// reads what main built); `DELETE /machine/sessions/<id>` answers `204`; `GET /ws?session=<id>`
// is a socket that answers the client's `Ping` with `Pong` and writes every other frame to
// `<state-dir>/frames.jsonl`. It stops on SIGTERM, and once its stdin ends. Its pid is in
// `<state-dir>/pid`.
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { WebSocketServer } = require('ws');

const argv = process.argv.slice(2);
const option = (name) => {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
};
const stateDir = option('--state-dir');
const socketPath = option('--socket');
if (!stateDir || !socketPath || !argv.includes('--end-with-stdin')) {
  process.stderr.write(`machine host stand-in: unexpected arguments ${JSON.stringify(argv)}\n`);
  process.exit(2);
}
fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
fs.rmSync(socketPath, { force: true });
fs.writeFileSync(path.join(stateDir, 'pid'), String(process.pid));
const append = (file, value) =>
  fs.appendFileSync(path.join(stateDir, file), `${JSON.stringify(value)}\n`);

const sessions = new Map();
const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://machine-host');
  if (request.method === 'POST' && url.pathname === '/machine/sessions') {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => {
      body += chunk;
    });
    request.on('end', () => {
      const open = JSON.parse(body);
      append('opens.jsonl', open);
      const session = {
        sessionId: open.sessionId,
        harnessId: open.harness.id,
        instanceId: `${open.folderAnswer === 'no' ? 'nofolder' : 'harness'}-${open.harness.id}`,
        cwd: open.cwd,
      };
      sessions.set(open.sessionId, session);
      response.writeHead(201, { 'content-type': 'application/json' });
      response.end(JSON.stringify(session));
    });
    return;
  }
  if (request.method === 'DELETE' && url.pathname.startsWith('/machine/sessions/')) {
    const id = decodeURIComponent(url.pathname.slice('/machine/sessions/'.length));
    response.writeHead(sessions.delete(id) ? 204 : 404);
    response.end();
    return;
  }
  response.writeHead(404);
  response.end();
});

const sockets = new WebSocketServer({ noServer: true });
server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url ?? '/', 'http://machine-host');
  const id = url.searchParams.get('session');
  if (url.pathname !== '/ws' || !id || !sessions.has(id)) {
    socket.destroy();
    return;
  }
  sockets.handleUpgrade(request, socket, head, (ws) => {
    ws.on('message', (data) => {
      const text = data.toString('utf8');
      if (JSON.parse(text)._tag === 'Ping') {
        ws.send(JSON.stringify({ _tag: 'Pong' }));
        return;
      }
      append('frames.jsonl', { session: id, frame: text });
    });
  });
});

let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  for (const client of sockets.clients) client.terminate();
  server.close(() => {
    fs.rmSync(socketPath, { force: true });
    process.exit(0);
  });
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
process.stdin.on('end', stop);
process.stdin.on('close', stop);
process.stdin.resume();

server.listen(socketPath, () => {
  fs.chmodSync(socketPath, 0o600);
  process.stdout.write(`${JSON.stringify({ type: 'ready', socket: socketPath })}\n`);
});
