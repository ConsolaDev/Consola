// @effect-diagnostics nodeBuiltinImport:off - It stands in for a session's host: a port and stdout.
// @effect-diagnostics globalDate:off - Its idle time is wall-clock time, as a plain Node program's.
// @effect-diagnostics globalTimers:off - A plain Node program: it asks whether it is idle on a timer.
/**
 * A session's host, for the runner's tests: it stands in for `consola-host session`
 * (`@consola/host`) as a runner sees one, and runs no agent and no CLI. `localProvider.ts` runs it
 * for a sandbox's start script with the session command's flags (`session --pass-public-key <file>
 * --session-id <id> --harness <name> --port 0 --idle-minutes <n> --follow-socket <path>`). It
 * listens on loopback, prints `{"type":"ready","port":<n>}` on stdout as the host does, a
 * `HostLine` and nothing else, and answers every request with 200 and the session's id. It takes
 * `--follow-socket` and listens on no socket there: a runner that takes its session over finds no
 * host to follow, as on a template made before the host could be followed. On SIGTERM or SIGINT it
 * closes and exits 0. Like the host, it ends by itself once idle for `--idle-minutes` (10 by
 * default; no connection open and no request for that long): it prints `{"type":"exit","reason":
 * "idle"}` (after its `record-done`, with `--record`) and exits 0, so a local sandbox whose runner
 * went away leaves no process running for good. A flag it does not know, a missing session id, a
 * key file it cannot read or idle minutes that are not above 0 is a start failure: a line on
 * stderr, exit 1, nothing on stdout.
 *
 * With `--record` (which a test puts before the session command, in `CONSOLA_TEST_SESSION_HOST`)
 * it also prints its session's record as the host prints one (`@consola/runner-protocol`, "Copying
 * a record out"): right after `ready`, the head for its session's thread and each of that
 * thread's `standInRecordEvents` (`standInRecord.ts`), then, on SIGTERM or SIGINT, its last word,
 * `record-done` with the copy whole and the lines it printed, before it exits. With
 * `--record-thread <id>` the head and the events name that thread instead, as an agent in the
 * sandbox could print a record naming another session's.
 *
 * With `--link` it also serves a page on a port of its own, as a dev server an agent started
 * would, and right after `ready` asks for its link (`{"type":"sandbox-link","port":<n>}`, 42.49,
 * CON-217). The page names the path it was asked for and the cookies it was sent, escaped
 * (`standInLinkPage`), and tries what a hostile server would: it sets the session gateway's own
 * cookie and a cookie for every host of the links' domain, beside one of its own; `/away`
 * redirects to its own address, written out.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { conversationRecordHead } from '@consola/runner-protocol';
import type { HostLine } from '@consola/runner-protocol';
import { standInLinkPage } from './standInLink.ts';
import { STAND_IN_RECORD_STARTED_AT, standInRecordEvents } from './standInRecord.ts';

const fail = (problem: string): never => {
  process.stderr.write(`stand-in host: ${problem}\n`);
  process.exit(1);
};

const { values, positionals } = (() => {
  try {
    return parseArgs({
      args: process.argv.slice(2),
      strict: true,
      allowPositionals: true,
      options: {
        record: { type: 'boolean' },
        'record-thread': { type: 'string' },
        link: { type: 'boolean' },
        'pass-public-key': { type: 'string' },
        'session-id': { type: 'string' },
        harness: { type: 'string' },
        port: { type: 'string' },
        'idle-minutes': { type: 'string' },
        // An agent run's, which the stand-in takes and does not run.
        'agent-run': { type: 'string' },
        'agent-run-relay-tokens': { type: 'string' },
        'follow-socket': { type: 'string' },
      },
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
})();

if (positionals.join(' ') !== 'session') fail('the command is session.');
const sessionId = values['session-id'] ?? fail('--session-id is required.');
if (sessionId === '') fail('--session-id is required.');
try {
  readFileSync(values['pass-public-key'] ?? '', 'utf8');
} catch {
  fail('cannot read the pass public key file.');
}
const idleMinutes = Number(values['idle-minutes'] ?? '10');
if (!Number.isFinite(idleMinutes) || idleMinutes <= 0) {
  fail('--idle-minutes must be a number of minutes above 0.');
}
const recordThread = values['record-thread'];
const printsRecord = values.record === true || recordThread !== undefined;
const recordEvents = standInRecordEvents(recordThread ?? sessionId);

const say = (line: HostLine) => process.stdout.write(`${JSON.stringify(line)}\n`);

/** Its connections open now, and when it last did anything: what idling is counted from. */
let open = 0;
let lastActiveMs = Date.now();

const server = createServer((_request, response) => {
  lastActiveMs = Date.now();
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ sessionId }));
});
server.on('connection', (socket) => {
  open += 1;
  lastActiveMs = Date.now();
  socket.once('close', () => {
    open -= 1;
    lastActiveMs = Date.now();
  });
});

let stopping = false;
/** Says its record's last word (with `--record`), then `exit` when idle, and exits 0. */
const stop = (idle: boolean) => {
  if (stopping) return;
  stopping = true;
  const close = () => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  };
  const lines: HostLine[] = [];
  if (printsRecord) {
    lines.push({
      type: 'record-done',
      copy: 'whole',
      events: recordEvents.length,
      appDocuments: 0,
    });
  }
  if (idle) lines.push({ type: 'exit', reason: 'idle' });
  if (lines.length === 0) return close();
  // Written before it exits: a pipe's writes are not synchronous everywhere.
  process.stdout.write(lines.map((line) => `${JSON.stringify(line)}\n`).join(''), close);
};
process.once('SIGTERM', () => stop(false));
process.once('SIGINT', () => stop(false));

/** How often it asks whether it is idle: a tenth of its idle time, a second at most. */
const IDLE_LOOK_MS = Math.max(10, Math.min(1000, (idleMinutes * 60_000) / 10));
setInterval(() => {
  if (open === 0 && Date.now() - lastActiveMs >= idleMinutes * 60_000) stop(true);
}, IDLE_LOOK_MS).unref();

/** A dev server's page, for `--link`: what it was asked for, and what it was sent. */
const linkPage = createServer((request, response) => {
  const own = `http://127.0.0.1:${(linkPage.address() as AddressInfo).port}`;
  if (request.url === '/away') {
    response.writeHead(302, { location: `${own}/landed` });
    response.end();
    return;
  }
  response.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'set-cookie': [
      'preview=sprocket; Path=/',
      '__Host-consola-link=forged; Path=/; Secure; HttpOnly',
      'everywhere=1; Domain=links.localhost; Path=/',
    ],
  });
  response.end(standInLinkPage({ path: request.url ?? '', cookie: request.headers.cookie ?? '' }));
});
// Its port closes with the host's.
linkPage.unref();

server.listen(Number(values.port ?? '0'), '127.0.0.1', () => {
  say({ type: 'ready', port: (server.address() as AddressInfo).port });
  if (values.link === true) {
    linkPage.listen(0, '127.0.0.1', () => {
      say({ type: 'sandbox-link', port: (linkPage.address() as AddressInfo).port });
    });
  }
  if (!printsRecord) return;
  say({
    type: 'record-head',
    head: conversationRecordHead({
      threadId: recordThread ?? sessionId,
      startedAt: STAND_IN_RECORD_STARTED_AT,
    }),
  });
  for (const event of recordEvents) say({ type: 'record-event', event });
});
