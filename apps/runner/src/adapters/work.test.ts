import type {
  GiveUpCall,
  Harness,
  LeaseCall,
  Renewal,
  RunnerWork,
  SessionClaim,
  SessionStart,
  SessionUpdate,
  Takeover,
  UpdateCall,
  WorkQuery,
} from '@consola/runner-protocol';
import { memoryLog } from '@consola/logging/testing';
import * as Deferred from 'effect/Deferred';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import type * as Scope from 'effect/Scope';
import { describe, expect, it, vi } from 'vite-plus/test';
import { LeaseBook } from '../core/leases.ts';
import { effectLog } from '../core/log.ts';
import { makeSessionSecrets } from '../core/sessionSecrets.ts';
import type { SecretSource, SessionSecrets } from '../core/sessionSecrets.ts';
import { CellUnreachable } from './cellApi.ts';
import type { CellApi } from './cellApi.ts';
import { makeUpdateSender, makeWork, RENEWAL_UNREADABLE, UPDATES_HELD_MAX } from './work.ts';
import { madeUpGitToken } from '../testing/gitTokens.ts';
import type { CopyState, SandboxSessions, Say, UnsaidEnd, Work, WorkTiming } from './work.ts';

const RUNNER_ID = 'runner-sprocket';
const POOL_TOKEN = 'pool-token-sprocket-0123456789';
const MODEL_KEY = 'sk-ant-sprocket-model-key-0123';
const GIT_TOKEN = madeUpGitToken('claim');
const FRESH_TOKEN = madeUpGitToken('fresh');
const SECOND_TOKEN = madeUpGitToken('second');
const SECRETS = [POOL_TOKEN, MODEL_KEY, GIT_TOKEN, FRESH_TOKEN, SECOND_TOKEN];
const REPOSITORY = 'sprocket/catalog-portal';
const PEM = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAsprocket\n-----END PUBLIC KEY-----\n';

/** Milliseconds, so every test is over in a few seconds. */
const FAST: WorkTiming = {
  claimRetryFirstMs: 20,
  claimRetryMaxMs: 80,
  claimForMs: 2000,
  retryFirstMs: 20,
  retryMaxMs: 80,
  renewRetryMinMs: 40,
  renewRetryMaxMs: 160,
  lookMs: 20,
  gitTokenMarginMs: 90_000,
};

// The machine these run on is often loaded far past its cores: no test bounds how fast the work
// goes, only the order and the counts of what it does, with ceilings far above a quiet run's.
vi.setConfig({ testTimeout: 60_000 });

/** How long the stand-in holds a poll with no work before it answers none. */
const POLL_HOLD = Duration.millis(15);

/**
 * The machine's clock, which stamps the stand-ins' calls and the leases they answer: the work reads
 * Effect's `Clock`, which is the same clock in these tests.
 */
// @effect-diagnostics-next-line globalDate:off - the stand-ins answer in wall-clock seconds, as the cell does.
const wallMs = (): number => Date.now();

const nowSeconds = () => Math.floor(wallMs() / 1000);

/** A claim, with a lease that runs out `expiresIn` whole seconds from now. */
const claimOf = (
  sessionId: string,
  lease: number,
  {
    harness = 'claude',
    repository = true,
    takeover = null,
    expiresIn = 2,
    tokenExpiresIn = 3600,
  }: {
    harness?: Harness;
    repository?: boolean;
    takeover?: Takeover | null;
    expiresIn?: number;
    /** When its git token runs out, in whole seconds from now. */
    tokenExpiresIn?: number;
  } = {},
): SessionClaim => {
  const start: SessionStart = {
    type: 'session.start',
    sessionId,
    workspaceId: 'ws-sprocket',
    harness,
    passPublicKeyPem: PEM,
  };
  if (repository) start.repository = REPOSITORY;
  return {
    lease,
    leaseExpiresAt: nowSeconds() + expiresIn,
    start,
    modelKey: MODEL_KEY,
    gitToken: repository ? { token: GIT_TOKEN, expiresAt: nowSeconds() + tokenExpiresIn } : null,
    takeover,
  };
};

const renewalIn = (seconds: number, extra: Partial<Renewal> = {}): Renewal => ({
  leaseExpiresAt: nowSeconds() + seconds,
  stop: false,
  ...extra,
});

const startWork = (sessionId: string, lease: number, takeover = false): RunnerWork => ({
  kind: 'start',
  sessionId,
  lease,
  takeover,
});

const update = (sessionId: string, fields: Partial<SessionUpdate> = {}): SessionUpdate => ({
  type: 'session.update',
  sessionId,
  ...fields,
});

/** The cell did not answer (a 503, the network): `CellUnreachable`, sent again. */
type Unreachable = 'unreachable';
const UNREACHABLE: Unreachable = 'unreachable';
/** The cell refused the call (a 400, a 413): `CellUnreachable` with `refused`, never sent again. */
type Refused = 'refused';
const REFUSED: Refused = 'refused';
/**
 * The cell answered, and the protocol's reader refused the answer, naming `gitToken.token`:
 * `CellUnreachable` with `unreadable`, as the claim GitHub's stateless tokens once broke.
 */
type Unreadable = 'unreadable';
const UNREADABLE: Unreadable = 'unreadable';

type Call =
  | { route: 'work'; at: number; query: WorkQuery }
  | { route: 'claim'; at: number; sessionId: string; call: LeaseCall }
  | { route: 'renew'; at: number; sessionId: string; call: LeaseCall }
  | { route: 'release'; at: number; sessionId: string; call: LeaseCall }
  | { route: 'giveUp'; at: number; sessionId: string; call: GiveUpCall }
  | { route: 'update'; at: number; sessionId: string; call: UpdateCall };

/** What the stand-in cell answers, each changeable while a test runs. */
type Script = {
  /** The next polls' answers; `none` is an answer of no work at once. Empty: none, after a hold. */
  works: Array<RunnerWork | Unreachable | 'none'>;
  claim: (
    sessionId: string,
    call: LeaseCall,
    attempt: number,
  ) => SessionClaim | 'taken' | 'ended' | Unreachable | Refused | Unreadable;
  /** `hang`: a renewal the cell never answers (it would time out after 30 s). */
  renew: (
    sessionId: string,
    call: LeaseCall,
  ) => Renewal | 'lost' | Unreachable | Refused | Unreadable | 'hang';
  /** `later`: an answer the cell gives once a test says so. */
  update: (
    sessionId: string,
    call: UpdateCall,
  ) =>
    | 'applied'
    | 'lost'
    | Unreachable
    | Refused
    | 'hang'
    | { readonly later: Effect.Effect<'applied' | 'lost', CellUnreachable> };
  release: (
    sessionId: string,
    call: LeaseCall,
  ) => 'released' | 'lost' | Unreachable | Refused | 'hang';
  giveUp: (
    sessionId: string,
    call: GiveUpCall,
  ) => 'given-up' | 'lost' | 'unknown' | Unreachable | Refused;
};

/** A cell that records every call and answers as its script says. */
const standInCell = () => {
  const calls: Call[] = [];
  const claims = new Map<string, number>();
  const script: Script = {
    works: [],
    claim: (sessionId, call) => claimOf(sessionId, call.lease + 1),
    renew: () => renewalIn(2),
    update: () => 'applied',
    release: () => 'released',
    giveUp: () => 'given-up',
  };
  const failed = (route: string, refused: boolean) =>
    Effect.fail(
      new CellUnreachable({
        problem: refused ? `the cell answered ${route} 400` : `the cell answered ${route} 503`,
        refused,
      }),
    );
  const answer = <A>(route: string, value: A | Unreachable | Refused | Unreadable) =>
    value === UNREADABLE
      ? Effect.fail(
          new CellUnreachable({
            problem: `the cell's answer to ${route} is unreadable`,
            refused: false,
            unreadable: true,
            field: 'gitToken.token',
          }),
        )
      : value === UNREACHABLE || value === REFUSED
        ? failed(route, value === REFUSED)
        : Effect.succeed(value);
  const cell: CellApi = {
    work: (query) =>
      Effect.suspend(() => {
        calls.push({ route: 'work', at: wallMs(), query });
        const next = script.works.shift();
        if (next === undefined) return Effect.sleep(POLL_HOLD).pipe(Effect.as(null));
        if (next === 'none') return Effect.succeed(null);
        return answer('work', next);
      }),
    claim: (sessionId, call) =>
      Effect.suspend(() => {
        calls.push({ route: 'claim', at: wallMs(), sessionId, call });
        const attempt = (claims.get(sessionId) ?? 0) + 1;
        claims.set(sessionId, attempt);
        return answer('claim', script.claim(sessionId, call, attempt));
      }),
    renew: (sessionId, call) =>
      Effect.suspend(() => {
        calls.push({ route: 'renew', at: wallMs(), sessionId, call });
        const renewed = script.renew(sessionId, call);
        return renewed === 'hang' ? Effect.never : answer('renew', renewed);
      }),
    update: (sessionId, call) =>
      Effect.suspend(() => {
        calls.push({ route: 'update', at: wallMs(), sessionId, call });
        const updated = script.update(sessionId, call);
        if (typeof updated === 'object') return updated.later;
        return updated === 'hang' ? Effect.never : answer('update', updated);
      }),
    batch: () => Effect.die('the work sends no batch'),
    seal: () => Effect.die('the work sends no seal'),
    release: (sessionId, call) =>
      Effect.suspend(() => {
        calls.push({ route: 'release', at: wallMs(), sessionId, call });
        const released = script.release(sessionId, call);
        return released === 'hang' ? Effect.never : answer('release', released);
      }),
    giveUp: (sessionId, call) =>
      Effect.suspend(() => {
        calls.push({ route: 'giveUp', at: wallMs(), sessionId, call });
        return answer('giveUp', script.giveUp(sessionId, call));
      }),
  };
  const of = <R extends Call['route']>(route: R, sessionId?: string) =>
    calls.filter(
      (call): call is Extract<Call, { route: R }> =>
        call.route === route &&
        (sessionId === undefined || ('sessionId' in call && call.sessionId === sessionId)),
    );
  return { cell, calls, script, of };
};

type SessionCall =
  | { kind: 'start' | 'takeOver'; sessionId: string; claim: SessionClaim }
  | { kind: 'stop' | 'abandon' | 'claimed'; sessionId: string }
  | { kind: 'fail'; sessionId: string; error: string }
  | { kind: 'writeGitToken'; sessionId: string; token: string }
  | { kind: 'leaveAll' };

/** What a token write waits for before it ends, which a test can hold. */
type WriteGate = { wait: (token: string) => Effect.Effect<void> };

/**
 * Sessions that only record what they are asked, and the secrets the runner held as each ask came
 * (`heldWhen`). A token write records its start and its end (`writes`), and waits for `gate` first.
 * A session is settled unless a test names it in `unsettled` (its command still being read), and
 * its path ended saying no end as a test names it in `unsaid`.
 */
const standInSessions = (secrets: SecretSource) => {
  const calls: SessionCall[] = [];
  const heldAt = new Map<SessionCall, readonly string[]>();
  const writes: string[] = [];
  const gate: WriteGate = { wait: () => Effect.void };
  const unsettled = new Set<string>();
  const unsaid = new Map<string, UnsaidEnd>();
  const record = (call: SessionCall) =>
    Effect.sync(() => {
      calls.push(call);
      heldAt.set(call, [...secrets.values()]);
    });
  const sessions: SandboxSessions = {
    start: (claim) => record({ kind: 'start', sessionId: claim.start.sessionId, claim }),
    takeOver: (claim) => record({ kind: 'takeOver', sessionId: claim.start.sessionId, claim }),
    stop: (sessionId) => record({ kind: 'stop', sessionId }),
    fail: (sessionId, error) => record({ kind: 'fail', sessionId, error }),
    abandon: (sessionId) => record({ kind: 'abandon', sessionId }),
    writeGitToken: (sessionId, token) =>
      record({ kind: 'writeGitToken', sessionId, token }).pipe(
        Effect.andThen(Effect.sync(() => void writes.push(`begin ${token}`))),
        Effect.andThen(Effect.suspend(() => gate.wait(token))),
        Effect.andThen(Effect.sync(() => void writes.push(`end ${token}`))),
      ),
    leaveAll: record({ kind: 'leaveAll' }),
    settled: (sessionId) => !unsettled.has(sessionId),
    endsUnsaid: (sessionId) => unsaid.get(sessionId) ?? null,
    // As the sessions forget what a session's path before left once it is claimed again.
    claimed: (sessionId) => {
      calls.push({ kind: 'claimed', sessionId });
      unsaid.delete(sessionId);
    },
  };
  const of = (kind: SessionCall['kind'], sessionId?: string) =>
    calls.filter(
      (call) =>
        call.kind === kind &&
        (sessionId === undefined || ('sessionId' in call && call.sessionId === sessionId)),
    );
  const heldWhen = (call: SessionCall | undefined): readonly string[] =>
    call === undefined ? [] : (heldAt.get(call) ?? []);
  return { sessions, calls, of, heldWhen, writes, gate, unsettled, unsaid };
};

type Rig = {
  readonly cell: ReturnType<typeof standInCell>;
  readonly sessions: ReturnType<typeof standInSessions>;
  readonly book: LeaseBook;
  readonly secrets: SessionSecrets;
  readonly copies: Map<string, CopyState>;
  /** What each line logged so far says. */
  readonly logged: readonly string[];
  /** Every line logged so far, whole and parsed. */
  readonly lines: () => ReadonlyArray<Record<string, unknown>>;
  readonly say: Say;
  readonly work: Work;
};

type RigOptions = {
  readonly slots?: number;
  readonly harnesses?: Harness[];
  readonly takeovers?: boolean;
  readonly timing?: WorkTiming;
  /** Whether the work's poll runs: off for a test of the update sender alone. */
  readonly polling?: boolean;
  /** Sets the stand-in cell's script before the work starts. */
  readonly script?: (script: Script) => void;
};

/**
 * Runs `body` against a work over a stand-in cell and stand-in sessions, its poll forked, and
 * checks, whatever happened, that no line it logged holds a key, a token or the pool's token.
 */
const withWork = (
  body: (rig: Rig) => Effect.Effect<void, never, Scope.Scope>,
  options: RigOptions = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const cell = standInCell();
        options.script?.(cell.script);
        const book = new LeaseBook(RUNNER_ID);
        const secrets = makeSessionSecrets([POOL_TOKEN]);
        const sessions = standInSessions(secrets);
        const copies = new Map<string, CopyState>();
        // The runner's log, through its real pipeline, scrubbed of the secrets it holds.
        const logged = memoryLog({ service: 'runner', secrets: () => secrets.values() });
        const log = effectLog(logged.log);
        const timing = options.timing ?? FAST;
        const random = () => 1;
        const say = yield* makeUpdateSender({ cell: cell.cell, book, log, timing, random });
        const work = yield* makeWork({
          cell: cell.cell,
          sessions: sessions.sessions,
          secrets,
          book,
          copies: { done: (sessionId) => copies.get(sessionId) ?? 'none' },
          say,
          runnerId: RUNNER_ID,
          slots: options.slots ?? 10,
          harnesses: options.harnesses ?? ['claude', 'codex'],
          takeovers: options.takeovers ?? false,
          log,
          timing,
          random,
        });
        if (options.polling !== false) yield* Effect.forkScoped(work.run);
        const rig: Rig = {
          cell,
          sessions,
          book,
          secrets,
          copies,
          get logged() {
            return logged.messages();
          },
          lines: () => logged.lines(),
          say,
          work,
        };
        yield* body(rig).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              for (const secret of SECRETS) expect(logged.text()).not.toContain(secret);
            }),
          ),
        );
      }),
    ),
  );

/** Waits until `check` holds, looking every 10 ms; dies naming `what` past `timeoutMs`. */
const until = (what: string, check: () => boolean, timeoutMs = 20_000): Effect.Effect<void> =>
  Effect.gen(function* () {
    const deadline = wallMs() + timeoutMs;
    while (!check()) {
      if (wallMs() > deadline) return yield* Effect.die(new Error(`timed out: ${what}`));
      yield* Effect.sleep(Duration.millis(10));
    }
  });

const pause = (ms: number) => Effect.sleep(Duration.millis(ms));

/** Holds `s1` (offered at lease 3, claimed at 4) and waits for it to start. */
const holdS1 = (rig: Rig) =>
  Effect.gen(function* () {
    rig.cell.script.works.push(startWork('s1', 3));
    yield* until('s1 started', () => rig.sessions.of('start', 's1').length === 1);
  });

describe('the work: a start', () => {
  it('is claimed at its number and started, its key and token in the secrets', () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        expect(rig.cell.of('claim', 's1').map((call) => call.call)).toEqual([
          { runnerId: RUNNER_ID, lease: 3 },
        ]);
        const [started] = rig.sessions.of('start', 's1');
        expect(started?.kind === 'start' && started.claim.lease).toBe(4);
        // Held before the session starts, so its first line is scrubbed.
        expect(rig.sessions.heldWhen(started)).toEqual(
          expect.arrayContaining([MODEL_KEY, GIT_TOKEN]),
        );
        expect(rig.secrets.values()).toEqual(
          expect.arrayContaining([POOL_TOKEN, MODEL_KEY, GIT_TOKEN]),
        );
        expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
        expect(rig.work.held()).toEqual([
          expect.objectContaining({ sessionId: 's1', lease: 4, repository: true }),
        ]);
        expect(rig.cell.of('work')[0]?.query).toEqual({
          runnerId: RUNNER_ID,
          slots: 10,
          harnesses: ['claude', 'codex'],
          takeovers: false,
        });
      }),
    ));

  it('holds no token for a session with no repository', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          expect(rig.secrets.values()).toContain(MODEL_KEY);
          expect(rig.secrets.values()).not.toContain(GIT_TOKEN);
          expect(rig.work.held()[0]?.repository).toBe(false);
        }),
      {
        script: (script) => {
          script.claim = (sessionId, call) =>
            claimOf(sessionId, call.lease + 1, { repository: false });
        },
      },
    ));

  it('is claimed again at the same number when the first answer was lost, and started once', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          const claims = rig.cell.of('claim', 's1');
          expect(claims.map((call) => call.call.lease)).toEqual([3, 3]);
          expect((claims[1]?.at ?? 0) - (claims[0]?.at ?? 0)).toBeGreaterThanOrEqual(
            FAST.claimRetryFirstMs - 2,
          );
          yield* pause(100);
          expect(rig.sessions.of('start', 's1')).toHaveLength(1);
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
        }),
      {
        script: (script) => {
          script.claim = (sessionId, call, attempt) =>
            attempt === 1 ? UNREACHABLE : claimOf(sessionId, call.lease + 1);
        },
      },
    ));

  it("waits out the cell's GitHub window: claimed at the same number for 3 s, then started once", () => {
    let unansweredUntil = 0;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          unansweredUntil = wallMs() + 3000;
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('s1 started', () => rig.sessions.of('start', 's1').length === 1);
          const claims = rig.cell.of('claim', 's1');
          expect(claims.length).toBeGreaterThan(2);
          expect(new Set(claims.map((call) => call.call.lease))).toEqual(new Set([3]));
          // Each wait doubles from the first, up to the cap.
          const gaps = claims.slice(1).map((call, i) => call.at - (claims[i]?.at ?? 0));
          expect(gaps[0]).toBeGreaterThanOrEqual(198);
          expect(gaps[1]).toBeGreaterThanOrEqual(398);
          yield* pause(100);
          expect(rig.sessions.of('start', 's1')).toHaveLength(1);
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
        }),
      {
        // The real claim window, a lease term, with waits short enough for a test.
        timing: { ...FAST, claimRetryFirstMs: 200, claimRetryMaxMs: 500, claimForMs: 90_000 },
        script: (script) => {
          script.claim = (sessionId, call) =>
            wallMs() < unansweredUntil ? UNREACHABLE : claimOf(sessionId, call.lease + 1);
        },
      },
    );
  });

  it('gives a claim up a lease term after its first try, and starts nothing', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('given up', () => rig.logged.some((line) => line.includes('gave up')));
          const claims = rig.cell.of('claim', 's1');
          expect(claims.length).toBeGreaterThan(2);
          const span = (claims.at(-1)?.at ?? 0) - (claims[0]?.at ?? 0);
          expect(span).toBeGreaterThanOrEqual(300 - 2);
          yield* pause(150);
          expect(rig.cell.of('claim', 's1')).toHaveLength(claims.length);
          expect(rig.sessions.calls).toEqual([]);
          expect(rig.book.size()).toBe(0);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
          // The poll goes on.
          const polls = rig.cell.of('work').length;
          yield* until('polled again', () => rig.cell.of('work').length > polls);
        }),
      {
        timing: { ...FAST, claimForMs: 300 },
        script: (script) => {
          script.claim = () => UNREACHABLE;
        },
      },
    ));

  it('gives a claim the cell refused up at once', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('given up', () => rig.logged.some((line) => line.includes('refused')));
          yield* pause(150);
          expect(rig.cell.of('claim', 's1')).toHaveLength(1);
          expect(rig.sessions.calls).toEqual([]);
          expect(rig.book.size()).toBe(0);
        }),
      {
        script: (script) => {
          script.claim = () => REFUSED;
        },
      },
    ));

  it('gives a claim whose answer it cannot read up at once, and tells the cell why, naming the field alone', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('given up', () =>
            rig.logged.some((line) => line.includes('gave up the claim of session s1 at lease 3')),
          );
          yield* pause(150);
          // Never claimed again: the cell would answer the same, and the reader refuse it again.
          expect(rig.cell.of('claim', 's1')).toHaveLength(1);
          expect(rig.cell.of('giveUp', 's1').map(({ call }) => call)).toEqual([
            { runnerId: RUNNER_ID, lease: 3, reason: 'claim_unreadable', field: 'gitToken.token' },
          ]);
          expect(rig.sessions.calls).toEqual([]);
          expect(rig.book.size()).toBe(0);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
          // Its slot is back, and the poll goes on.
          const polls = rig.cell.of('work').length;
          yield* until('polled again', () => rig.cell.of('work').length > polls);
        }),
      {
        script: (script) => {
          script.claim = () => UNREADABLE;
        },
      },
    ));

  it('tells the cell again while it does not answer, until it is answered lost, and claims nothing again', () => {
    let tries = 0;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('answered', () =>
            rig.logged.some((line) => line.includes('holds it for this claim no more')),
          );
          expect(rig.cell.of('giveUp', 's1')).toHaveLength(3);
          expect(rig.cell.of('claim', 's1')).toHaveLength(1);
          expect(rig.book.size()).toBe(0);
        }),
      {
        script: (script) => {
          script.claim = () => UNREADABLE;
          script.giveUp = () => {
            tries += 1;
            return tries < 3 ? UNREACHABLE : 'lost';
          };
        },
      },
    );
  });

  it('never gives a takeover claim it cannot read up: its session runs already, so its lease runs out at the cell', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3, true));
          yield* until('left', () =>
            rig.logged.some((line) =>
              line.includes('could not read the takeover claim of session s1 at lease 3'),
            ),
          );
          yield* pause(150);
          // Neither given up (`claim_unreadable` says nothing ran) nor claimed again.
          expect(rig.cell.of('giveUp', 's1')).toEqual([]);
          expect(rig.cell.of('claim', 's1')).toHaveLength(1);
          expect(rig.sessions.calls).toEqual([]);
          expect(rig.book.size()).toBe(0);
          // Its slot is back, and the poll goes on.
          const polls = rig.cell.of('work').length;
          yield* until('polled again', () => rig.cell.of('work').length > polls);
        }),
      {
        takeovers: true,
        script: (script) => {
          script.claim = () => UNREADABLE;
        },
      },
    ));

  it('tells a cell that does not know the give-up once, and leaves the lease to run out there', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('given up', () =>
            rig.logged.some((line) => line.includes('does not know the give-up')),
          );
          yield* pause(150);
          // Never told again: a cell older than the call answers it the same every time.
          expect(rig.cell.of('giveUp', 's1')).toHaveLength(1);
          expect(rig.cell.of('claim', 's1')).toHaveLength(1);
          expect(
            rig.logged.filter((line) => line.includes('the claim of session s1')),
          ).toHaveLength(1);
          expect(rig.book.size()).toBe(0);
          expect(rig.sessions.calls).toEqual([]);
        }),
      {
        script: (script) => {
          script.claim = () => UNREADABLE;
          script.giveUp = () => 'unknown';
        },
      },
    ));

  it('leaves the lease to run out at the cell when it cannot tell the cell in a lease term', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('given up', () =>
            rig.logged.some((line) => line.includes('could not tell the cell why')),
          );
          expect(rig.cell.of('giveUp', 's1').length).toBeGreaterThan(1);
          expect(rig.cell.of('claim', 's1')).toHaveLength(1);
          expect(rig.book.size()).toBe(0);
        }),
      {
        timing: { ...FAST, claimForMs: 300 },
        script: (script) => {
          script.claim = () => UNREADABLE;
          script.giveUp = () => UNREACHABLE;
        },
      },
    ));

  it('polls on while a claim waits on the cell, the claim taking a slot', () => {
    let answering = false;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('claiming', () => rig.cell.of('claim', 's1').length >= 1);
          const polls = rig.cell.of('work').length;
          yield* until('polled while claiming', () => rig.cell.of('work').length > polls + 2);
          expect(rig.book.size()).toBe(0);
          expect(rig.cell.of('work').at(-1)?.query.slots).toBe(1);
          answering = true;
          yield* until('s1 started', () => rig.sessions.of('start', 's1').length === 1);
        }),
      {
        slots: 2,
        script: (script) => {
          script.claim = (sessionId, call) =>
            answering ? claimOf(sessionId, call.lease + 1) : UNREACHABLE;
        },
      },
    );
  });

  it('claims no session whose claim is under way', () => {
    let answering = false;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('claiming', () => rig.cell.of('claim', 's1').length >= 1);
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('offered again', () =>
            rig.logged.some((line) => line.includes('ignored a start of session s1')),
          );
          answering = true;
          yield* until('s1 started', () => rig.sessions.of('start', 's1').length === 1);
          yield* pause(100);
          expect(rig.sessions.of('start', 's1')).toHaveLength(1);
          expect(new Set(rig.cell.of('claim', 's1').map((call) => call.call.lease))).toEqual(
            new Set([3]),
          );
        }),
      {
        script: (script) => {
          script.claim = (sessionId, call) =>
            answering ? claimOf(sessionId, call.lease + 1) : UNREACHABLE;
        },
      },
    );
  });

  it('drops a start another runner took, or whose session ended, quietly', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3), startWork('s2', 5));
          yield* until('both claimed', () => rig.cell.of('claim').length === 2);
          yield* pause(100);
          expect(rig.cell.of('claim')).toHaveLength(2);
          expect(rig.sessions.calls).toEqual([]);
          expect(rig.book.size()).toBe(0);
          expect(rig.logged).toEqual([]);
        }),
      {
        script: (script) => {
          script.claim = (sessionId) => (sessionId === 's1' ? 'taken' : 'ended');
        },
      },
    ));

  it('claims no session it holds already', () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        rig.cell.script.works.push(startWork('s1', 7));
        const polls = rig.cell.of('work').length;
        yield* until('polled past it', () => rig.cell.of('work').length > polls + 1);
        expect(rig.cell.of('claim', 's1')).toHaveLength(1);
        expect(rig.sessions.of('start', 's1')).toHaveLength(1);
      }),
    ));

  it('fails a claim for a harness the runner does not run, starts nothing and lets it go', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3));
          yield* until('released', () => rig.cell.of('release', 's1').length === 1);
          expect(rig.sessions.of('start')).toEqual([]);
          expect(rig.cell.of('update', 's1').map((call) => call.call.update)).toEqual([
            update('s1', { status: 'failed', error: 'This runner does not run codex.' }),
          ]);
          yield* until('dropped', () => rig.book.size() === 0);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
          expect(rig.logged.some((line) => line.includes('codex'))).toBe(true);
        }),
      {
        harnesses: ['claude'],
        script: (script) => {
          script.claim = (sessionId, call) =>
            claimOf(sessionId, call.lease + 1, { harness: 'codex' });
        },
      },
    ));
});

describe('the work: slots', () => {
  it('polls with no slot while full, and frees one once the end is taken, its record still copied', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          const polls = rig.cell.of('work').length;
          yield* until('a full poll', () => rig.cell.of('work').length > polls);
          expect(rig.cell.of('work').at(-1)?.query.slots).toBe(0);
          rig.copies.set('s1', 'copying');
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* until('end applied', () => rig.book.endStateOf('s1') === 'applied');
          const after = rig.cell.of('work').length;
          yield* until('a poll after', () => rig.cell.of('work').length > after);
          expect(rig.cell.of('work').at(-1)?.query.slots).toBe(1);
          expect(rig.book.size()).toBe(1);
        }),
      { slots: 1 },
    ));
});

describe('the work: a stop', () => {
  it('stops a session it holds, at its number, and ignores one it does not', () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        rig.cell.script.works.push(
          { kind: 'stop', sessionId: 's9', lease: 2 },
          { kind: 'stop', sessionId: 's1', lease: 3 },
          { kind: 'stop', sessionId: 's1', lease: 4 },
        );
        yield* until('stopped', () => rig.sessions.of('stop').length === 1);
        yield* pause(100);
        expect(rig.sessions.of('stop')).toEqual([{ kind: 'stop', sessionId: 's1' }]);
      }),
    ));
});

describe('the work: a keeper', () => {
  it("renews from the lease's expiry, and stops the session once for a renewal's stop", () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          const [started] = rig.sessions.of('start', 's1');
          const expiry = started?.kind === 'start' ? started.claim.leaseExpiresAt : 0;
          const claimedAt = rig.cell.of('claim', 's1')[0]?.at ?? 0;
          yield* until('two renewals', () => rig.cell.of('renew', 's1').length >= 2);
          const [first] = rig.cell.of('renew', 's1');
          expect(first?.call).toEqual({ runnerId: RUNNER_ID, lease: 4 });
          // A third of what was left of the lease when it was claimed.
          expect(first?.at ?? 0).toBeGreaterThanOrEqual(
            claimedAt + (expiry * 1000 - claimedAt) / 3 - 5,
          );
          expect(first?.at ?? 0).toBeLessThan(expiry * 1000);
          rig.cell.script.works.push({ kind: 'stop', sessionId: 's1', lease: 4 });
          const polls = rig.cell.of('work').length;
          yield* until('stop polled', () => rig.cell.of('work').length > polls + 1);
          expect(rig.sessions.of('stop', 's1')).toHaveLength(1);
          expect(rig.sessions.of('abandon')).toEqual([]);
        }),
      {
        script: (script) => {
          // Renewed a second or more before the lease runs out, however slow the machine.
          script.claim = (sessionId, call) => claimOf(sessionId, call.lease + 1, { expiresIn: 3 });
          script.renew = () => renewalIn(2, { stop: true });
        },
      },
    ));

  it('holds a fresh token in the secrets, the old one too, and writes it to the sandbox', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* until('written', () => rig.sessions.of('writeGitToken', 's1').length === 1);
          expect(rig.sessions.of('writeGitToken', 's1')).toEqual([
            { kind: 'writeGitToken', sessionId: 's1', token: FRESH_TOKEN },
          ]);
          expect(rig.sessions.heldWhen(rig.sessions.of('writeGitToken', 's1')[0])).toContain(
            FRESH_TOKEN,
          );
          expect(rig.secrets.values()).toEqual(
            expect.arrayContaining([MODEL_KEY, GIT_TOKEN, FRESH_TOKEN]),
          );
        }),
      {
        script: (script) => {
          let first = true;
          script.renew = () => {
            const fresh = first;
            first = false;
            return renewalIn(
              2,
              fresh ? { gitToken: { token: FRESH_TOKEN, expiresAt: nowSeconds() + 3600 } } : {},
            );
          };
        },
      },
    ));

  it("writes a session's fresh tokens one after another, in the order they came", () => {
    let renewals = 0;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          const firstWritten = yield* Deferred.make<void>();
          rig.sessions.gate.wait = (token) =>
            token === FRESH_TOKEN ? Deferred.await(firstWritten) : Effect.void;
          yield* holdS1(rig);
          yield* until('both tokens held', () => rig.secrets.values().includes(SECOND_TOKEN));
          yield* pause(100);
          // The second waits for the first, which the sandbox has not finished writing.
          expect(rig.sessions.writes).toEqual([`begin ${FRESH_TOKEN}`]);
          yield* Deferred.succeed(firstWritten, undefined);
          yield* until('both written', () => rig.sessions.writes.length === 4);
          expect(rig.sessions.writes).toEqual([
            `begin ${FRESH_TOKEN}`,
            `end ${FRESH_TOKEN}`,
            `begin ${SECOND_TOKEN}`,
            `end ${SECOND_TOKEN}`,
          ]);
        }),
      {
        script: (script) => {
          script.renew = () => {
            renewals += 1;
            const token = renewals === 1 ? FRESH_TOKEN : renewals === 2 ? SECOND_TOKEN : null;
            return renewalIn(
              2,
              token === null ? {} : { gitToken: { token, expiresAt: nowSeconds() + 3600 } },
            );
          };
        },
      },
    );
  });

  it('acts on no renewal whose lease was lost while the cell answered it', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          rig.cell.script.renew = () => {
            rig.book.lose('s1', 4);
            return renewalIn(2, {
              stop: true,
              gitToken: { token: FRESH_TOKEN, expiresAt: nowSeconds() + 3600 },
            });
          };
          yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          expect(rig.sessions.of('stop')).toEqual([]);
          expect(rig.sessions.of('writeGitToken')).toEqual([]);
          expect(rig.sessions.heldWhen(rig.sessions.of('abandon', 's1')[0])).not.toContain(
            FRESH_TOKEN,
          );
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        }),
      {
        script: (script) => {
          script.claim = (sessionId, call) => claimOf(sessionId, call.lease + 1, { expiresIn: 3 });
        },
      },
    ));

  it('abandons a session whose renewal is lost: no stop, no secrets, and no call names it again', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
          // Still held as the sessions are told, so a last line read meanwhile is scrubbed.
          expect(rig.sessions.heldWhen(rig.sessions.of('abandon', 's1')[0])).toEqual(
            expect.arrayContaining([MODEL_KEY, GIT_TOKEN]),
          );
          yield* until('dropped', () => rig.book.size() === 0);
          const lostAt = rig.cell.calls.length;
          expect(rig.sessions.of('stop')).toEqual([]);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
          expect(rig.work.leaseOf('s1')).toBeNull();
          // An update said after it goes nowhere.
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* pause(200);
          const later = rig.cell.calls.slice(lostAt);
          expect(later.filter((call) => 'sessionId' in call && call.sessionId === 's1')).toEqual(
            [],
          );
          expect(rig.logged.some((line) => line.includes('s1'))).toBe(true);
        }),
      {
        script: (script) => {
          script.renew = () => 'lost';
        },
      },
    ));

  it('abandons a session lost while its renewal waits on the cell, within a moment', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* until('renewing', () => rig.cell.of('renew', 's1').length === 1);
          rig.book.lose('s1', 4);
          yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
          expect(rig.sessions.of('stop')).toEqual([]);
        }),
      {
        script: (script) => {
          script.renew = () => 'hang';
        },
      },
    ));

  it('abandons a session the book loses from outside, within a moment', () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        rig.book.lose('s1', 4);
        yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
        yield* until('dropped', () => rig.book.size() === 0);
        expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        expect(rig.sessions.of('stop')).toEqual([]);
        expect(rig.cell.of('release')).toEqual([]);
      }),
    ));

  it('backs off a renewal the cell does not answer past its expiry, up to its cap', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          const expiryMs = (rig.book.expiryOf('s1') ?? 0) * 1000;
          const late = () => rig.cell.of('renew', 's1').filter((call) => call.at >= expiryMs);
          yield* until('five late renewals', () => late().length >= 5);
          const at = late().map((call) => call.at);
          const gap = (i: number) => (at[i + 1] ?? 0) - (at[i] ?? 0);
          // 40 ms doubling to the 160 ms cap.
          expect(gap(0)).toBeGreaterThanOrEqual(38);
          expect(gap(1)).toBeGreaterThanOrEqual(78);
          expect(gap(2)).toBeGreaterThanOrEqual(158);
          expect(gap(3)).toBeGreaterThanOrEqual(158);
          // Still held: only `lost` or the release ends a keeper.
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
          expect(rig.sessions.of('abandon')).toEqual([]);
        }),
      {
        script: (script) => {
          script.claim = (sessionId, call) => claimOf(sessionId, call.lease + 1, { expiresIn: 1 });
          script.renew = () => UNREACHABLE;
        },
      },
    ));

  it('tries a renewal the cell did not answer again, past its expiry, and keeps the lease', () => {
    let failUntil = 0;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          const expiry = rig.book.expiryOf('s1') ?? 0;
          failUntil = expiry * 1000 + 300;
          yield* until('renewed after', () => rig.book.expiryOf('s1') !== expiry);
          const renewals = rig.cell.of('renew', 's1');
          expect(renewals.some((call) => call.at > expiry * 1000)).toBe(true);
          // Past the expiry, a failed renewal waits the least wait, not nothing.
          const late = renewals.filter((call) => call.at > expiry * 1000);
          for (let i = 1; i < late.length; i += 1) {
            expect((late[i]?.at ?? 0) - (late[i - 1]?.at ?? 0)).toBeGreaterThanOrEqual(
              FAST.renewRetryMinMs - 2,
            );
          }
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
          expect(rig.sessions.of('abandon')).toEqual([]);
          expect(rig.sessions.of('stop')).toEqual([]);
        }),
      {
        script: (script) => {
          script.claim = (sessionId, call) => claimOf(sessionId, call.lease + 1, { expiresIn: 1 });
          script.renew = () =>
            wallMs() < failUntil || failUntil === 0 ? UNREACHABLE : renewalIn(5);
        },
      },
    );
  });

  it("waits the least wait after a renewal whose answered expiry is past by the runner's clock, and says so once", () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* until('five renewals', () => rig.cell.of('renew', 's1').length >= 5);
          const at = rig.cell.of('renew', 's1').map((call) => call.at);
          // Not one call per round trip: each renewal after the first waits the least wait.
          for (let i = 1; i < at.length; i += 1) {
            expect((at[i] ?? 0) - (at[i - 1] ?? 0)).toBeGreaterThanOrEqual(100 - 2);
          }
          const said = rig.logged.filter((line) => line.includes('already past'));
          expect(said).toEqual([
            "session s1's lease 4 was renewed to an expiry already past by this runner's clock: is its clock ahead of the cell's?",
          ]);
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
        }),
      {
        timing: { ...FAST, renewRetryMinMs: 100 },
        script: (script) => {
          // A runner whose clock is ahead of the cell's: every expiry it answers is past.
          script.claim = (sessionId, call) => claimOf(sessionId, call.lease + 1, { expiresIn: 1 });
          script.renew = () => renewalIn(-5);
        },
      },
    ));
});

describe('the work: a release', () => {
  it("comes only once the end is taken and the record's copy is sealed; the secrets stay till then", () => {
    let updates: 'applied' | Unreachable = UNREACHABLE;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          rig.copies.set('s1', 'copying');
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* until('end said', () => rig.book.endStateOf('s1') === 'said');
          yield* pause(150);
          expect(rig.cell.of('release')).toEqual([]);
          expect(rig.secrets.values()).toEqual(expect.arrayContaining([MODEL_KEY, GIT_TOKEN]));

          updates = 'applied';
          yield* until('end applied', () => rig.book.endStateOf('s1') === 'applied');
          yield* pause(150);
          expect(rig.cell.of('release')).toEqual([]);
          expect(rig.secrets.values()).toEqual(expect.arrayContaining([MODEL_KEY, GIT_TOKEN]));

          rig.copies.set('s1', 'sealed');
          yield* until('released', () => rig.cell.of('release', 's1').length === 1);
          expect(rig.cell.of('release', 's1')[0]?.call).toEqual({ runnerId: RUNNER_ID, lease: 4 });
          yield* until('dropped', () => rig.book.size() === 0);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
          expect(rig.sessions.of('abandon')).toEqual([]);
        }),
      {
        script: (script) => {
          script.update = () => updates;
        },
      },
    );
  });

  it("comes once the end is taken and the record's copy was dropped", () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        rig.copies.set('s1', 'dropped');
        yield* rig.say('s1', update('s1', { status: 'stopped' }));
        yield* until('released', () => rig.cell.of('release', 's1').length === 1);
        yield* until('dropped', () => rig.book.size() === 0);
        expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        expect(rig.sessions.of('abandon')).toEqual([]);
      }),
    ));

  it("waits, its secrets held, until the session's last line is read, though its end is taken and it has no record", () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        // Its end said while its command runs on (a failed clone, the runner's shutdown): its
        // sandbox is still being stopped, and its last lines read, after the end is taken.
        rig.sessions.unsettled.add('s1');
        yield* rig.say('s1', update('s1', { status: 'failed', error: 'The clone failed.' }));
        yield* until('end applied', () => rig.book.endStateOf('s1') === 'applied');
        yield* pause(150);
        expect(rig.cell.of('release')).toEqual([]);
        expect(rig.secrets.values()).toEqual(expect.arrayContaining([MODEL_KEY, GIT_TOKEN]));
        expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });

        rig.sessions.unsettled.delete('s1');
        yield* until('released', () => rig.cell.of('release', 's1').length === 1);
        yield* until('dropped', () => rig.book.size() === 0);
        expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        expect(rig.sessions.of('abandon')).toEqual([]);
      }),
    ));

  it('abandons a session lost while its release waits on the cell', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* until('releasing', () => rig.cell.of('release', 's1').length === 1);
          rig.book.lose('s1', 4);
          yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        }),
      {
        script: (script) => {
          script.release = () => 'hang';
        },
      },
    ));

  it('abandons a session lost while its release waits to be tried again', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* until('released once', () => rig.cell.of('release', 's1').length === 1);
          rig.book.lose('s1', 4);
          // Long before the minute the release would wait to be tried again.
          yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          expect(rig.cell.of('release', 's1')).toHaveLength(1);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        }),
      {
        timing: { ...FAST, retryFirstMs: 60_000, retryMaxMs: 60_000 },
        script: (script) => {
          script.release = () => UNREACHABLE;
        },
      },
    ));

  it('is tried again until the cell answers', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { status: 'failed', error: 'The clone failed.' }));
          yield* until('released', () => rig.book.size() === 0);
          expect(rig.cell.of('release', 's1').length).toBe(3);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        }),
      {
        script: (script) => {
          let releases = 0;
          script.release = () => {
            releases += 1;
            return releases < 3 ? UNREACHABLE : 'released';
          };
        },
      },
    ));

  it('abandons a session whose end the cell answers lost, and never releases it', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          yield* pause(100);
          expect(rig.cell.of('release')).toEqual([]);
          expect(rig.sessions.of('stop')).toEqual([]);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        }),
      {
        script: (script) => {
          script.update = () => 'lost';
        },
      },
    ));
});

describe('the work: a refused call', () => {
  it('takes a refused end as said, so the session is released', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* until('released', () => rig.cell.of('release', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          expect(rig.cell.of('update', 's1')).toHaveLength(1);
          expect(rig.sessions.of('abandon')).toEqual([]);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
          expect(rig.logged.some((line) => line.includes('refused the end of session s1'))).toBe(
            true,
          );
        }),
      {
        script: (script) => {
          script.update = () => REFUSED;
        },
      },
    ));

  it('drops a refused update, which holds up none behind it, and logs no part of it', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { title: 'Sprocket catalog draft' }));
          yield* rig.say('s1', update('s1', { title: 'Sprocket catalog final' }));
          yield* until('both sent', () => rig.cell.of('update', 's1').length === 2);
          yield* pause(150);
          expect(rig.cell.of('update', 's1').map((call) => call.call.update.title)).toEqual([
            'Sprocket catalog draft',
            'Sprocket catalog final',
          ]);
          expect(rig.book.endStateOf('s1')).toBe('none');
          expect(
            rig.logged.filter((line) => line.includes('s1') && line.includes('update')),
          ).toHaveLength(1);
          expect(
            rig
              .lines()
              .map((line) => JSON.stringify(line))
              .join('\n'),
          ).not.toContain('Sprocket catalog');
        }),
      {
        script: (script) => {
          script.update = (_sessionId, call) =>
            call.update.title === 'Sprocket catalog draft' ? REFUSED : 'applied';
        },
      },
    ));

  it('abandons a session whose release the cell refused', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          yield* pause(150);
          expect(rig.cell.of('release', 's1')).toHaveLength(1);
          expect(rig.sessions.of('stop')).toEqual([]);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
          expect(
            rig.logged.some((line) => line.includes('refused the release of session s1')),
          ).toBe(true);
        }),
      {
        script: (script) => {
          script.release = () => REFUSED;
        },
      },
    ));

  it('tries a refused renewal again, as one the cell did not answer', () => {
    let refusals = 2;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          const expiry = rig.book.expiryOf('s1') ?? 0;
          yield* until('renewed', () => rig.book.expiryOf('s1') !== expiry);
          expect(rig.cell.of('renew', 's1')).toHaveLength(3);
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
          expect(rig.sessions.of('abandon')).toEqual([]);
        }),
      {
        script: (script) => {
          script.renew = () => {
            refusals -= 1;
            return refusals >= 0 ? REFUSED : renewalIn(5);
          };
        },
      },
    );
  });
});

describe('the work: a renewal it cannot read', () => {
  /** Lines saying a renewal of s1's lease 4 could not be read. */
  const unreadableLines = (rig: Rig) =>
    rig.logged.filter((line) => line.includes('renewal of lease 4 could not be read'));

  it('logs it once, the field alone, and renews on, failing nothing while its git token has time left', () => {
    let unreadable = 3;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* until('renewed', () => rig.cell.of('renew', 's1').length > 4);
          // A stop still comes by the long poll; what a renewal brings besides is its expiry and a
          // fresh token, and the token the session holds has its hour.
          expect(rig.sessions.of('fail', 's1')).toEqual([]);
          expect(rig.sessions.of('stop', 's1')).toEqual([]);
          expect(rig.sessions.of('abandon')).toEqual([]);
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
          const lines = unreadableLines(rig);
          expect(lines).toHaveLength(1);
          expect(lines[0]).toContain('(`gitToken.token`)');
        }),
      {
        script: (script) => {
          script.renew = () => {
            unreadable -= 1;
            return unreadable >= 0 ? UNREADABLE : renewalIn(1);
          };
        },
      },
    );
  });

  it('fails its session once, in words, when its git token is about to run out with no fresher one heard', () => {
    let renewals = 0;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* until('renewed', () => rig.cell.of('renew', 's1').length > 6);
          expect(rig.sessions.of('fail', 's1')).toEqual([
            { kind: 'fail', sessionId: 's1', error: RENEWAL_UNREADABLE },
          ]);
          expect(RENEWAL_UNREADABLE).toContain('could not read');
          // Only once a renewal could not be read: the two read before it failed nothing.
          const failedAt = rig.logged.findIndex((line) => line.includes('its git token runs out'));
          expect(failedAt).toBeGreaterThan(rig.logged.indexOf(unreadableLines(rig)[0] ?? ''));
          // Its renewals go on until it is let go, as any ended session's.
          expect(rig.sessions.of('stop', 's1')).toEqual([]);
          expect(rig.sessions.of('abandon')).toEqual([]);
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
        }),
      {
        script: (script) => {
          // A token with less than the margin left: the fresh one the cell brought for it is lost.
          script.claim = (sessionId, call) =>
            claimOf(sessionId, call.lease + 1, { tokenExpiresIn: 30 });
          script.renew = () => {
            renewals += 1;
            return renewals === 3 || renewals === 4 ? UNREADABLE : renewalIn(1);
          };
        },
      },
    );
  });

  it('fails nothing once a fresh git token is read after it', () => {
    let renewals = 0;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* until('renewed', () => rig.cell.of('renew', 's1').length > 5);
          // The token read after the unreadable renewal is the one the session holds: it runs out
          // within the margin, but nothing of it went unheard.
          expect(rig.sessions.of('writeGitToken', 's1').map((call) => call.kind)).toEqual([
            'writeGitToken',
          ]);
          expect(unreadableLines(rig)).toHaveLength(1);
          expect(rig.sessions.of('fail', 's1')).toEqual([]);
        }),
      {
        script: (script) => {
          script.renew = () => {
            renewals += 1;
            if (renewals === 1) return UNREADABLE;
            if (renewals === 2) {
              return renewalIn(1, {
                gitToken: { token: FRESH_TOKEN, expiresAt: nowSeconds() + 30 },
              });
            }
            return renewalIn(1);
          };
        },
      },
    );
  });

  it('fails nothing for a session with no git token', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* until('renewed', () => rig.cell.of('renew', 's1').length > 4);
          expect(unreadableLines(rig)).toHaveLength(1);
          expect(rig.sessions.of('fail', 's1')).toEqual([]);
        }),
      {
        script: (script) => {
          script.claim = (sessionId, call) =>
            claimOf(sessionId, call.lease + 1, { repository: false });
          script.renew = () => UNREADABLE;
        },
      },
    ));
});

describe('the update sender', () => {
  it("sends a session's updates one at a time, in order, each until it is taken", () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { title: 'one' }), 'sbx-sprocket-1');
          yield* rig.say('s1', update('s1', { title: 'two' }));
          yield* rig.say('s1', update('s1', { title: 'three' }));
          yield* until('three taken', () => rig.cell.of('update', 's1').length === 6);
          yield* pause(100);
          const sent = rig.cell.of('update', 's1');
          expect(sent.map((call) => call.call.update.title)).toEqual([
            'one',
            'one',
            'one',
            'two',
            'two',
            'three',
          ]);
          expect(sent[0]?.call).toEqual({
            runnerId: RUNNER_ID,
            lease: 4,
            sandboxId: 'sbx-sprocket-1',
            update: update('s1', { title: 'one' }),
          });
          expect(sent[3]?.call).not.toHaveProperty('sandboxId');
          // Retried after a growing wait: 20 ms, then 40.
          expect((sent[1]?.at ?? 0) - (sent[0]?.at ?? 0)).toBeGreaterThanOrEqual(
            FAST.retryFirstMs - 2,
          );
          expect((sent[2]?.at ?? 0) - (sent[1]?.at ?? 0)).toBeGreaterThanOrEqual(
            FAST.retryFirstMs * 2 - 2,
          );
        }),
      {
        script: (script) => {
          // How many times each title's update goes unanswered before it is taken.
          const fails = new Map([
            ['one', 2],
            ['two', 1],
          ]);
          script.update = (_sessionId, call) => {
            const title = call.update.title ?? '';
            const left = fails.get(title) ?? 0;
            if (left > 0) {
              fails.set(title, left - 1);
              return UNREACHABLE;
            }
            return 'applied';
          };
        },
      },
    ));

  it("holds at most UPDATES_HELD_MAX of a session's updates while the cell is away, the oldest title first, never an end, and says so once an outage", () => {
    let updates: 'applied' | Unreachable = UNREACHABLE;
    const titles = (from: number, to: number, prefix: string) =>
      Array.from({ length: to - from + 1 }, (_, i) => `${prefix} ${from + i}`);
    const running = update('s1', { status: 'running', hostUrl: 'https://sbx-sprocket-1.example' });
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          // The first outage: one title on its way, then the host's address and more titles
          // than are held behind it.
          yield* rig.say('s1', update('s1', { title: 'first 0' }));
          yield* until('first 0 sent', () => rig.cell.of('update', 's1').length >= 1);
          yield* rig.say('s1', running);
          for (const title of titles(1, UPDATES_HELD_MAX + 8, 'first')) {
            yield* rig.say('s1', update('s1', { title }));
          }
          updates = 'applied';
          const last = `first ${UPDATES_HELD_MAX + 8}`;
          yield* until('first outage over', () =>
            rig.cell.of('update', 's1').some((call) => call.call.update.title === last),
          );
          yield* pause(100);

          // The second: titles only, then the end, which is never dropped.
          updates = UNREACHABLE;
          const before = rig.cell.of('update', 's1').length;
          yield* rig.say('s1', update('s1', { title: 'second 0' }));
          yield* until('second 0 sent', () => rig.cell.of('update', 's1').length > before);
          for (const title of titles(1, UPDATES_HELD_MAX + 3, 'second')) {
            yield* rig.say('s1', update('s1', { title }));
          }
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          updates = 'applied';
          // Taken, and perhaps released already: its keeper looks every 20 ms.
          yield* until('end applied', () => {
            const state = rig.book.endStateOf('s1');
            return state === 'applied' || state === null;
          });

          const taken = rig.cell
            .of('update', 's1')
            .map((call) => call.call.update)
            .filter((said) => said.title !== 'first 0' && said.title !== 'second 0');
          // The host's address outlives the titles behind it; the oldest titles went.
          expect(taken).toEqual([
            running,
            ...titles(10, UPDATES_HELD_MAX + 8, 'first').map((title) => update('s1', { title })),
            ...titles(4, UPDATES_HELD_MAX + 3, 'second').map((title) => update('s1', { title })),
            update('s1', { status: 'stopped' }),
          ]);
          const said = rig.logged.filter((line) => line.includes('the oldest are dropped'));
          expect(said).toEqual([
            `session s1's updates wait on the cell: past ${UPDATES_HELD_MAX} held, the oldest are dropped`,
            `session s1's updates wait on the cell: past ${UPDATES_HELD_MAX} held, the oldest are dropped`,
          ]);
          for (const line of rig.logged) expect(line).not.toMatch(/(first|second) \d/);
        }),
      {
        script: (script) => {
          script.update = () => updates;
        },
      },
    );
  });

  it('returns before the cell answers', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          // The cell never answers: a say that waited for it would never return.
          yield* rig.say('s1', update('s1', { title: 'one' }));
          yield* rig.say('s1', update('s1', { title: 'two' }));
          yield* until('sent', () => rig.cell.of('update', 's1').length >= 1);
          expect(rig.cell.of('update', 's1').map((call) => call.call.update.title)).toEqual([
            'one',
          ]);
        }),
      {
        script: (script) => {
          script.update = () => 'hang';
        },
      },
    ));

  it('drops an update said for one session about another, with a line', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s2', { title: 'one' }));
          yield* until('logged', () =>
            rig.logged.some((line) => line.includes('s1') && line.includes('another session')),
          );
          yield* pause(100);
          expect(rig.cell.of('update')).toEqual([]);
        }),
      {},
    ));

  it('drops an update of a session it holds no lease of, with a line', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* rig.say('s7', update('s7', { title: 'one' }));
          yield* until('logged', () => rig.logged.some((line) => line.includes('s7')));
          expect(rig.cell.of('update')).toEqual([]);
        }),
      { polling: false },
    ));

  it("marks a session's end said as it goes out, behind what was said before it, then taken", () => {
    let updates: 'applied' | Unreachable = UNREACHABLE;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          rig.copies.set('s1', 'copying');
          yield* rig.say('s1', update('s1', { title: 'one' }));
          yield* until('one sent', () => rig.cell.of('update', 's1').length >= 1);
          expect(rig.book.endStateOf('s1')).toBe('none');
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* pause(60);
          // Behind the title, still going out.
          expect(rig.book.endStateOf('s1')).toBe('none');
          updates = 'applied';
          yield* until('end applied', () => rig.book.endStateOf('s1') === 'applied');
          const sent = rig.cell.of('update', 's1').map((call) => call.call.update);
          expect(sent.at(-1)).toEqual(update('s1', { status: 'stopped' }));
          expect(sent.filter((said) => said.status === 'stopped')).toHaveLength(1);
        }),
      {
        script: (script) => {
          script.update = () => updates;
        },
      },
    );
  });
});

describe('the work: a takeover', () => {
  it('neither claims nor starts one while the runner takes none over', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(startWork('s1', 3, true), startWork('s2', 6));
          yield* until('s2 claimed', () => rig.cell.of('claim', 's2').length === 1);
          // An offer of a takeover is not claimed.
          expect(rig.cell.of('claim', 's1')).toEqual([]);
          // A claim that answers a takeover is neither started, renewed nor released.
          yield* pause(900);
          expect(rig.sessions.calls).toEqual([]);
          expect(rig.cell.of('renew')).toEqual([]);
          expect(rig.cell.of('release')).toEqual([]);
          expect(rig.cell.of('update')).toEqual([]);
          expect(rig.book.size()).toBe(0);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
          expect(rig.logged.some((line) => line.includes('s2') && line.includes('takeover'))).toBe(
            true,
          );
        }),
      {
        script: (script) => {
          script.claim = (sessionId, call) =>
            claimOf(sessionId, call.lease + 1, {
              takeover: { sandboxId: 'sbx-sprocket-2', startedAt: nowSeconds() - 60, copy: null },
            });
        },
      },
    ));

  /** A takeover of a session whose runner went away, as a claim carries it. */
  const takeoverOf = (sandboxId = 'local-0a1b2c3d'): Takeover => ({
    sandboxId,
    startedAt: nowSeconds() - 60,
    copy: { held: 3, bytes: 900, events: 5, appDocuments: 1 },
  });

  /** A cell that offers `s1` as a takeover at 3 and grants it at 4. */
  const offeringTakeover = (script: Script) => {
    script.works.push(startWork('s1', 3, true));
    script.claim = (sessionId, call) =>
      claimOf(sessionId, call.lease + 1, { takeover: takeoverOf() });
  };

  it('claims one offered while the runner takes them over, and takes it over, its key and token in the secrets first', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* until('s1 taken over', () => rig.sessions.of('takeOver', 's1').length === 1);
          expect(rig.cell.of('work')[0]?.query.takeovers).toBe(true);
          expect(rig.cell.of('claim', 's1').map((call) => call.call)).toEqual([
            { runnerId: RUNNER_ID, lease: 3 },
          ]);
          const [taken] = rig.sessions.of('takeOver', 's1');
          expect(taken?.kind === 'takeOver' && taken.claim.takeover).toEqual(takeoverOf());
          expect(rig.sessions.of('start')).toEqual([]);
          expect(rig.sessions.heldWhen(taken)).toEqual(
            expect.arrayContaining([MODEL_KEY, GIT_TOKEN]),
          );
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
        }),
      { takeovers: true, script: offeringTakeover },
    ));

  it('abandons a taken-over session whose renewal is lost, never stopping or releasing it, and forgets its secrets', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* until('s1 taken over', () => rig.sessions.of('takeOver', 's1').length === 1);
          rig.cell.script.renew = () => 'lost';
          yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          // Let go of, its sandbox left to the runner that holds it now: no stop, no release.
          expect(rig.sessions.of('stop')).toEqual([]);
          expect(rig.cell.of('release')).toEqual([]);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        }),
      { takeovers: true, script: offeringTakeover },
    ));

  it('lets the lease of a takeover that could not run go at once, with no end said', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* until('s1 taken over', () => rig.sessions.of('takeOver', 's1').length === 1);
          rig.sessions.unsaid.set('s1', 'release');
          yield* until('released', () => rig.cell.of('release', 's1').length === 1);
          expect(rig.cell.of('release', 's1')[0]?.call).toEqual({ runnerId: RUNNER_ID, lease: 4 });
          expect(rig.cell.of('update', 's1')).toEqual([]);
          yield* until('dropped', () => rig.book.size() === 0);
          expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        }),
      { takeovers: true, script: offeringTakeover },
    ));

  it('forgets, with no call, the lease of a session left as the runner stops, so it runs out at the cell', () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        yield* rig.work.stopTakingWork;
        rig.sessions.unsaid.set('s1', 'leave');
        yield* until('forgotten', () => rig.book.size() === 0);
        yield* rig.work.allReleased;
        const calls = rig.cell.calls.length;
        yield* pause(200);
        expect(rig.cell.calls.slice(calls)).toEqual([]);
        expect(rig.cell.of('release')).toEqual([]);
        expect(rig.cell.of('update')).toEqual([]);
        expect(rig.sessions.of('stop')).toEqual([]);
        expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
        expect(rig.logged).toContain(
          'session s1 is left for another runner to take over: its lease runs out at the cell',
        );
      }),
    ));

  it('renews no lease of a session being left once the runner stops taking work, so the cell offers it the sooner', () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        yield* until('renewed', () => rig.cell.of('renew', 's1').length > 0);
        yield* rig.work.stopTakingWork;
        // Left: its path here over, its end not said.
        const renewals = rig.cell.of('renew', 's1').length;
        // The two-second lease would be renewed twice over by now.
        yield* pause(2000);
        expect(rig.cell.of('renew', 's1').length).toBeLessThanOrEqual(renewals + 1);
        expect(rig.cell.of('release')).toEqual([]);
      }),
    ));

  it("forgets a left session's lease only once the seal its copy holds is answered, and never releases it", () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        yield* rig.work.stopTakingWork;
        rig.copies.set('s1', 'copying');
        rig.sessions.unsaid.set('s1', 'leave');
        yield* pause(300);
        expect(rig.book.size()).toBe(1);
        expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 4 });
        rig.copies.set('s1', 'sealed');
        yield* until('forgotten', () => rig.book.size() === 0);
        expect(rig.cell.of('release')).toEqual([]);
        expect(rig.secrets.values()).toEqual([POOL_TOKEN]);
      }),
    ));

  it('claims no takeover of a session whose path here is not over, and claims it once it is', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.sessions.unsettled.add('s1');
          rig.cell.script.works.push(startWork('s1', 3, true));
          yield* until('ignored', () =>
            rig.logged.includes('ignored a start of session s1: its path here is not over'),
          );
          expect(rig.cell.of('claim', 's1')).toEqual([]);
          rig.sessions.unsettled.delete('s1');
          rig.cell.script.works.push(startWork('s1', 3, true));
          yield* until('s1 taken over', () => rig.sessions.of('takeOver', 's1').length === 1);
        }),
      {
        takeovers: true,
        script: (script) => {
          script.claim = (sessionId, call) =>
            claimOf(sessionId, call.lease + 1, { takeover: takeoverOf() });
        },
      },
    ));

  it('leaves the lease it holds now alone on a late lost for the lease it held before', () => {
    const lateAnswer = Deferred.makeUnsafe<'lost'>();
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          // Held at 4: an update goes out with it and waits on the cell.
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { title: 'Sprocket' }));
          yield* until('the update', () => rig.cell.of('update', 's1').length === 1);
          // Lost at 4, let go; then taken over again at 7.
          rig.book.lose('s1', 4);
          yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          rig.cell.script.claim = (sessionId, call) =>
            claimOf(sessionId, call.lease + 1, { takeover: takeoverOf() });
          rig.cell.script.works.push(startWork('s1', 6, true));
          yield* until('s1 taken over', () => rig.sessions.of('takeOver', 's1').length === 1);
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 7 });
          // The update sent with lease 4 is answered lost only now.
          yield* Deferred.succeed(lateAnswer, 'lost');
          yield* until('the late answer heard', () =>
            rig.logged.includes('the cell answered an update of session s1: lease lost'),
          );
          yield* pause(300);
          expect(rig.book.endStateOf('s1')).toBe('none');
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 7 });
          expect(rig.sessions.of('abandon', 's1')).toHaveLength(1);
        }),
      {
        takeovers: true,
        script: (script) => {
          script.update = (_sessionId, call) =>
            call.lease === 4 ? { later: Deferred.await(lateAnswer) } : 'applied';
        },
      },
    );
  });

  /**
   * Holds `s1` at 4, lets the book lose that lease (as a renewal's `lost` would) and waits for it
   * to be let go, then has the cell offer it again as a takeover at 6, granted at 7.
   */
  const lostThenTakenBack = (rig: Rig) =>
    Effect.gen(function* () {
      rig.book.lose('s1', 4);
      yield* until('abandoned', () => rig.sessions.of('abandon', 's1').length === 1);
      yield* until('dropped', () => rig.book.size() === 0);
      rig.cell.script.claim = (sessionId, call) =>
        claimOf(sessionId, call.lease + 1, { takeover: takeoverOf() });
      rig.cell.script.works.push(startWork('s1', 6, true));
      yield* until('s1 taken over', () => rig.sessions.of('takeOver', 's1').length === 1);
      expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 7 });
    });

  it("forgets what a session's path before left before its keeper looks: one claimed again after a takeover that could not run is not let go for it", () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* until('s1 taken over', () => rig.sessions.of('takeOver', 's1').length === 1);
          rig.sessions.unsaid.set('s1', 'release');
          yield* until('released', () => rig.cell.of('release', 's1').length === 1);
          yield* until('dropped', () => rig.book.size() === 0);
          // Offered again, and claimed at 7.
          rig.cell.script.works.push(startWork('s1', 6, true));
          yield* until('s1 taken over again', () => rig.sessions.of('takeOver', 's1').length === 2);
          yield* pause(300);
          expect(rig.cell.of('release', 's1')).toHaveLength(1);
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 7 });
          // Told before the takeover began, each time.
          expect(
            rig.sessions.calls.flatMap((call) =>
              call.kind === 'claimed' || call.kind === 'takeOver' ? [call.kind] : [],
            ),
          ).toEqual(['claimed', 'takeOver', 'claimed', 'takeOver']);
        }),
      { takeovers: true, script: offeringTakeover },
    ));

  it('never sends an update said under a lease it lost under the lease it claimed since', () => {
    const unanswered = Deferred.makeUnsafe<void>();
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { title: 'said under 4' }));
          yield* until('the update', () => rig.cell.of('update', 's1').length === 1);
          yield* lostThenTakenBack(rig);
          // The call made under 4 goes unanswered after all: the update would be sent again.
          yield* Deferred.succeed(unanswered, undefined);
          yield* until('the old update dropped', () =>
            rig.logged.includes(
              'dropped an update of session s1: it was said under lease 4, and it holds lease 7',
            ),
          );
          yield* rig.say('s1', update('s1', { title: 'said under 7' }));
          yield* until('the new update', () =>
            rig.cell.of('update', 's1').some((call) => call.call.lease === 7),
          );
          yield* pause(200);
          expect(
            rig.cell.of('update', 's1').map((call) => [call.call.lease, call.call.update.title]),
          ).toEqual([
            [4, 'said under 4'],
            [7, 'said under 7'],
          ]);
        }),
      {
        takeovers: true,
        script: (script) => {
          script.update = (_sessionId, call) =>
            call.lease === 4
              ? {
                  later: Deferred.await(unanswered).pipe(
                    Effect.andThen(
                      Effect.fail(
                        new CellUnreachable({
                          problem: 'the cell answered update 503',
                          refused: false,
                        }),
                      ),
                    ),
                  ),
                }
              : 'applied';
        },
      },
    );
  });

  it('never takes an end said under a lease it lost, and answered late, as the end of the lease it claimed since', () => {
    const lateAnswer = Deferred.makeUnsafe<'applied'>();
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          yield* holdS1(rig);
          yield* rig.say('s1', update('s1', { status: 'stopped' }));
          yield* until('the end', () => rig.cell.of('update', 's1').length === 1);
          yield* lostThenTakenBack(rig);
          // The end said under 4 is taken only now: it ends nothing of lease 7.
          yield* Deferred.succeed(lateAnswer, 'applied');
          yield* pause(300);
          expect(rig.book.endStateOf('s1')).toBe('none');
          expect(rig.cell.of('release')).toEqual([]);
          expect(rig.work.leaseOf('s1')).toEqual({ runnerId: RUNNER_ID, lease: 7 });
        }),
      {
        takeovers: true,
        script: (script) => {
          script.update = (_sessionId, call) =>
            call.lease === 4 ? { later: Deferred.await(lateAnswer) } : 'applied';
        },
      },
    );
  });

  it('writes no fresh token heard under a lease it lost once it holds another', () => {
    let renewals = 0;
    return withWork(
      (rig) =>
        Effect.gen(function* () {
          const firstWritten = yield* Deferred.make<void>();
          rig.sessions.gate.wait = (token) =>
            token === FRESH_TOKEN ? Deferred.await(firstWritten) : Effect.void;
          yield* holdS1(rig);
          // Two fresh tokens under 4: the second waits for the first, which the sandbox is
          // still writing.
          yield* until('both tokens held', () => rig.secrets.values().includes(SECOND_TOKEN));
          yield* pause(100);
          expect(rig.sessions.writes).toEqual([`begin ${FRESH_TOKEN}`]);
          yield* lostThenTakenBack(rig);
          yield* Deferred.succeed(firstWritten, undefined);
          yield* until('the second given up', () =>
            rig.logged.includes(
              'session s1: a fresh git token heard under lease 4 is not written: it holds lease 7',
            ),
          );
          yield* pause(200);
          expect(rig.sessions.of('writeGitToken', 's1')).toEqual([
            { kind: 'writeGitToken', sessionId: 's1', token: FRESH_TOKEN },
          ]);
          expect(rig.sessions.writes).toEqual([`begin ${FRESH_TOKEN}`, `end ${FRESH_TOKEN}`]);
        }),
      {
        takeovers: true,
        script: (script) => {
          script.renew = () => {
            renewals += 1;
            const token = renewals === 1 ? FRESH_TOKEN : renewals === 2 ? SECOND_TOKEN : null;
            return renewalIn(
              2,
              token === null ? {} : { gitToken: { token, expiresAt: nowSeconds() + 3600 } },
            );
          };
        },
      },
    );
  });
});

describe('the work: stopping', () => {
  it('stops polling on stopTakingWork, while its keepers renew and release', () =>
    withWork((rig) =>
      Effect.gen(function* () {
        yield* holdS1(rig);
        // Its command still read: not being left.
        rig.sessions.unsettled.add('s1');
        yield* rig.work.stopTakingWork;
        // A poll the loop had already begun may still reach the cell; none after it.
        const polls = rig.cell.of('work').length;
        const renewals = rig.cell.of('renew', 's1').length;
        yield* until('renewed after', () => rig.cell.of('renew', 's1').length > renewals);
        expect(rig.cell.of('work').length).toBeLessThanOrEqual(polls + 1);
        const settled = rig.cell.of('work').length;
        rig.sessions.unsettled.delete('s1');
        yield* rig.say('s1', update('s1', { status: 'stopped' }));
        yield* until('released', () => rig.cell.of('release', 's1').length === 1);
        expect(rig.cell.of('work').length).toBe(settled);
      }),
    ));

  it('answers allReleased once the last lease is let go', () =>
    withWork((rig) =>
      Effect.gen(function* () {
        rig.cell.script.works.push(startWork('s1', 3), startWork('s2', 5));
        yield* until('both started', () => rig.sessions.of('start').length === 2);
        yield* rig.work.stopTakingWork;
        let released = false;
        yield* Effect.forkScoped(
          rig.work.allReleased.pipe(
            Effect.andThen(
              Effect.sync(() => {
                released = true;
              }),
            ),
          ),
        );
        yield* rig.say('s1', update('s1', { status: 'stopped' }));
        yield* until('s1 released', () => rig.cell.of('release', 's1').length === 1);
        yield* pause(100);
        expect(released).toBe(false);
        yield* rig.say('s2', update('s2', { status: 'stopped' }));
        yield* until('all released', () => released);
        expect(rig.book.size()).toBe(0);
      }),
    ));

  it('answers allReleased at once when nothing is held', () =>
    withWork((rig) => rig.work.allReleased, { polling: false }));
});

describe('the work: a poll that fails', () => {
  it('waits longer after each failure, and starts over after a good poll', () =>
    withWork(
      (rig) =>
        Effect.gen(function* () {
          rig.cell.script.works.push(
            UNREACHABLE,
            UNREACHABLE,
            UNREACHABLE,
            UNREACHABLE,
            'none',
            UNREACHABLE,
          );
          yield* until('seven polls', () => rig.cell.of('work').length >= 7);
          const at = rig.cell.of('work').map((call) => call.at);
          const gap = (i: number) => (at[i + 1] ?? 0) - (at[i] ?? 0);
          // 100 ms doubling to the 800 ms cap.
          expect(gap(0)).toBeGreaterThanOrEqual(98);
          expect(gap(1)).toBeGreaterThanOrEqual(198);
          expect(gap(2)).toBeGreaterThanOrEqual(398);
          expect(gap(3)).toBeGreaterThanOrEqual(798);
          // After the good poll, the next failure waits the first wait again, not the cap: a
          // margin of 700 ms that a loaded machine's delays do not close.
          expect(gap(5)).toBeGreaterThanOrEqual(98);
          expect(gap(5)).toBeLessThan(gap(3));
        }),
      { timing: { ...FAST, retryFirstMs: 100, retryMaxMs: 800 } },
    ));
});
