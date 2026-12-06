import { createHash, timingSafeEqual } from 'node:crypto';
import { RUNNER_SOCKET_FRAME_LIMIT_BYTES, readRunnerMessage } from '@consola/runner-protocol';
import type {
  CellMessage,
  ReadResult,
  RecordBatch,
  RecordSeal,
  RunnerHello,
  RunnerMessage,
  SessionUpdate,
} from '@consola/runner-protocol';
import { createNodeWebSocket } from '@hono/node-ws';
import type { NodeWebSocket } from '@hono/node-ws';
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { WSContext, WSEvents } from 'hono/ws';
import { belongsToRunner, isEnded } from '../../domain/cloudSession.js';
import { applyRunnerUpdate } from '../../application/cloudSessions.js';
import type {
  ConversationRecordStore,
  Offer,
  RecordCopyPorts,
  RunnerChannel,
  RunnerUpdatePorts,
  SandboxLinkStore,
  SessionStartRequest,
} from '../../application/ports.js';
import { runnerConnected } from '../../application/runners.js';
import { keepSandboxLink } from '../../application/sandboxLinks.js';
import {
  receiveRecordMessage,
  sealUnclaimedRecords,
  socketWriter,
} from '../../application/sessionRecords.js';
import { noRunner } from './noRunner.js';

/** Where a workspace's runner opens its socket, with `Authorization: Bearer <RUNNER_SECRET>`. */
export const RUNNER_SOCKET_PATH = '/api/runner';

/**
 * The largest frame a runner may send, in bytes: the protocol's limit for the socket, which the
 * runner keeps too. Past it the socket closes with 1009 (Message Too Big) before the frame is
 * read, so a runner cannot fill the app's memory one frame at a time.
 */
export const RUNNER_FRAME_LIMIT_BYTES = RUNNER_SOCKET_FRAME_LIMIT_BYTES;

/**
 * The most of the runner's frames the app holds read and not yet handled, in bytes, as they came,
 * across all its sockets: 48 MiB. Every socket's messages wait in one queue, and a record's batch
 * can be 4 MiB, so past this the socket the frame came on is closed
 * (`RUNNER_SOCKET_CLOSE.backlogged`) rather than the queue left to grow with what one runner
 * sends. It is counted per runner, never per socket: a socket that closes leaves its frames in the
 * queue, still counted, and its runner's next socket sends what was not answered again.
 *
 * It is three times what a socket's runner kept of its records out unanswered on a connection,
 * 16 MiB (its `RECORD_IN_FLIGHT_MAX_BYTES`, gone from `@consola/runner` now that it copies each
 * record over the pool's calls, one message at a time): room for a window still waiting in the
 * queue, the probes it sent while its answers were overdue (one message a round), and, after the
 * socket drops and comes back, the next window while the last one's frames still wait. So an
 * honest runner never reached it.
 */
export const RUNNER_QUEUED_MAX_BYTES = 48 * 1024 * 1024;

/** Why the app closes a runner's socket. A runner reconnects after any but `replaced`. */
export const RUNNER_SOCKET_CLOSE = {
  /** Another socket of the same runner said hello, and serves the workspace now. */
  replaced: 4000,
  /** It sent more than the app holds queued of one runner (`RUNNER_QUEUED_MAX_BYTES`). */
  backlogged: 4001,
  /** The app is stopping (1001, Going Away). */
  shuttingDown: 1001,
  /** The app could not judge the runner's hello (1011, Internal Error): its next one is. */
  helloFailed: 1011,
} as const;

/** The POC's stand-in for enrolment (epic 13): one secret, one workspace, one pass key. */
export type RunnerSocketSettings = {
  /** The shared secret a runner presents. It is compared as a hash, and never logged. */
  secret: string;
  /** The one workspace the runner serves, whatever its `hello` says of itself. */
  workspaceId: string;
  /** The public half of the pass key, sent in every `session.start`. A public key, never a secret. */
  passPublicKeyPem: string;
};

export type RunnerSocket = {
  /** The `RunnerChannel` the use cases reach the runner through. */
  channel: RunnerChannel;
  /** `GET RUNNER_SOCKET_PATH`, for the composition to mount on the app, behind the front door. */
  routes: Hono;
  /** Hands the server's upgrades to the socket. Every upgrade goes to `routes`, and only it. */
  injectWebSocket: NodeWebSocket['injectWebSocket'];
  /** Closes every runner's socket, for an app that is stopping: a server waits on open sockets. */
  closeAll(): void;
};

/** One runner's socket, from its upgrade to its close. */
type Connection = {
  socket: WSContext | null;
  /** What its `hello` offered. Null until it says hello. */
  offer: Offer | null;
  /** True once its `hello` is judged: only then does the channel offer it to a person. */
  ready: boolean;
  /**
   * True once another socket's `hello` took its place: what it sent after that `hello` is dropped,
   * since the new socket's `hello` was judged instead. A socket that only closed is not replaced.
   */
  replaced: boolean;
  closed: boolean;
  /** Closed for sending more than the queue holds of its runner: what it sends after is dropped. */
  backlogged: boolean;
};

const digest = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/** The first line of an error and of each of its causes, for the log. */
function describe(error: unknown): string {
  const lines: string[] = [];
  let current = error;
  for (let depth = 0; current instanceof Error && depth < 3; depth += 1) {
    const line = current.message.split('\n')[0]?.trim();
    if (line) lines.push(line);
    current = current.cause;
  }
  return lines.join(': ') || 'an unexpected error';
}

/** What a frame holds, read as the protocol has it: text, JSON, and a runner message. */
function readFrame(data: unknown): ReadResult<RunnerMessage> {
  if (typeof data !== 'string') return { ok: false, reason: 'it is not text' };
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return { ok: false, reason: 'it is not JSON' };
  }
  return readRunnerMessage(json);
}

/**
 * The runner's connection: `GET RUNNER_SOCKET_PATH`, upgraded to a WebSocket (`@hono/node-ws`)
 * once the runner's secret is checked, and the `RunnerChannel` over it.
 *
 * - **The secret** is compared in constant time, as SHA-256 hashes, so neither its contents nor
 *   its length shows in how long a refusal takes. Anything else (no header, another scheme, a
 *   wrong secret, or none configured) is 401 before the upgrade. Neither secret is ever logged.
 * - **One workspace.** The runner serves `settings.workspaceId` alone; its `hello` names only
 *   itself. A second socket's `hello` replaces the first, which closes (`replaced`).
 * - **`hello` first**, judged by `runnerConnected` before the offer is out, so no person's start
 *   lands among the sessions it judges. Then each `session.stop` it asks for is sent.
 * - **One queue.** Every socket's messages are handled one at a time, in the order the app
 *   read them, whichever socket they came on: a later socket's `hello` is judged only once
 *   everything an earlier socket sent is applied or dropped. At most `RUNNER_QUEUED_MAX_BYTES`
 *   of the runner's frames wait in it, across all its sockets, measured before they are parsed:
 *   the socket whose frame would pass it is closed (`backlogged`, 4001) and what it sends after
 *   is never read.
 * - **Updates** reach `applyRunnerUpdate`, those of a socket that has since closed included,
 *   unless another socket's `hello` came first. What cannot be read is logged with its reason
 *   alone, never the frame, and dropped, unanswered; the socket stays open.
 * - **A record's batches and seal** reach `receiveRecordMessage` under the same rule, and its
 *   answer (an ack, a resend or a refusal) goes back on the socket they came on, once what it
 *   answers is kept. A store that fails answers nothing: the runner sends them again. As a
 *   `hello` is judged, the records no runner will seal are sealed (`sealUnclaimedRecords`).
 *
 * With `settings` null (no runner configured), every request is 401 and no runner connects.
 */
export function createRunnerSocket(deps: {
  settings: RunnerSocketSettings | null;
  ports: RunnerUpdatePorts;
  /** Where each session's record is kept as its runner copies it out. */
  records: ConversationRecordStore;
  /** Where each session's sandbox links are kept as its runner reports them (42.49, CON-217). */
  links: SandboxLinkStore;
  report?: (line: string) => void;
  /** `RUNNER_QUEUED_MAX_BYTES` unless a test lowers it. */
  queuedMaxBytes?: number;
}): RunnerSocket {
  const { settings, ports } = deps;
  const queuedMaxBytes = deps.queuedMaxBytes ?? RUNNER_QUEUED_MAX_BYTES;
  const report = deps.report ?? ((line: string) => console.error(line));
  const recordPorts: RecordCopyPorts = {
    sessions: ports.sessions,
    clock: ports.clock,
    records: deps.records,
    report,
    sha256: (bytes) => createHash('sha256').update(bytes).digest('hex'),
  };
  const routes = new Hono();
  const nodeWebSocket = createNodeWebSocket({ app: routes });
  // `@hono/node-ws` makes its server with ws's own limit, 100 MiB; ws reads this at each upgrade.
  nodeWebSocket.wss.options.maxPayload = RUNNER_FRAME_LIMIT_BYTES;

  const open = new Set<Connection>();
  /** The newest socket that said hello: the one that serves the workspace, once it is ready. */
  let latest: Connection | null = null;
  /**
   * Every socket's messages, one after another, in the order the app read them. One queue for
   * them all, since the app serves one workspace's runner: an end a socket said before it closed
   * is applied before the runner's next `hello` is judged, which would otherwise take that
   * session, no longer listed, for one lost in a restart.
   */
  let queue: Promise<void> = Promise.resolve();
  /**
   * What of the runner's frames waits in `queue`, read and not yet handled, in bytes as they came.
   * The secret admits one runner, so every socket is its: one that closed leaves its frames here,
   * counted, while the next one sends what was not answered again.
   */
  let queuedBytes = 0;

  const secretDigest = settings ? digest(settings.secret) : null;
  const admits = (authorization: string | undefined): boolean => {
    if (!secretDigest) return false;
    const presented = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1];
    // Compared even when nothing was presented, so a refusal takes as long either way.
    const matches = timingSafeEqual(digest(presented ?? ''), secretDigest);
    return matches && presented !== undefined;
  };

  function send(connection: Connection, message: CellMessage): void {
    if (connection.closed || connection.socket?.readyState !== 1) {
      throw new Error("the runner's socket is not open");
    }
    connection.socket.send(JSON.stringify(message));
  }

  function close(connection: Connection, code: number, reason: string): void {
    if (latest === connection) latest = null;
    connection.socket?.close(code, reason);
  }

  /** The runner's ready socket, if it is `runnerId`'s. */
  const readyFor = (runnerId: string): Connection | null =>
    latest?.ready && latest.offer?.runnerId === runnerId ? latest : null;

  async function hello(
    connection: Connection,
    message: RunnerHello,
    { workspaceId }: RunnerSocketSettings,
  ) {
    if (connection.offer) {
      report("The cell dropped a second hello on one runner's socket.");
      return;
    }
    connection.offer = {
      runnerId: message.runnerId,
      repositories: [...message.repositories],
      harnesses: [...message.harnesses],
    };
    // From now on this socket is the runner's: an older one is closed, and no start goes out
    // until the sessions the hello lists are judged.
    const previous = latest;
    latest = connection;
    if (previous && previous !== connection) {
      previous.replaced = true;
      close(previous, RUNNER_SOCKET_CLOSE.replaced, 'another socket of the runner said hello');
    }

    let stop: string[];
    try {
      ({ stop } = await runnerConnected(ports, workspaceId, message));
      // Only now, as the hello is judged: the records of its sessions no runner will seal.
      await sealUnclaimedRecords(recordPorts, { workspaceId, runnerId: message.runnerId }, message);
    } catch (error) {
      report(`The cell could not judge a runner's hello: ${describe(error)}`);
      close(connection, RUNNER_SOCKET_CLOSE.helloFailed, 'the cell could not judge the hello');
      return;
    }
    if (connection.closed || latest !== connection) return;
    try {
      for (const sessionId of stop) send(connection, { type: 'session.stop', sessionId });
    } catch {
      // Closed meanwhile: its next hello lists the same sessions, and is answered again.
      return;
    }
    // From here a person's stop reaches this socket (`connected` is not null). One that committed
    // while the hello was judged did not, and the judgement had read the session as live: look
    // again, so the runner never keeps a sandbox for a session the app considers ended. A stop
    // is always safe, so a session already answered above is simply answered again.
    connection.ready = true;
    const answered = new Set(stop);
    try {
      for (const sessionId of new Set(message.runningSessionIds)) {
        if (answered.has(sessionId) || connection.closed) continue;
        const session = await ports.sessions.find(sessionId);
        if (
          !session ||
          !belongsToRunner(session, { workspaceId, runnerId: message.runnerId }) ||
          isEnded(session.status)
        ) {
          send(connection, { type: 'session.stop', sessionId });
        }
      }
    } catch {
      // Closed meanwhile, or unreadable: the runner's next hello is judged again.
    }
  }

  async function update(
    connection: Connection,
    message: SessionUpdate,
    { workspaceId }: RunnerSocketSettings,
  ) {
    if (!connection.offer) {
      report("The cell dropped a runner's update sent before its hello.");
      return;
    }
    // An update a socket sent before it closed still applies, unless another socket's hello came
    // first: the runner says each session's end as it stops, then closes, and counts the end heard
    // once the app has read it. Updates are compare-and-set and scoped to the runner, so a late
    // one never overwrites an end.
    if (connection.replaced || !connection.ready) {
      report("The cell dropped an update from a runner's socket that no longer serves it.");
      return;
    }
    const runner = { workspaceId, runnerId: connection.offer.runnerId };
    try {
      await applyRunnerUpdate(ports, (session) => belongsToRunner(session, runner), message);
      // A link rides beside the update's other fields, under the same rule: the session's own
      // runner, read again by `keepSandboxLink`.
      if (message.link !== undefined) {
        await keepSandboxLink(
          { ...ports, links: deps.links, report },
          (session) => belongsToRunner(session, runner),
          message.sessionId,
          message.link,
        );
      }
    } catch (error) {
      report(`The cell could not apply a runner's update: ${describe(error)}`);
    }
  }

  /**
   * A record's numbered message, under the rule an update is: dropped, unanswered, before the
   * socket's `hello`, or once another socket's took its place, since that `hello` was judged
   * instead and its runner sends the message again. The answer goes back on this socket, and only
   * once what it answers is kept; one that cannot be sent (the socket closed) is answered again
   * when the runner sends it again.
   */
  async function record(
    connection: Connection,
    message: RecordBatch | RecordSeal,
    { workspaceId }: RunnerSocketSettings,
  ) {
    if (!connection.offer) {
      report(`The cell dropped a runner's ${message.type} sent before its hello.`);
      return;
    }
    if (connection.replaced || !connection.ready) {
      report(`The cell dropped a ${message.type} from a runner's socket that no longer serves it.`);
      return;
    }
    let answer: CellMessage | 'lease-lost' | null;
    try {
      const runner = { workspaceId, runnerId: connection.offer.runnerId };
      answer = await receiveRecordMessage(recordPorts, socketWriter(runner), message);
    } catch (error) {
      // Kept nothing, or nothing it can answer for: the runner sends it again.
      report(`The cell could not keep a runner's ${message.type}: ${describe(error)}`);
      return;
    }
    // The socket's writes hold no lease, so none is ever lost: nothing to answer either way.
    if (answer === null || answer === 'lease-lost') return;
    try {
      send(connection, answer);
    } catch {
      // Closed meanwhile: the runner sends the message again, and is answered then.
    }
  }

  function events(settings: RunnerSocketSettings): WSEvents {
    const connection: Connection = {
      socket: null,
      offer: null,
      ready: false,
      replaced: false,
      closed: false,
      backlogged: false,
    };
    return {
      onOpen: (_event, socket) => {
        connection.socket = socket;
        open.add(connection);
      },
      onMessage: (event, socket) => {
        connection.socket = socket;
        if (connection.backlogged) return;
        // Measured before it is parsed: what waits is bounded as it came, across the runner's
        // sockets.
        const bytes = typeof event.data === 'string' ? Buffer.byteLength(event.data, 'utf8') : 0;
        if (queuedBytes + bytes > queuedMaxBytes) {
          connection.backlogged = true;
          report(
            `The cell closed a runner's socket that sent more than it holds queued of one runner (${queuedMaxBytes} bytes); the runner sends what was not answered again once it reconnects.`,
          );
          close(connection, RUNNER_SOCKET_CLOSE.backlogged, 'too much sent before it was answered');
          return;
        }
        const read = readFrame(event.data);
        if (!read.ok) {
          report(`The cell dropped a runner's message: ${read.reason}.`);
          return;
        }
        const message = read.value;
        queuedBytes += bytes;
        // A handler that throws must neither stop the later messages nor leave an unhandled
        // rejection (which ends the process): log the reason alone, never a body.
        queue = queue
          .then(() => {
            if (message.type === 'hello') return hello(connection, message, settings);
            if (message.type === 'session.update') return update(connection, message, settings);
            return record(connection, message, settings);
          })
          .catch((error: unknown) => {
            try {
              report(`The cell could not handle a runner's message: ${describe(error)}`);
            } catch {
              // Logging failed too: the socket still serves its next message.
            }
          })
          .finally(() => {
            queuedBytes -= bytes;
          });
      },
      onClose: () => {
        connection.closed = true;
        open.delete(connection);
        if (latest === connection) latest = null;
      },
      onError: (event) => {
        report(`A runner's socket failed: ${describe((event as { error?: unknown }).error)}`);
      },
    };
  }

  routes.get(RUNNER_SOCKET_PATH, (c: Context) => {
    if (!settings || !admits(c.req.header('authorization'))) {
      return c.json({ error: 'runner_refused' }, 401, { 'WWW-Authenticate': 'Bearer' });
    }
    if (c.req.header('upgrade')?.toLowerCase() !== 'websocket') {
      return c.json({ error: 'upgrade_required' }, 426, { Upgrade: 'websocket' });
    }
    return nodeWebSocket.upgradeWebSocket(c, events(settings), {
      onError: (error) => report(`A runner's socket handler failed: ${describe(error)}`),
    });
  });

  const channel: RunnerChannel = settings
    ? {
        connected(workspaceId) {
          const offer = latest?.ready ? latest.offer : null;
          if (workspaceId !== settings.workspaceId || !offer) return null;
          return {
            runnerId: offer.runnerId,
            repositories: [...offer.repositories],
            harnesses: [...offer.harnesses],
          };
        },
        async startSession(runnerId, request: SessionStartRequest) {
          const connection = readyFor(runnerId);
          if (!connection || request.workspaceId !== settings.workspaceId) {
            throw new Error('no such runner is connected');
          }
          send(connection, {
            type: 'session.start',
            sessionId: request.sessionId,
            workspaceId: request.workspaceId,
            // A session with no repository leaves the protocol's `repository` out.
            ...(request.repository !== null ? { repository: request.repository } : {}),
            harness: request.harness,
            passPublicKeyPem: settings.passPublicKeyPem,
            ...(request.agentRun ? { agentRun: request.agentRun } : {}),
          });
        },
        async stopSession(runnerId, sessionId) {
          const connection = readyFor(runnerId);
          if (!connection) throw new Error('no such runner is connected');
          send(connection, { type: 'session.stop', sessionId });
        },
      }
    : noRunner;

  return {
    channel,
    routes,
    injectWebSocket: (server) => nodeWebSocket.injectWebSocket(server),
    closeAll() {
      latest = null;
      for (const connection of open) {
        connection.socket?.close(RUNNER_SOCKET_CLOSE.shuttingDown, 'the cell is shutting down');
      }
    },
  };
}
