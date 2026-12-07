// @effect-diagnostics nodeBuiltinImport:off - It stands in for the cell: a port of loopback.
// @effect-diagnostics globalDate:off - A lease's expiry is wall-clock seconds, as the cell's is.
// @effect-diagnostics globalTimers:off - Plain Node: a held poll is answered 204 on Node's timer.
/**
 * The cell's runner routes, for the runner's tests and its smoke tool: a stand-in for cloud-api's
 * shared pool ("Cloud · Design: Shared runner pools",
 * https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38) on a free port
 * of loopback, which a runner reaches with `--api-url http://127.0.0.1:<port>`. It answers the eight
 * routes (`GET /api/runner/work`; `POST /api/runner/sessions/{id}/claim`, `renew`, `update`,
 * `record/batches`, `record/seal`, `release` and `give-up`) as cloud-api answers them, and reads
 * every call with the protocol's readers (`readWorkQuery`, `readLeaseCall`, `readUpdateCall`,
 * `readBatchCall`, `readSealCall`, `readGiveUpCall`), keeping what each read in `calls`, in order.
 *
 * - **The pool's token, and cloud-api's limits.** A call whose bearer is not `token` is answered
 *   401 (`runner_refused`); a body over cloud-api's limit for its route 413 (`too_large`: 64 KiB
 *   for a claim, a renewal, a seal or a release, `SESSION_UPDATE_MAX_BYTES` for an update,
 *   `CONVERSATION_RECORD_BATCH_MAX_BYTES` and 64 KiB more for a batch, as
 *   `apps/cloud-api/src/company/adapters/http/runner.ts` reads them); one without a JSON content
 *   type 415 (`unsupported_media_type`); and one that is not JSON, or that its reader refuses, 400
 *   (`invalid_request`). Each is kept in `refusals`, as its route and why, never a body.
 * - **The work.** `offerStart` and `stop` queue work; a poll answers the oldest that fits (a start
 *   only while the poll has a slot), or is held until some is queued or `pollHoldMs` passes, then
 *   204. A poll its runner gave up is never answered.
 * - **The lease.** A claim at the number its start was offered at is answered the session's start,
 *   its model key and its git token, with a lease of `LEASE_SECONDS` from now; the same claim made
 *   again is answered the same. Any other claim is 409 `lease_taken`, or 410 for a session never
 *   offered. A give-up of that claim lets the lease go, as a release does. The claim hands out what
 *   the test gave it unread, so a test can hand out one the runner cannot read. A renewal says `stop` once the session was asked to stop. Every call at another
 *   number, or after the release, is 409 `lease_lost`.
 * - **The record.** Every batch and seal is acknowledged at its own number; the stand-in keeps no
 *   record but the calls.
 * - **A cell that is away.** A route in `unavailable` is answered 503 (`unavailable`), its call
 *   still read and kept, and nothing about the session changed, as cloud-api answers when its
 *   database does not.
 *
 * Where it is looser than cloud-api: it keeps no record, so it acknowledges every batch and seal
 * at its own number and never answers `record.resend` or `record.refused`, nor checks a batch's
 * number against the last it holds; it lets a lease run past its expiry (no sweep, no takeover,
 * no `runner_lost`), never ends a session it was not asked to stop, brings no fresh git token on a
 * renewal, and counts no workspace's slots. A test that needs one of those needs cloud-api
 * (`@consola/cloud-session-e2e`).
 *
 * Nothing here is a credential: the token, keys and tokens are the caller's made-up ones.
 */
import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import {
  CONVERSATION_RECORD_BATCH_MAX_BYTES,
  LEASE_SECONDS,
  readBatchCall,
  readGiveUpCall,
  readLeaseCall,
  readSealCall,
  readUpdateCall,
  readWorkQuery,
  SESSION_UPDATE_MAX_BYTES,
  WORK_POLL_SECONDS,
} from '@consola/runner-protocol';
import type {
  BatchCall,
  GitToken,
  GiveUpCall,
  LeaseCall,
  ReadResult,
  RunnerWork,
  SealCall,
  SessionStart,
  UpdateCall,
  WorkQuery,
} from '@consola/runner-protocol';

/** What a runner sent the stand-in, as the protocol's readers read it, in the order it came. */
export type CellCall =
  | { readonly route: 'work'; readonly query: WorkQuery }
  | { readonly route: 'claim'; readonly sessionId: string; readonly call: LeaseCall }
  | { readonly route: 'renew'; readonly sessionId: string; readonly call: LeaseCall }
  | { readonly route: 'update'; readonly sessionId: string; readonly call: UpdateCall }
  | { readonly route: 'batch'; readonly sessionId: string; readonly call: BatchCall }
  | { readonly route: 'seal'; readonly sessionId: string; readonly call: SealCall }
  | { readonly route: 'release'; readonly sessionId: string; readonly call: LeaseCall }
  | { readonly route: 'giveUp'; readonly sessionId: string; readonly call: GiveUpCall };

/** What a claim of a session's start brings the runner, besides its lease. */
export type StandInClaim = {
  readonly start: SessionStart;
  /** The workspace's model key (made up: `isModelKey`). */
  readonly modelKey: string;
  /** A token for the start's repository, exactly when it names one (made up). */
  readonly gitToken: GitToken | null;
};

export type StandInCellOptions = {
  /** The pool's token, the runner's `CONSOLA_RUNNER_SECRET`. */
  readonly token: string;
  /** How long a poll with no work is held before 204: `WORK_POLL_SECONDS` unless a test says. */
  readonly pollHoldMs?: number;
};

/** A session offered to a runner: its claim, the lease it was offered at, and where it stands. */
type Offered = {
  readonly claim: StandInClaim;
  readonly lease: number;
  claimedBy: string | null;
  leaseExpiresAt: number;
  stopAsked: boolean;
  released: boolean;
};

/** A poll the stand-in holds: its runner's room, and how to answer it. */
type HeldPoll = { readonly slots: number; readonly answer: (work: RunnerWork | null) => void };

/** The most of a claim's, a renewal's, a seal's or a release's body cloud-api reads, in bytes. */
const LEASE_CALL_MAX_BYTES = 64 * 1024;

/** The most of a body cloud-api reads for a session route, in bytes (its `runner.ts`). */
const bodyMaxBytes = (route: string): number => {
  if (route === 'update') return SESSION_UPDATE_MAX_BYTES;
  if (route === 'record/batches') return CONVERSATION_RECORD_BATCH_MAX_BYTES + 64 * 1024;
  return LEASE_CALL_MAX_BYTES;
};

/** `application/json`, with or without parameters (`; charset=utf-8`), as cloud-api takes it. */
const isJson = (contentType: string | undefined): boolean =>
  /^application\/json\s*(?:;|$)/i.test(contentType ?? '');

const SESSION_ROUTE =
  /^\/api\/runner\/sessions\/([^/]+)\/(claim|renew|update|record\/batches|record\/seal|release|give-up)$/;

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

export class StandInCell {
  /** Every call the stand-in read, in order. */
  readonly calls: CellCall[] = [];
  /** Every call it refused, as its route and why: never its body. */
  readonly refusals: string[] = [];
  /** The routes it answers 503, each call read and kept first: a test adds to it. */
  readonly unavailable = new Set<CellCall['route']>();
  private readonly options: StandInCellOptions;
  private readonly server: Server;
  private readonly offered = new Map<string, Offered>();
  private readonly queued: RunnerWork[] = [];
  private readonly polls = new Set<HeldPoll>();
  private readonly listeners = new Set<(call: CellCall) => void>();
  private address = '';

  constructor(options: StandInCellOptions) {
    this.options = options;
    this.server = createServer((request, response) => this.handle(request, response));
  }

  /** Listens on a free port of loopback: answers the address a runner's `--api-url` takes. */
  async listen(): Promise<string> {
    await new Promise<void>((ready) => this.server.listen(0, '127.0.0.1', ready));
    const bound = this.server.address();
    if (bound === null || typeof bound === 'string') throw new Error('The cell could not listen.');
    this.address = `http://127.0.0.1:${bound.port}`;
    return this.address;
  }

  get url(): string {
    return this.address;
  }

  /** Offers `claim`'s session to the next poll with a slot, at lease `lease`. */
  offerStart(claim: StandInClaim, lease = 1): void {
    const sessionId = claim.start.sessionId;
    this.offered.set(sessionId, {
      claim,
      lease,
      claimedBy: null,
      leaseExpiresAt: 0,
      stopAsked: false,
      released: false,
    });
    this.queue({ kind: 'start', sessionId, lease, takeover: false });
  }

  /** Asks the runner that holds `sessionId` to stop it: on its next poll, and every renewal. */
  stop(sessionId: string): void {
    const session = this.offered.get(sessionId);
    if (session === undefined) return;
    session.stopAsked = true;
    this.queue({ kind: 'stop', sessionId, lease: session.lease });
  }

  /** Calls `listener` with each call the stand-in reads, from now on. */
  onCall(listener: (call: CellCall) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Answers every held poll 204, closes every connection and stops listening. */
  async close(): Promise<void> {
    for (const poll of [...this.polls]) poll.answer(null);
    this.server.closeAllConnections();
    await new Promise<void>((done) => this.server.close(() => done()));
  }

  private queue(work: RunnerWork): void {
    this.queued.push(work);
    for (const poll of [...this.polls]) {
      const next = this.nextFor(poll.slots);
      if (next === null) continue;
      poll.answer(next);
    }
  }

  /** Takes the oldest queued work a poll with `slots` free can take, or null. */
  private nextFor(slots: number): RunnerWork | null {
    const index = this.queued.findIndex((work) => work.kind === 'stop' || slots > 0);
    if (index === -1) return null;
    const [work] = this.queued.splice(index, 1);
    return work ?? null;
  }

  /** Keeps `call`; answers whether the stand-in is away for its route. */
  private heard(call: CellCall): boolean {
    this.calls.push(call);
    for (const listener of this.listeners) listener(call);
    return this.unavailable.has(call.route);
  }

  private authorized(request: IncomingMessage): boolean {
    const expected = Buffer.from(`Bearer ${this.options.token}`);
    const given = Buffer.from(request.headers.authorization ?? '');
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  private handle(request: IncomingMessage, response: ServerResponse): void {
    const url = new URL(request.url ?? '/', 'http://cell');
    const answer = (status: number, json?: unknown) => {
      if (response.writableEnded || response.destroyed) return;
      if (json === undefined) {
        response.writeHead(status, { 'cache-control': 'no-store' });
        response.end();
        return;
      }
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(json));
    };
    const refuse = (route: string, status: number, error: string, why: string) => {
      this.refusals.push(`${route}: ${why}`);
      answer(status, { error });
    };
    if (!this.authorized(request)) {
      request.resume();
      refuse(url.pathname, 401, 'runner_refused', 'not the pool token');
      return;
    }
    if (request.method === 'GET' && url.pathname === '/api/runner/work') {
      request.resume();
      this.work(url, response, answer, refuse);
      return;
    }
    const matched = SESSION_ROUTE.exec(url.pathname);
    if (request.method !== 'POST' || matched === null) {
      request.resume();
      refuse(url.pathname, 404, 'not_found', 'no such route');
      return;
    }
    const sessionId = decodeURIComponent(matched[1] ?? '');
    const route = matched[2] ?? '';
    const limit = bodyMaxBytes(route);
    const chunks: Buffer[] = [];
    let size = 0;
    request.on('data', (chunk: Buffer) => {
      size += chunk.byteLength;
      if (size <= limit) chunks.push(chunk);
    });
    request.on('end', () => {
      if (size > limit) {
        refuse(route, 413, 'too_large', `the body is over ${limit} bytes`);
        return;
      }
      if (!isJson(request.headers['content-type'])) {
        refuse(route, 415, 'unsupported_media_type', 'the body is not application/json');
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        refuse(route, 400, 'invalid_request', 'the body is not JSON');
        return;
      }
      this.session(route, sessionId, json, answer, refuse);
    });
  }

  private work(
    url: URL,
    response: ServerResponse,
    answer: (status: number, json?: unknown) => void,
    refuse: (route: string, status: number, error: string, why: string) => void,
  ): void {
    const read = readWorkQuery(Object.fromEntries(url.searchParams));
    if (!read.ok) {
      refuse('work', 400, 'invalid_request', read.reason);
      return;
    }
    if (this.heard({ route: 'work', query: read.value })) {
      answer(503, { error: 'unavailable' });
      return;
    }
    const now = this.nextFor(read.value.slots);
    if (now !== null) {
      answer(200, now);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll: HeldPoll = {
      slots: read.value.slots,
      answer: (work) => {
        this.polls.delete(poll);
        clearTimeout(timer);
        if (work === null) answer(204);
        // A poll its runner gave up takes nothing: the work waits for the next.
        else if (response.destroyed || response.writableEnded) this.queued.unshift(work);
        else answer(200, work);
      },
    };
    timer = setTimeout(
      () => poll.answer(null),
      this.options.pollHoldMs ?? WORK_POLL_SECONDS * 1000,
    );
    response.on('close', () => {
      this.polls.delete(poll);
      clearTimeout(timer);
    });
    this.polls.add(poll);
  }

  private session(
    route: string,
    sessionId: string,
    json: unknown,
    answer: (status: number, json?: unknown) => void,
    refuse: (route: string, status: number, error: string, why: string) => void,
  ): void {
    const reading = <T>(read: ReadResult<T>, act: (value: T) => void): void => {
      if (read.ok) act(read.value);
      else refuse(route, 400, 'invalid_request', read.reason);
    };
    const session = this.offered.get(sessionId);
    /** The session, when its lease is `call`'s: claimed by its runner, at its number, not let go. */
    const heldBy = (call: LeaseCall): Offered | null =>
      session !== undefined &&
      !session.released &&
      session.claimedBy === call.runnerId &&
      session.lease === call.lease
        ? session
        : null;
    const lost = () => answer(409, { error: 'lease_lost' });
    const away = () => answer(503, { error: 'unavailable' });

    if (route === 'claim') {
      reading(readLeaseCall(json), (call) => {
        if (this.heard({ route: 'claim', sessionId, call })) return away();
        if (session === undefined) return answer(410, { error: 'session_ended' });
        const again = session.claimedBy === call.runnerId && !session.released;
        if (call.lease !== session.lease || (session.claimedBy !== null && !again)) {
          return answer(409, { error: 'lease_taken' });
        }
        session.claimedBy = call.runnerId;
        session.leaseExpiresAt = nowSeconds() + LEASE_SECONDS;
        answer(200, {
          lease: session.lease,
          leaseExpiresAt: session.leaseExpiresAt,
          start: session.claim.start,
          modelKey: session.claim.modelKey,
          gitToken: session.claim.gitToken,
          takeover: null,
        });
      });
    } else if (route === 'renew') {
      reading(readLeaseCall(json), (call) => {
        if (this.heard({ route: 'renew', sessionId, call })) return away();
        const held = heldBy(call);
        if (held === null) return lost();
        held.leaseExpiresAt = nowSeconds() + LEASE_SECONDS;
        answer(200, { leaseExpiresAt: held.leaseExpiresAt, stop: held.stopAsked });
      });
    } else if (route === 'update') {
      reading(readUpdateCall(json, sessionId), (call) => {
        if (this.heard({ route: 'update', sessionId, call })) return away();
        if (heldBy(call) === null) return lost();
        answer(204);
      });
    } else if (route === 'record/batches') {
      reading(readBatchCall(json, sessionId), (call) => {
        if (this.heard({ route: 'batch', sessionId, call })) return away();
        if (heldBy(call) === null) return lost();
        answer(200, { type: 'record.ack', sessionId, sequence: call.batch.sequence });
      });
    } else if (route === 'record/seal') {
      reading(readSealCall(json, sessionId), (call) => {
        if (this.heard({ route: 'seal', sessionId, call })) return away();
        if (heldBy(call) === null) return lost();
        answer(200, { type: 'record.ack', sessionId, sequence: call.seal.sequence });
      });
    } else if (route === 'give-up') {
      reading(readGiveUpCall(json), (call) => {
        if (this.heard({ route: 'giveUp', sessionId, call })) return away();
        // The stand-in answers a claim at the number it was offered: the give-up names that one.
        const held = heldBy(call);
        if (held === null) return lost();
        held.released = true;
        answer(204);
      });
    } else {
      reading(readLeaseCall(json), (call) => {
        if (this.heard({ route: 'release', sessionId, call })) return away();
        const held = heldBy(call);
        if (held === null) return lost();
        held.released = true;
        answer(204);
      });
    }
  }
}
