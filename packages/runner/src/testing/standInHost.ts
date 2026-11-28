// @effect-diagnostics nodeBuiltinImport:off - It stands in for a session's host: a port and stdout.
/**
 * A session's host, for the runner's tests: it stands in for `consola-host session`
 * (`@consola/host`) as a runner sees one, and runs no agent and no CLI. `localProvider.ts` runs it
 * for a sandbox's start script with the session command's flags (`session --pass-public-key <file>
 * --session-id <id> --harness <name> --port 0 --idle-minutes <n>`). It listens on loopback,
 * prints `{"type":"ready","port":<n>}` on stdout as the host does, a `HostLine` and nothing else,
 * and answers every request with 200 and the session's id. On SIGTERM or SIGINT it closes and
 * exits 0. A flag it does not know, a missing session id or a key file it cannot read is a start
 * failure: a line on stderr, exit 1, nothing on stdout.
 */
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import type { HostLine } from '@consola/runner-protocol';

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
        'pass-public-key': { type: 'string' },
        'session-id': { type: 'string' },
        harness: { type: 'string' },
        port: { type: 'string' },
        'idle-minutes': { type: 'string' },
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

const say = (line: HostLine) => process.stdout.write(`${JSON.stringify(line)}\n`);

const server = createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ sessionId }));
});
const stop = () => {
  server.close(() => process.exit(0));
  server.closeAllConnections();
};
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
server.listen(Number(values.port ?? '0'), '127.0.0.1', () => {
  say({ type: 'ready', port: (server.address() as AddressInfo).port });
});
