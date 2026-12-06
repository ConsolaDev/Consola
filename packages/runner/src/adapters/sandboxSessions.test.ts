import {
  conversationRecordHead,
  readBatchCall,
  readRunnerMessage,
  readSealCall,
  readUpdateCall,
  SANDBOX_LINKS_PER_SESSION_MAX,
  sealConversationRecordParts,
} from '@consola/runner-protocol';
import type {
  AgentRun,
  Harness,
  SessionClaim,
  SessionStart,
  SessionUpdate,
} from '@consola/runner-protocol';
import {
  FAKE_PORT_HEADER,
  FakeProvider,
  fakePortToken,
  SandboxError,
  sandboxesFrom,
} from '@consola/sandbox';
import type {
  FakeProcess,
  FakeProgram,
  FakeProviderOptions,
  ProviderSandbox,
  SandboxProvider,
} from '@consola/sandbox';
import type * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Queue from 'effect/Queue';
import type * as Scope from 'effect/Scope';
import { describe, expect, it } from 'vite-plus/test';
import type { RecordCopyLimits } from '../core/recordCopies.ts';
import { GIT_TOKEN_FILE, MAX_LINE_BYTES, sessionSecretValuesOf } from '../core/runnerDecisions.ts';
import { makeSessionSecrets } from '../core/sessionSecrets.ts';
import type { SessionSecrets } from '../core/sessionSecrets.ts';
import type { CellApi } from './cellApi.ts';
import { makeRecordCopier } from './recordCopies.ts';
import type { RecordCopier } from './recordCopies.ts';
import { makeSandboxSessions } from './sandboxSessions.ts';
import type { SandboxSessions } from './work.ts';

const RUNNER_SECRET = 'runner-secret-sprocket-0123456789';
const GIT_TOKEN = 'ghs_sprocketGitToken0123';
const FRESH_TOKEN = 'ghs_sprocketFreshToken4567';
const ANTHROPIC_KEY = 'sk-ant-sprocket-0123';
const OPENAI_KEY = 'sk-openai-sprocket-0123';
/** The model key a claim brings, by its session's harness: the workspace's. */
const MODEL_KEYS: Readonly<Record<Harness, string>> = { claude: ANTHROPIC_KEY, codex: OPENAI_KEY };
const SECRET_VALUES = [GIT_TOKEN, FRESH_TOKEN, ANTHROPIC_KEY, OPENAI_KEY, RUNNER_SECRET];
const TOKEN_NEXT = `${GIT_TOKEN_FILE}.next`;
const TOKEN_MOVE = ['mv', '-f', TOKEN_NEXT, GIT_TOKEN_FILE];
const REPOSITORY = 'sprocket/catalog-portal';
const PEM = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAsprocket\n-----END PUBLIC KEY-----\n';

const startOf = (
  sessionId: string,
  { harness = 'claude', repository = REPOSITORY }: { harness?: Harness; repository?: string } = {},
): SessionStart => ({
  type: 'session.start',
  sessionId,
  workspaceId: 'ws-sprocket',
  repository,
  harness,
  passPublicKeyPem: PEM,
});

/** A time far ahead, in whole seconds: the sessions read no lease's or token's expiry. */
const LATER = 4_102_444_800;

/** The cell's claim of `start`: its harness's key and, with a repository, `gitToken`. */
const claimOf = (start: SessionStart, gitToken = GIT_TOKEN): SessionClaim => ({
  lease: 1,
  leaseExpiresAt: LATER,
  start,
  modelKey: MODEL_KEYS[start.harness],
  gitToken: start.repository === undefined ? null : { token: gitToken, expiresAt: LATER },
  takeover: null,
});

/**
 * `mv -f FROM TO`, as the template's shell runs it. The fake's files cannot be removed, so it
 * copies: `FROM` stays behind.
 */
const fakeMv: FakeProgram = (child) => {
  const [, force, from, to] = child.argv;
  if (child.argv.length !== 4 || force !== '-f' || from === undefined || to === undefined) {
    child.stderr('mv: usage\n');
    return 2;
  }
  const content = child.files.read(from);
  if (content === undefined) {
    child.stderr(`mv: ${from}: No such file or directory\n`);
    return 1;
  }
  child.files.write(to, content);
  return 0;
};

/** What the sessions asked of a sandbox, in order: a file written, a command started, a stop, a renewal. */
type SandboxEvent =
  | {
      readonly kind: 'write';
      readonly sandboxId: string;
      readonly path: string;
      readonly text: string;
    }
  | { readonly kind: 'start'; readonly sandboxId: string; readonly argv: readonly string[] }
  | { readonly kind: 'stop' | 'renew'; readonly sandboxId: string };

/** `provider`, each of its sandboxes' writes, commands, stops and renewals recorded in `events`. */
const recording = (provider: SandboxProvider, events: SandboxEvent[]): SandboxProvider => {
  const recorded = (sandbox: ProviderSandbox): ProviderSandbox => ({
    ...sandbox,
    writeFile: async (path, content) => {
      events.push({
        kind: 'write',
        sandboxId: sandbox.id,
        path,
        text: new TextDecoder().decode(content),
      });
      await sandbox.writeFile(path, content);
    },
    start: async (command) => {
      events.push({ kind: 'start', sandboxId: sandbox.id, argv: [...command.argv] });
      return sandbox.start(command);
    },
    stop: async () => {
      events.push({ kind: 'stop', sandboxId: sandbox.id });
      await sandbox.stop();
    },
  });
  const keepAlive = provider.keepAlive;
  return {
    ...(provider.reservedPorts === undefined ? {} : { reservedPorts: provider.reservedPorts }),
    create: async (options) => recorded(await provider.create(options)),
    attach: async (sandboxId) => recorded(await provider.attach(sandboxId)),
    stop: async (sandboxId) => {
      events.push({ kind: 'stop', sandboxId });
      await provider.stop(sandboxId);
    },
    ...(keepAlive === undefined
      ? {}
      : {
          keepAlive: {
            renew: async (sandboxId, lifetimeSeconds) => {
              events.push({ kind: 'renew', sandboxId });
              await keepAlive.renew(sandboxId, lifetimeSeconds);
            },
          },
        }),
  };
};

const line = (value: unknown): string => `${JSON.stringify(value)}\n`;

/** Resolves after `duration`: a provider's call that takes its time. */
const delay = (duration: Duration.Input): Promise<void> =>
  Effect.runPromise(Effect.sleep(duration));

/** A start script that says `ready` on `port` and runs until its sandbox stops. */
const readyUntilStopped =
  (port = 4100) =>
  async (child: FakeProcess) => {
    child.stdout(line({ type: 'ready', port }));
    await child.killed;
  };

/** One call of the work's update sender, as the sessions made it. */
type SaidCall = {
  readonly sessionId: string;
  readonly update: SessionUpdate;
  readonly sandboxId?: string;
};

type Harnessed = {
  readonly fake: FakeProvider;
  readonly sessions: SandboxSessions;
  /** What the runner scrubs, as the work holds it: a claim's key and token join it at `start`. */
  readonly secrets: SessionSecrets;
  /**
   * As the work starts a claimed session: its key, token and relay tokens held first, then
   * `start(claim)`.
   */
  readonly start: (start: SessionStart, gitToken?: string) => Effect.Effect<void>;
  /** The next update with something to say (not a sandbox's id alone); dies when none comes in time. */
  readonly next: Effect.Effect<SessionUpdate>;
  /** Every update said so far with something to say. */
  readonly sent: readonly SessionUpdate[];
  /** Every call of the update sender, a sandbox's id alone included, in order. */
  readonly said: readonly SaidCall[];
  /** Every call the cell would refuse to read (`readUpdateCall`), with its reason. */
  readonly unreadable: readonly string[];
  /** What the sessions asked of each sandbox, in order (`recording`). */
  readonly events: readonly SandboxEvent[];
  /** Every line logged so far. */
  readonly logged: readonly string[];
  /**
   * Waits for the session's own path to finish (its "ended" log, which comes once its end is
   * said and its sandbox stopped); dies when it does not in time. Never `stopAll`, which would
   * stop the sandbox anyway.
   */
  readonly untilEnded: (sessionId: string) => Effect.Effect<void>;
  /** Every record message the sessions' copies sent the cell, parsed, in order. */
  readonly recorded: () => ReadonlyArray<Record<string, unknown>>;
  readonly records: RecordCopier;
};

const UPDATE_TIMEOUT = Duration.seconds(10);
/** Under the test's own 5 s, so a session that never ends fails with what it logged. */
const ENDED_TIMEOUT = Duration.seconds(4);

/**
 * The fake's own `attach` and `stop` by id, for a test's provider that changes only how a sandbox
 * is made: a provider answers both (`SandboxProvider`).
 */
const byId = (fake: FakeProvider): Pick<SandboxProvider, 'attach' | 'stop'> => ({
  attach: (sandboxId) => fake.attach(sandboxId),
  stop: (sandboxId) => fake.stop(sandboxId),
});

/**
 * The fake, but each sandbox ends in real time when its lifetime runs out, as E2B ends one: its
 * commands are killed (`wait` answers null) and it is gone. A renewal gives it a lifetime from
 * now. Its sandboxes renew (`keepAlive`), as E2B's do.
 */
const endingAtTheirLifetime = (fake: FakeProvider): SandboxProvider => {
  const ends = new Map<string, Fiber.Fiber<void>>();
  const endIn = (sandboxId: string, lifetimeSeconds: number | undefined) => {
    const before = ends.get(sandboxId);
    if (before !== undefined) Effect.runFork(Fiber.interrupt(before));
    if (lifetimeSeconds === undefined) return;
    const end = Effect.sleep(Duration.seconds(lifetimeSeconds)).pipe(
      Effect.andThen(Effect.promise(() => fake.stop(sandboxId))),
    );
    ends.set(sandboxId, Effect.runFork(end));
  };
  return {
    ...byId(fake),
    create: async (options) => {
      const sandbox = await fake.create(options);
      endIn(sandbox.id, options.lifetimeSeconds);
      return sandbox;
    },
    keepAlive: {
      renew: async (sandboxId, lifetimeSeconds) => {
        await fake.keepAlive?.renew(sandboxId, lifetimeSeconds);
        endIn(sandboxId, lifetimeSeconds);
      },
    },
  };
};

/** Sessions over a fake provider with `programs` (and `mv`), saying into a queue a test reads. */
const harness = Effect.fn('harness')(function* (
  options: {
    readonly fake?: FakeProviderOptions;
    readonly provider?: (fake: FakeProvider) => SandboxProvider;
    readonly maxLifetime?: Duration.Input;
    readonly exitLineGrace?: Duration.Input;
    readonly stopTimeout?: Duration.Input;
    readonly hostFinishGrace?: Duration.Input;
    readonly shutdownStopTimeout?: Duration.Input;
    readonly callTimeout?: Duration.Input;
    readonly leaseRenewEvery?: Duration.Input;
    readonly harnesses?: readonly Harness[];
    readonly template?: string;
    readonly recordLimits?: Partial<RecordCopyLimits>;
  } = {},
) {
  const fake = new FakeProvider({
    templates: { 'consola-session': {} },
    ...options.fake,
    programs: { mv: fakeMv, ...options.fake?.programs },
  });
  const updates = yield* Queue.unbounded<SessionUpdate, Cause.Done>();
  const sent: SessionUpdate[] = [];
  const said: SaidCall[] = [];
  const unreadable: string[] = [];
  const events: SandboxEvent[] = [];
  const logged: string[] = [];
  const recordedTexts: string[] = [];
  const secrets = makeSessionSecrets([RUNNER_SECRET]);
  /**
   * The cell's record calls: each read from its wire form as the cell reads it, its message
   * recorded, and acknowledged at once.
   */
  const cell: Pick<CellApi, 'batch' | 'seal'> = {
    batch: (sessionId, call) =>
      Effect.sync(() => {
        const read = readBatchCall(JSON.parse(JSON.stringify(call)), sessionId);
        if (!read.ok) unreadable.push(read.reason);
        recordedTexts.push(JSON.stringify(call.batch));
        return { type: 'record.ack', sessionId, sequence: call.batch.sequence } as const;
      }),
    seal: (sessionId, call) =>
      Effect.sync(() => {
        const read = readSealCall(JSON.parse(JSON.stringify(call)), sessionId);
        if (!read.ok) unreadable.push(read.reason);
        recordedTexts.push(JSON.stringify(call.seal));
        return { type: 'record.ack', sessionId, sequence: call.seal.sequence } as const;
      }),
  };
  const records = yield* makeRecordCopier({
    cell,
    // The work holds every session's lease here.
    leases: { leaseOf: () => ({ runnerId: 'runner-sprocket-1', lease: 1 }), lose: () => undefined },
    secrets,
    log: (message) => Effect.sync(() => logged.push(message)),
    limits: { batchWaitMs: 0, ...options.recordLimits },
    tick: Duration.millis(10),
  });
  yield* Effect.forkScoped(records.run);
  const sessions = yield* makeSandboxSessions({
    sandboxes: sandboxesFrom(recording(options.provider?.(fake) ?? fake, events)),
    ...(options.template === undefined ? {} : { template: options.template }),
    harnesses: options.harnesses ?? ['claude', 'codex'],
    secrets,
    idleMinutes: 10,
    maxLifetime: options.maxLifetime ?? Duration.hours(8),
    exitLineGrace: options.exitLineGrace ?? Duration.seconds(30),
    ...(options.stopTimeout === undefined ? {} : { stopTimeout: options.stopTimeout }),
    // A second: the fake's sandboxes have no finish script unless a test gives one (exit 127),
    // and a provider whose every command hangs holds a finish no longer than this.
    hostFinishGrace: options.hostFinishGrace ?? Duration.seconds(1),
    ...(options.shutdownStopTimeout === undefined
      ? {}
      : { shutdownStopTimeout: options.shutdownStopTimeout }),
    ...(options.callTimeout === undefined ? {} : { callTimeout: options.callTimeout }),
    ...(options.leaseRenewEvery === undefined ? {} : { leaseRenewEvery: options.leaseRenewEvery }),
    say: (sessionId, update, sandboxId) =>
      Effect.sync(() => {
        said.push(
          sandboxId === undefined ? { sessionId, update } : { sessionId, update, sandboxId },
        );
        // As the update sender would send it, read as the cell reads it.
        const call = { runnerId: 'runner-sprocket-1', lease: 1, update };
        const read = readUpdateCall(
          JSON.parse(JSON.stringify(sandboxId === undefined ? call : { ...call, sandboxId })),
          sessionId,
        );
        if (!read.ok) unreadable.push(read.reason);
        const { type: _type, sessionId: _sessionId, ...change } = update;
        if (Object.keys(change).length === 0) return;
        sent.push(update);
        Queue.offerUnsafe(updates, update);
      }),
    records,
    log: (message) => Effect.sync(() => logged.push(message)),
  });
  const harnessed: Harnessed = {
    fake,
    sessions,
    secrets,
    start: (start, gitToken = GIT_TOKEN) =>
      Effect.suspend(() => {
        const claim = claimOf(start, gitToken);
        secrets.add(start.sessionId, [
          claim.modelKey,
          ...(claim.gitToken === null ? [] : [claim.gitToken.token]),
          ...sessionSecretValuesOf(start),
        ]);
        return sessions.start(claim);
      }),
    next: Queue.take(updates).pipe(
      Effect.timeoutOrElse({
        duration: UPDATE_TIMEOUT,
        orElse: () => Effect.die(new Error(`no update in time; sent ${JSON.stringify(sent)}`)),
      }),
      Effect.orDie,
    ),
    sent,
    said,
    unreadable,
    events,
    logged,
    untilEnded: (sessionId) =>
      Effect.gen(function* () {
        while (!logged.includes(`session ${sessionId}: ended`)) {
          yield* Effect.sleep(Duration.millis(10));
        }
      }).pipe(
        Effect.timeoutOrElse({
          duration: ENDED_TIMEOUT,
          orElse: () =>
            Effect.die(new Error(`session ${sessionId} did not end; logged ${logged.join(' | ')}`)),
        }),
      ),
    recorded: () => recordedTexts.map((text) => JSON.parse(text) as Record<string, unknown>),
    records,
  };
  return harnessed;
});

const run = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

/**
 * Nothing secret was said to the cell, logged or recorded, or put on a command line in a sandbox
 * or in its variables but as its harness's own key; and the cell would read every call.
 */
const expectNoSecret = (h: Harnessed) => {
  const said = JSON.stringify({ said: h.said, logged: h.logged, recorded: h.recorded() });
  for (const secret of SECRET_VALUES) expect(said).not.toContain(secret);
  const commandLines = JSON.stringify(
    h.fake.sandboxes.flatMap((sandbox) => sandbox.commands.map((command) => command.argv)),
  );
  for (const secret of SECRET_VALUES) expect(commandLines).not.toContain(secret);
  for (const sandbox of h.fake.sandboxes) {
    const variables = JSON.stringify(sandbox.env);
    for (const token of [GIT_TOKEN, FRESH_TOKEN, RUNNER_SECRET]) {
      expect(variables).not.toContain(token);
    }
  }
  expect(h.unreadable).toEqual([]);
};

/** The writes and commands asked of a sandbox, in order, as `[kind, path or argv, text?]`. */
const writesAndCommands = (h: Harnessed) =>
  h.events.flatMap((event) =>
    event.kind === 'write'
      ? [['write', event.path, event.text]]
      : event.kind === 'start'
        ? [['start', event.argv.join(' ')]]
        : [],
  );

const finalsOf = (sent: readonly SessionUpdate[], sessionId: string) =>
  sent.filter(
    (update) =>
      update.sessionId === sessionId && (update.status === 'stopped' || update.status === 'failed'),
  );

describe('makeSandboxSessions', () => {
  it("creates the sandbox from the session template with the session's variables, the claim's model key alone, no token, and its ports locked", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-1'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        const [sandbox] = h.fake.sandboxes;
        expect(sandbox?.template).toBe('consola-session');
        // Locked: the gateway reaches it with the headers `ready` reports, and no one else does.
        expect(sandbox?.publicPorts).toBe(false);
        expect(sandbox?.env).toEqual({
          CONSOLA_SESSION_ID: 'session-acme-1',
          CONSOLA_HARNESS: 'claude',
          CONSOLA_REPOSITORY: REPOSITORY,
          CONSOLA_PASS_PUBLIC_KEY: PEM,
          CONSOLA_SESSION_IDLE_MINUTES: '10',
          CONSOLA_GIT_TOKEN_FILE: '/workspace/.consola/git-token',
          ANTHROPIC_API_KEY: ANTHROPIC_KEY,
        });
        for (const name of ['OPENAI_API_KEY', 'GIT_TOKEN', 'GH_TOKEN', 'CONSOLA_GH_TOKEN_FILE']) {
          expect(sandbox?.env).not.toHaveProperty(name);
        }
        // The token goes to its file, by a command that names no token, before the start script.
        expect(sandbox?.commands.map((command) => command.argv)).toEqual([
          TOKEN_MOVE,
          ['consola-session-start'],
        ]);
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  it('gives a codex session the OpenAI key and not the Anthropic one', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-codex', { harness: 'codex' }));
        yield* h.next;
        const env = h.fake.sandboxes[0]?.env ?? {};
        expect(env.OPENAI_API_KEY).toBe(OPENAI_KEY);
        expect(env).not.toHaveProperty('ANTHROPIC_API_KEY');
        yield* h.sessions.stopAll;
      }),
    ));

  it('exposes the port ready names, not a fixed one, and says the session runs at its address', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped(4100) } },
        });
        yield* h.start(startOf('session-acme-2'));
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-2',
          status: 'running',
          hostUrl: 'https://4100-fake-1.fake-sandbox.test',
          // Its ports are locked: reaching them needs the sandbox's credential.
          hostHeaders: { [FAKE_PORT_HEADER]: fakePortToken('fake-1') },
        });
        expect(h.fake.sandboxes[0]?.exposedPorts).toEqual([4100]);
        yield* h.sessions.stopAll;
      }),
    ));

  it("says the headers a locked sandbox's port needs with its address, and logs them nowhere", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped(4100) } },
        });
        yield* h.start(startOf('session-acme-2'));
        const headers = { [FAKE_PORT_HEADER]: fakePortToken('fake-1') };
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-2',
          status: 'running',
          hostUrl: 'https://4100-fake-1.fake-sandbox.test',
          hostHeaders: headers,
        });
        yield* h.sessions.stopAll;
        expect(h.logged.join('\n')).not.toContain(fakePortToken('fake-1'));
      }),
    ));

  it('exposes the port a sandbox-link line names, once, and says the link with its headers and its end', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            // As E2B's daemon holds 49983.
            reservedPorts: [49_983],
            programs: {
              'consola-session-start': async (child: FakeProcess) => {
                // Before ready: nothing is exposed for it.
                child.stdout(line({ type: 'sandbox-link', port: 3000 }));
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(line({ type: 'sandbox-link', port: 5173 }));
                // The host's own port, the provider's, and the same port again: nothing more.
                child.stdout(line({ type: 'sandbox-link', port: 4100 }));
                child.stdout(line({ type: 'sandbox-link', port: 49_983 }));
                child.stdout(line({ type: 'sandbox-link', port: 5173 }));
                await child.killed;
              },
            },
          },
        });
        const startedAtSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        yield* h.start(startOf('session-acme-2'));
        const headers = { [FAKE_PORT_HEADER]: fakePortToken('fake-1') };
        expect(yield* h.next).toMatchObject({ status: 'running' });
        const linked = yield* h.next;
        expect(linked).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-2',
          link: {
            port: 5173,
            url: 'https://5173-fake-1.fake-sandbox.test',
            headers,
            endsBy: expect.any(Number),
          },
        });
        // Its end is the sandbox's lifetime cap, never before the session started.
        expect(linked.link?.endsBy).toBeGreaterThan(startedAtSeconds);
        yield* Effect.sleep(Duration.millis(200));
        expect(h.fake.sandboxes[0]?.exposedPorts).toEqual([4100, 5173]);
        expect(h.sent.filter((update) => update.link !== undefined)).toHaveLength(1);
        expect(h.logged.join('\n')).toMatch(/port 3000 has no link: its host is not ready/);
        expect(h.logged.join('\n')).toMatch(/port 4100 has no link: it names the host's own port/);
        expect(h.logged.join('\n')).toMatch(
          /port 49983 has no link: it names a port the sandbox provider's own service holds/,
        );
        yield* h.sessions.stopAll;
        expect(h.logged.join('\n')).not.toContain(fakePortToken('fake-1'));
      }),
    ));

  it('exposes no more ports than a session may link', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child: FakeProcess) => {
                child.stdout(line({ type: 'ready', port: 4100 }));
                for (let port = 5000; port < 5000 + SANDBOX_LINKS_PER_SESSION_MAX + 2; port += 1) {
                  child.stdout(line({ type: 'sandbox-link', port }));
                }
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-2'));
        for (let at = 0; at <= SANDBOX_LINKS_PER_SESSION_MAX; at += 1) yield* h.next;
        yield* Effect.sleep(Duration.millis(200));
        expect(h.fake.sandboxes[0]?.exposedPorts).toHaveLength(1 + SANDBOX_LINKS_PER_SESSION_MAX);
        expect(h.logged.join('\n')).toMatch(/links already/);
        yield* h.sessions.stopAll;
      }),
    ));

  it('turns a title line into a title update, however the output is split', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                const printed = `${line({ type: 'ready', port: 4100 })}${line({ type: 'status', status: 'working' })}${line({ type: 'title', title: 'Sprocket catalog' })}`;
                child.stdout(printed.slice(0, 20));
                child.stdout(printed.slice(20, 61));
                child.stdout(printed.slice(61));
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-3'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-3',
          title: 'Sprocket catalog',
        });
        yield* h.sessions.stopAll;
      }),
    ));

  it('takes the secrets out of a title before the cell hears it', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(
                  line({ type: 'title', title: `Push with ${GIT_TOKEN} (${ANTHROPIC_KEY})` }),
                );
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-title'));
        yield* h.next;
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-title',
          title: 'Push with [redacted] ([redacted])',
        });
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  it('stops the sandbox when the host ends after its exit line, and says stopped once', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': (child) => {
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(line({ type: 'exit', reason: 'idle' }));
                return 0;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-4'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-4',
          status: 'stopped',
        });
        yield* h.untilEnded('session-acme-4');
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        expect(finalsOf(h.sent, 'session-acme-4')).toHaveLength(1);
      }),
    ));

  it("stops a sandbox whose host printed its exit line and did not end, after the exit line's grace", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          exitLineGrace: Duration.millis(200),
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(line({ type: 'exit', reason: 'idle' }));
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-5'));
        yield* h.next;
        expect(yield* h.next).toMatchObject({ status: 'stopped' });
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
      }),
    ));

  it.each([
    [
      'the provider refuses to create it',
      { failCreate: () => 'E2B: the sandbox quota for this team is used up' },
      'E2B: the sandbox quota for this team is used up',
    ],
    [
      'the session template is missing',
      { templates: { base: {} } },
      'There is no template named consola-session.',
    ],
  ])("is failed with the provider's message when %s", (_case, fake, message) =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({ fake });
        yield* h.start(startOf('session-acme-6'));
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-6',
          status: 'failed',
          error: message,
        });
        expect(h.fake.sandboxes).toHaveLength(0);
      }),
    ),
  );

  it("takes the git token and the API keys out of a failure's message before the cell hears it", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            failCreate: () =>
              `cannot clone https://x-access-token:${GIT_TOKEN}@github.com/${REPOSITORY} (${ANTHROPIC_KEY})`,
          },
        });
        yield* h.start(startOf('session-acme-7'));
        const failed = yield* h.next;
        expect(failed.status).toBe('failed');
        expect(failed.error).toBe(
          `cannot clone https://x-access-token:[redacted]@github.com/${REPOSITORY} ([redacted])`,
        );
        expectNoSecret(h);
      }),
    ));

  it("is failed with the start script's message when the clone fails, once", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': (child) => {
                child.stderr(`fatal: could not read from https://github.com (${GIT_TOKEN})\n`);
                child.stdout(
                  line({ type: 'exit', reason: 'clone-failed', message: 'Repository not found' }),
                );
                return 1;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-8'));
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-8',
          status: 'failed',
          error: 'Repository not found',
        });
        yield* h.untilEnded('session-acme-8');
        expect(finalsOf(h.sent, 'session-acme-8')).toHaveLength(1);
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        expectNoSecret(h);
      }),
    ));

  it('stops the sandbox of a session whose clone failed while its command runs on, and exposes no port for it', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                child.stdout(
                  line({ type: 'exit', reason: 'clone-failed', message: 'Repository not found' }),
                );
                child.stdout(line({ type: 'ready', port: 4100 }));
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-17'));
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-17',
          status: 'failed',
          error: 'Repository not found',
        });
        // The session's own path stops it: no stopAll, no lifetime cap (eight hours here).
        yield* h.untilEnded('session-acme-17');
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        expect(h.fake.sandboxes[0]?.exposedPorts).toEqual([]);
        expect(h.sent).toHaveLength(1);
      }),
    ));

  it('is not settled while a session whose end is said still stops its sandbox and reads its command, and is once that is over', () =>
    run(
      Effect.gen(function* () {
        // The sandbox's stop waits for the test, so the command runs on behind the end said.
        let letStop: () => void = () => undefined;
        const stopHeld = new Promise<void>((done) => {
          letStop = done;
        });
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                child.stdout(
                  line({ type: 'exit', reason: 'clone-failed', message: 'Repository not found' }),
                );
                await child.killed;
              },
            },
          },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                stop: async () => {
                  await stopHeld;
                  await sandbox.stop();
                },
              };
            },
          }),
        });
        // A session the runner never started has nothing left to read.
        expect(h.sessions.settled('session-acme-41')).toBe(true);
        yield* h.start(startOf('session-acme-41'));
        expect(h.sessions.settled('session-acme-41')).toBe(false);
        expect(yield* h.next).toMatchObject({ status: 'failed', error: 'Repository not found' });
        // Its end is said, so the work may hear it taken; its command still runs.
        yield* Effect.sleep(Duration.millis(200));
        expect(h.fake.sandboxes[0]?.state).toBe('running');
        expect(h.sessions.settled('session-acme-41')).toBe(false);
        letStop();
        yield* h.untilEnded('session-acme-41');
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        expect(h.sessions.settled('session-acme-41')).toBe(true);
        expectNoSecret(h);
      }),
    ));

  it('is settled once a session is let go, though its command runs on', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-42'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(h.sessions.settled('session-acme-42')).toBe(false);
        yield* h.sessions.abandon('session-acme-42');
        expect(h.sessions.settled('session-acme-42')).toBe(true);
        expect(h.fake.sandboxes[0]?.state).toBe('running');
      }),
    ));

  it("reads the start script's clone-failed only before ready", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(
                  line({ type: 'exit', reason: 'clone-failed', message: 'Repository not found' }),
                );
                child.stdout(line({ type: 'title', title: 'Sprocket catalog' }));
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-18'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-18',
          title: 'Sprocket catalog',
        });
        expect(h.fake.sandboxes[0]?.state).toBe('running');
        yield* h.sessions.stop('session-acme-18');
        expect(finalsOf(h.sent, 'session-acme-18')).toEqual([
          { type: 'session.update', sessionId: 'session-acme-18', status: 'stopped' },
        ]);
      }),
    ));

  it('is failed with the last line on stderr when the start command exits before ready', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': (child) => {
                child.stderr('consola-host: warning: turns in /workspace/repo load…\n');
                child.stderr(
                  `consola-host: Cannot listen on 0.0.0.0:7420: EADDRINUSE (${GIT_TOKEN}).\n`,
                );
                return 1;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-9'));
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-9',
          status: 'failed',
          error: 'consola-host: Cannot listen on 0.0.0.0:7420: EADDRINUSE ([redacted]).',
        });
        yield* h.untilEnded('session-acme-9');
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
      }),
    ));

  it('is failed, and stops the sandbox, when the port ready names cannot be exposed', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                exposePort: async () => {
                  throw new SandboxError('provider', `no route to port (token ${GIT_TOKEN})`);
                },
              };
            },
          }),
        });
        yield* h.start(startOf('session-acme-10'));
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-10',
          status: 'failed',
          error: 'no route to port (token [redacted])',
        });
        yield* h.untilEnded('session-acme-10');
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        expect(finalsOf(h.sent, 'session-acme-10')).toHaveLength(1);
      }),
    ));

  it("stops the sandbox on the cell's stop and says stopped once", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-11'));
        yield* h.next;
        yield* h.sessions.stop('session-acme-11');
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        expect(finalsOf(h.sent, 'session-acme-11')).toEqual([
          { type: 'session.update', sessionId: 'session-acme-11', status: 'stopped' },
        ]);
        yield* h.sessions.stop('session-acme-11');
        expect(finalsOf(h.sent, 'session-acme-11')).toHaveLength(1);
      }),
    ));

  it.each([
    ["the cell's stop", (sessions: SandboxSessions) => sessions.stop('session-acme-19')],
    ['the runner stopping', (sessions: SandboxSessions) => sessions.stopAll],
  ])(
    "says the session's end on %s when its sandbox's stop never returns, once the stop times out",
    (_case, stopping) =>
      run(
        Effect.gen(function* () {
          const h = yield* harness({
            stopTimeout: Duration.millis(200),
            fake: { programs: { 'consola-session-start': readyUntilStopped() } },
            provider: (fake) => ({
              ...byId(fake),
              create: async (options) => {
                const sandbox = await fake.create(options);
                return { ...sandbox, stop: () => new Promise<void>(() => undefined) };
              },
            }),
          });
          yield* h.start(startOf('session-acme-19'));
          expect(yield* h.next).toMatchObject({ status: 'running' });
          yield* stopping(h.sessions).pipe(
            Effect.timeoutOrElse({
              duration: ENDED_TIMEOUT,
              orElse: () =>
                Effect.die(new Error(`the stop never returned; logged ${h.logged.join(' | ')}`)),
            }),
          );
          expect(finalsOf(h.sent, 'session-acme-19')).toEqual([
            { type: 'session.update', sessionId: 'session-acme-19', status: 'stopped' },
          ]);
          expect(h.logged).toContain(
            'session session-acme-19: its sandbox did not stop within 0.2 s; the runner goes on without it',
          );
        }),
      ),
  );

  it("says each session's end when the runner stops before its sandbox's stop returns, and gives that stop less than the grace", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          shutdownStopTimeout: Duration.millis(300),
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return { ...sandbox, stop: () => new Promise<void>(() => undefined) };
            },
          }),
        });
        yield* h.start(startOf('session-acme-20'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        // The normal stop timeout is the default 30 s: only the shutdown's bound can end this.
        const stopping = yield* h.sessions.stopAll.pipe(Effect.forkChild);
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-20',
          status: 'stopped',
        });
        expect(h.logged).not.toContain('session session-acme-20: ended');
        yield* Fiber.join(stopping).pipe(
          Effect.timeoutOrElse({
            duration: ENDED_TIMEOUT,
            orElse: () =>
              Effect.die(new Error(`stopAll never returned; logged ${h.logged.join(' | ')}`)),
          }),
        );
        expect(h.logged).toContain(
          'session session-acme-20: its sandbox did not stop within 0.3 s of the runner stopping; the runner goes on without it',
        );
        expect(finalsOf(h.sent, 'session-acme-20')).toHaveLength(1);
      }),
    ));

  it.each<[string, (fake: FakeProvider) => SandboxProvider, RegExp]>([
    [
      'its sandbox is never made',
      (fake) => ({ ...byId(fake), create: () => new Promise(() => undefined) }),
      /^The sandbox was not made within 0\.3 s\.$/,
    ],
    [
      'its start command never starts',
      (fake) => ({
        ...byId(fake),
        create: async (options) => {
          const sandbox = await fake.create(options);
          // The start script alone: the token's file is put in place first.
          return {
            ...sandbox,
            start: (command) =>
              command.argv[0] === 'consola-session-start'
                ? new Promise(() => undefined)
                : sandbox.start(command),
          };
        },
      }),
      /^The sandbox did not start the session within 0\.3 s\.$/,
    ],
    [
      'its port is never exposed',
      (fake) => ({
        ...byId(fake),
        create: async (options) => {
          const sandbox = await fake.create(options);
          return { ...sandbox, exposePort: () => new Promise(() => undefined) };
        },
      }),
      /^The sandbox did not expose the session's port within 0\.3 s\.$/,
    ],
  ])('is failed, its sandbox stopped, when %s in time', (_name, provider, error) =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          callTimeout: Duration.millis(300),
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider,
        });
        yield* h.start(startOf('session-acme-30'));
        const failed = yield* h.next;
        expect(failed).toMatchObject({ sessionId: 'session-acme-30', status: 'failed' });
        expect(failed.error).toMatch(error);
        yield* h.untilEnded('session-acme-30');
        expect(finalsOf(h.sent, 'session-acme-30')).toHaveLength(1);
        for (const record of h.fake.sandboxes) expect(record.state).toBe('stopped');
      }),
    ),
  );

  it('stops a sandbox that is made after its create timed out', () =>
    run(
      Effect.gen(function* () {
        let resolveCreate: (() => void) | undefined;
        const h = yield* harness({
          callTimeout: Duration.millis(200),
          provider: (fake) => ({
            ...byId(fake),
            create: (options) =>
              new Promise((resolve) => {
                resolveCreate = () => resolve(fake.create(options));
              }),
          }),
        });
        yield* h.start(startOf('session-acme-31'));
        expect(yield* h.next).toMatchObject({ status: 'failed' });
        resolveCreate?.();
        yield* Effect.gen(function* () {
          while (h.fake.sandboxes[0]?.state !== 'stopped') yield* Effect.sleep(Duration.millis(10));
        }).pipe(Effect.timeout(Duration.seconds(4)), Effect.orDie);
        expect(h.logged).toContain(
          'session session-acme-31: its sandbox was made after its create timed out; it is stopped',
        );
      }),
    ));

  it('bounds a stop that begins after the runner began stopping by what is left of the shutdown', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          shutdownStopTimeout: Duration.millis(1200),
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          // Made a second after it was asked for, a sandbox whose stop never returns.
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              await delay(Duration.seconds(1));
              const sandbox = await fake.create(options);
              return { ...sandbox, stop: () => new Promise<void>(() => undefined) };
            },
          }),
        });
        yield* h.start(startOf('session-acme-32'));
        const startedAt = yield* Clock.currentTimeMillis;
        yield* h.sessions.stopAll.pipe(
          Effect.timeoutOrElse({
            duration: ENDED_TIMEOUT,
            orElse: () =>
              Effect.die(new Error(`stopAll never returned; logged ${h.logged.join(' | ')}`)),
          }),
        );
        // Its stop began a second in, and got the 0.2 s the shutdown had left, not 1.2 s more.
        const tookMs = (yield* Clock.currentTimeMillis) - startedAt;
        expect(tookMs).toBeGreaterThanOrEqual(1100);
        expect(tookMs).toBeLessThan(1900);
        expect(h.logged).toContain(
          'session session-acme-32: its sandbox did not stop within 1.2 s of the runner stopping; the runner goes on without it',
        );
        expect(finalsOf(h.sent, 'session-acme-32')).toHaveLength(1);
      }),
    ));

  it("waits for a stopped sandbox's command no later than the shutdown's bound", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          shutdownStopTimeout: Duration.millis(300),
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          // The sandbox stops, but its command never says it ended.
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                start: async (command) => {
                  const running = await sandbox.start(command);
                  // The start script's alone: the token's file is put in place first.
                  if (command.argv[0] !== 'consola-session-start') return running;
                  return { ...running, wait: () => new Promise(() => undefined) };
                },
              };
            },
          }),
        });
        yield* h.start(startOf('session-acme-33'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        // The cell's stop: the sandbox stops, then its command is waited for, up to 10 s.
        const stopping = yield* h.sessions.stop('session-acme-33').pipe(Effect.forkChild);
        yield* Effect.gen(function* () {
          while (h.fake.sandboxes[0]?.state !== 'stopped') yield* Effect.sleep(Duration.millis(10));
        }).pipe(Effect.timeout(Duration.seconds(4)), Effect.orDie);
        // The runner stops meanwhile: that wait ends with the shutdown's 0.3 s.
        yield* h.sessions.stopAll.pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(3),
            orElse: () =>
              Effect.die(new Error(`stopAll waited on; logged ${h.logged.join(' | ')}`)),
          }),
        );
        yield* Fiber.join(stopping);
        expect(finalsOf(h.sent, 'session-acme-33')).toEqual([
          { type: 'session.update', sessionId: 'session-acme-33', status: 'stopped' },
        ]);
      }),
    ));

  it('asks again a sandbox whose stop fails, and stops it', () =>
    run(
      Effect.gen(function* () {
        let stops = 0;
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                stop: async () => {
                  stops += 1;
                  if (stops <= 2) {
                    throw new SandboxError('provider', `E2B: kill failed (token ${GIT_TOKEN})`);
                  }
                  await sandbox.stop();
                },
              };
            },
          }),
        });
        yield* h.start(startOf('session-acme-21'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* h.sessions.stop('session-acme-21');
        expect(stops).toBe(3);
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        expect(h.logged.filter((each) => each.includes('did not stop'))).toEqual([
          'session session-acme-21: its sandbox did not stop (attempt 1 of 3): E2B: kill failed (token [redacted])',
          'session session-acme-21: its sandbox did not stop (attempt 2 of 3): E2B: kill failed (token [redacted])',
        ]);
        expect(finalsOf(h.sent, 'session-acme-21')).toEqual([
          { type: 'session.update', sessionId: 'session-acme-21', status: 'stopped' },
        ]);
        expectNoSecret(h);
      }),
    ));

  it("stops a sandbox on the cell's stop before its host is ready, and says it failed, never stopped", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-12'));
        yield* h.sessions.stop('session-acme-12');
        expect(h.fake.sandboxes.every((sandbox) => sandbox.state === 'stopped')).toBe(true);
        // The cell keeps a starting session starting on a `stopped`.
        expect(h.sent).toEqual([
          {
            type: 'session.update',
            sessionId: 'session-acme-12',
            status: 'failed',
            error: 'The session was stopped before it was ready.',
          },
        ]);
      }),
    ));

  it('is failed, with no sandbox, for a harness the runner does not run', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          harnesses: ['claude'],
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-13', { harness: 'codex' }));
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-13',
          status: 'failed',
          error: 'This runner does not run codex.',
        });
        yield* h.untilEnded('session-acme-13');
        expect(h.fake.sandboxes).toHaveLength(0);
        expect(h.said).toHaveLength(1);
      }),
    ));

  it('stops the sandbox at the lifetime cap, and says stopped', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          maxLifetime: Duration.millis(300),
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-14'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-14',
          status: 'stopped',
        });
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
      }),
    ));

  it('gives a sandbox the whole lifetime cap where its provider cannot renew one', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-cap'));
        yield* h.next;
        // Eight hours, less the moment it took to make: the provider stops it by the cap.
        const lifetime = h.fake.sandboxes[0]?.lifetimeSeconds ?? 0;
        expect(lifetime).toBeLessThanOrEqual(8 * 3600);
        expect(lifetime).toBeGreaterThan(8 * 3600 - 60);
        yield* h.sessions.stopAll;
      }),
    ));

  it('leases a sandbox for ten minutes and renews the lease while it holds the session, then no more', () =>
    run(
      Effect.gen(function* () {
        const renewals: number[] = [];
        const h = yield* harness({
          fake: {
            capabilities: ['keepAlive'],
            programs: { 'consola-session-start': readyUntilStopped() },
          },
          leaseRenewEvery: Duration.millis(50),
          provider: (fake) => ({
            ...byId(fake),
            create: (options) => fake.create(options),
            keepAlive: {
              renew: (sandboxId, lifetimeSeconds) => {
                renewals.push(lifetimeSeconds);
                return fake.keepAlive?.renew(sandboxId, lifetimeSeconds) ?? Promise.resolve();
              },
            },
          }),
        });
        yield* h.start(startOf('session-acme-lease'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(h.fake.sandboxes[0]?.lifetimeSeconds).toBe(600);
        while (renewals.length < 3) yield* Effect.sleep(Duration.millis(10));
        expect(renewals.slice(0, 3)).toEqual([600, 600, 600]);
        expect(h.fake.sandboxes[0]?.remainingSeconds).toBe(600);

        yield* h.sessions.stop('session-acme-lease');
        const renewed = renewals.length;
        yield* Effect.sleep(Duration.millis(200));
        expect(renewals).toHaveLength(renewed);
      }),
    ));

  it('never renews a lease past the lifetime cap', () =>
    run(
      Effect.gen(function* () {
        const renewals: number[] = [];
        const h = yield* harness({
          maxLifetime: Duration.millis(2500),
          fake: {
            capabilities: ['keepAlive'],
            programs: { 'consola-session-start': readyUntilStopped() },
          },
          leaseRenewEvery: Duration.millis(400),
          provider: (fake) => ({
            ...byId(fake),
            create: (options) => fake.create(options),
            keepAlive: {
              renew: (sandboxId, lifetimeSeconds) => {
                renewals.push(lifetimeSeconds);
                return fake.keepAlive?.renew(sandboxId, lifetimeSeconds) ?? Promise.resolve();
              },
            },
          }),
        });
        yield* h.start(startOf('session-acme-lease-cap'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        // Two whole seconds are left of the cap as it is made, under the ten-minute lease.
        expect(h.fake.sandboxes[0]?.lifetimeSeconds).toBe(2);
        expect(yield* h.next).toMatchObject({ status: 'stopped' });
        expect(renewals.length).toBeGreaterThan(0);
        for (const seconds of renewals) {
          expect(seconds).toBeGreaterThanOrEqual(1);
          expect(seconds).toBeLessThanOrEqual(2);
        }
      }),
    ));

  it('logs a lease that was not renewed, without a secret, and keeps renewing', () =>
    run(
      Effect.gen(function* () {
        let asked = 0;
        const h = yield* harness({
          fake: {
            capabilities: ['keepAlive'],
            programs: { 'consola-session-start': readyUntilStopped() },
          },
          leaseRenewEvery: Duration.millis(50),
          provider: (fake) => ({
            ...byId(fake),
            create: (options) => fake.create(options),
            keepAlive: {
              renew: async () => {
                asked += 1;
                throw new SandboxError('provider', `E2B: rate limited (token ${GIT_TOKEN})`);
              },
            },
          }),
        });
        yield* h.start(startOf('session-acme-lease-fails'));
        yield* h.next;
        while (asked < 2) yield* Effect.sleep(Duration.millis(10));
        expect(h.logged).toContain(
          "session session-acme-lease-fails: its sandbox's lease was not renewed: E2B: rate limited (token [redacted])",
        );
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  it('ends a session at its lifetime cap as stopped, before its provider ends the sandbox there', () =>
    run(
      Effect.gen(function* () {
        // The cap is 2.5 s, the stop's own bound 1 s. The sandbox is made with the cap's two
        // whole seconds, and renewed at 1.2 s with its one: its provider ends it at about 2.2 s,
        // before the cap, as E2B's deadline lands up to a second before it. The runner's own
        // stop comes first (1.5 s), so the session is stopped, not failed as a sandbox that
        // ended by itself.
        const h = yield* harness({
          maxLifetime: Duration.millis(2500),
          stopTimeout: Duration.seconds(1),
          leaseRenewEvery: Duration.millis(1200),
          fake: {
            capabilities: ['keepAlive'],
            programs: { 'consola-session-start': readyUntilStopped() },
          },
          provider: endingAtTheirLifetime,
        });
        yield* h.start(startOf('session-acme-cap-race'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(h.fake.sandboxes[0]?.lifetimeSeconds).toBe(2);
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-cap-race',
          status: 'stopped',
        });
        expect(h.logged).toContain(
          'session session-acme-cap-race: stopping its sandbox (lifetime)',
        );
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
      }),
    ));

  it('asks each renewal on time, however long the one before it takes', () =>
    run(
      Effect.gen(function* () {
        let asked = 0;
        const h = yield* harness({
          fake: {
            capabilities: ['keepAlive'],
            programs: { 'consola-session-start': readyUntilStopped() },
          },
          leaseRenewEvery: Duration.millis(100),
          // A renewal that never answers holds its call for the whole call timeout, 60 s.
          provider: (fake) => ({
            ...byId(fake),
            create: (options) => fake.create(options),
            keepAlive: {
              renew: () => {
                asked += 1;
                return new Promise<void>(() => undefined);
              },
            },
          }),
        });
        yield* h.start(startOf('session-acme-lease-hangs'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* Effect.gen(function* () {
          while (asked < 3) yield* Effect.sleep(Duration.millis(10));
        }).pipe(
          Effect.timeoutOrElse({
            duration: Duration.seconds(3),
            orElse: () => Effect.die(new Error(`${asked} renewal(s) asked in 3 s, not 3`)),
          }),
        );
        yield* h.sessions.stopAll;
      }),
    ));

  it('leaves a sandbox whose stop failed to its lease, which ends it ten minutes after its last renewal', () =>
    run(
      Effect.gen(function* () {
        let renewals = 0;
        const h = yield* harness({
          fake: {
            capabilities: ['keepAlive'],
            programs: { 'consola-session-start': readyUntilStopped() },
          },
          leaseRenewEvery: Duration.millis(50),
          // The runner cannot stop it: as a runner that is gone, it renews it no more.
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                stop: async () => {
                  throw new SandboxError('provider', 'E2B: kill failed');
                },
              };
            },
            keepAlive: {
              renew: (sandboxId, lifetimeSeconds) => {
                renewals += 1;
                return fake.keepAlive?.renew(sandboxId, lifetimeSeconds) ?? Promise.resolve();
              },
            },
          }),
        });
        yield* h.start(startOf('session-acme-lease-ends'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        while (renewals < 1) yield* Effect.sleep(Duration.millis(10));
        yield* h.sessions.stop('session-acme-lease-ends');
        expect(finalsOf(h.sent, 'session-acme-lease-ends')).toEqual([
          { type: 'session.update', sessionId: 'session-acme-lease-ends', status: 'stopped' },
        ]);
        const renewed = renewals;
        yield* Effect.sleep(Duration.millis(200));
        expect(renewals).toBe(renewed);

        const sandbox = h.fake.sandboxes[0];
        expect(sandbox?.state).toBe('running');
        expect(sandbox?.remainingSeconds).toBe(600);
        h.fake.elapse(599);
        expect(sandbox?.state).toBe('running');
        h.fake.elapse(1);
        expect(sandbox?.state).toBe('stopped');
      }),
    ));

  it('stops every sandbox when the runner stops, saying stopped for each', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-15'));
        yield* h.start(startOf('session-acme-16'));
        yield* h.next;
        yield* h.next;
        yield* h.sessions.stopAll;
        expect(h.fake.sandboxes.map((sandbox) => sandbox.state)).toEqual(['stopped', 'stopped']);
        expect(finalsOf(h.sent, 'session-acme-15')).toEqual([
          { type: 'session.update', sessionId: 'session-acme-15', status: 'stopped' },
        ]);
        expect(finalsOf(h.sent, 'session-acme-16')).toHaveLength(1);
      }),
    ));

  it('starts no sandbox for a start that comes once the runner is stopping', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.sessions.stopAll;
        yield* h.start(startOf('session-acme-late'));
        expect(yield* h.next).toMatchObject({ sessionId: 'session-acme-late', status: 'failed' });
        expect(h.fake.sandboxes).toHaveLength(0);
      }),
    ));

  it('takes a second start for a session it holds as the same session', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-17'));
        yield* h.next;
        yield* h.start(startOf('session-acme-17'));
        yield* h.sessions.stopAll;
        expect(h.fake.sandboxes).toHaveLength(1);
      }),
    ));

  it('makes the sandbox from the template it is given', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          template: 'consola-session-orchestrator',
          fake: {
            templates: { 'consola-session-orchestrator': {} },
            programs: { 'consola-session-start': readyUntilStopped() },
          },
        });
        yield* h.start(startOf('session-acme-orchestrator'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(h.fake.sandboxes[0]?.template).toBe('consola-session-orchestrator');
        yield* h.sessions.stopAll;
      }),
    ));
});

const RECORD_STARTED_AT = '2026-11-29T10:00:00.000Z';
const recordHead = (threadId: string) => ({
  type: 'record-head',
  head: conversationRecordHead({ threadId, startedAt: RECORD_STARTED_AT }),
});
const storedEvent = (n: number, text = `message ${n}`) => ({ n, type: 'thread.message', text });

/** Waits for the first record message of `sessionId`'s copy; dies when none comes in time. */
const untilRecorded = (h: Harnessed, sessionId: string) =>
  Effect.gen(function* () {
    while (!h.recorded().some((message) => message.sessionId === sessionId)) {
      yield* Effect.sleep(Duration.millis(10));
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: ENDED_TIMEOUT,
      orElse: () => Effect.die(new Error(`no record message of ${sessionId} in time`)),
    }),
  );

/** A promise a test opens when it chooses. */
const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
};

/** Returns once `check` holds; dies, naming `what`, when it does not within a few seconds. */
const until = (check: () => boolean, what: string) =>
  Effect.gen(function* () {
    while (!check()) yield* Effect.sleep(Duration.millis(10));
  }).pipe(
    Effect.timeoutOrElse({
      duration: ENDED_TIMEOUT,
      orElse: () => Effect.die(new Error(`${what} did not come in time`)),
    }),
  );

/** A provider whose every create waits for `made` to open; `asked` says one was asked for. */
const creatingWhen =
  (made: ReturnType<typeof gate>, asked: { value: boolean }) =>
  (fake: FakeProvider): SandboxProvider => ({
    ...byId(fake),
    create: async (options) => {
      asked.value = true;
      await made.opened;
      return fake.create(options);
    },
  });

const STOPPED_BEFORE_READY = 'The session was stopped before it was ready.';

describe('makeSandboxSessions, from a claim', () => {
  it("says the sandbox's id first, in an update the cell reads, right after it is made", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-id'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(h.said[0]).toEqual({
          sessionId: 'session-acme-id',
          update: { type: 'session.update', sessionId: 'session-acme-id' },
          sandboxId: 'fake-1',
        });
        // Said once: nothing after it names the sandbox again.
        expect(h.said.slice(1).filter((call) => call.sandboxId !== undefined)).toEqual([]);
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  it("writes the claim's git token to its file before the start script runs, by a command that names no token", () =>
    run(
      Effect.gen(function* () {
        const seen: Array<string | undefined> = [];
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                seen.push(child.files.readText(GIT_TOKEN_FILE));
                child.stdout(line({ type: 'ready', port: 4100 }));
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-token'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(seen).toEqual([`${GIT_TOKEN}\n`]);
        expect(writesAndCommands(h)).toEqual([
          ['write', TOKEN_NEXT, `${GIT_TOKEN}\n`],
          ['start', TOKEN_MOVE.join(' ')],
          ['start', 'consola-session-start'],
        ]);
        const env = h.fake.sandboxes[0]?.env ?? {};
        expect(env.CONSOLA_GIT_TOKEN_FILE).toBe(GIT_TOKEN_FILE);
        expect(env.ANTHROPIC_API_KEY).toBe(ANTHROPIC_KEY);
        expect(Object.values(env)).not.toContain(GIT_TOKEN);
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  it('writes a fresh token over the file the same way, the newest last', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-fresh'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        // As the work does: held first, then written.
        h.secrets.add('session-acme-fresh', [FRESH_TOKEN]);
        yield* h.sessions.writeGitToken('session-acme-fresh', FRESH_TOKEN);
        expect(h.fake.sandboxes[0]?.files.readText(GIT_TOKEN_FILE)).toBe(`${FRESH_TOKEN}\n`);
        expect(writesAndCommands(h)).toEqual([
          ['write', TOKEN_NEXT, `${GIT_TOKEN}\n`],
          ['start', TOKEN_MOVE.join(' ')],
          ['start', 'consola-session-start'],
          ['write', TOKEN_NEXT, `${FRESH_TOKEN}\n`],
          ['start', TOKEN_MOVE.join(' ')],
        ]);
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  it('writes no token file for a session with no repository, a fresh token included', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        const { repository: _repository, ...withNone } = startOf('session-acme-none');
        yield* h.start(withNone);
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* h.sessions.writeGitToken('session-acme-none', FRESH_TOKEN);
        expect(writesAndCommands(h)).toEqual([['start', 'consola-session-start']]);
        expect(h.fake.sandboxes[0]?.files.paths()).toEqual([]);
        expect(h.fake.sandboxes[0]?.env).not.toHaveProperty('CONSOLA_GIT_TOKEN_FILE');
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  it.each<[string, Pick<Parameters<typeof harness>[0] & object, 'fake' | 'provider'>, string[][]]>([
    [
      'its file cannot be written',
      {
        fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        provider: (fake) => ({
          ...byId(fake),
          create: async (options) => {
            const sandbox = await fake.create(options);
            return {
              ...sandbox,
              writeFile: async (path) => {
                throw new Error(`No room for ${path} (${GIT_TOKEN})`);
              },
            };
          },
        }),
      },
      [],
    ],
    [
      'the file it was written to cannot be moved into place',
      { fake: { programs: { 'consola-session-start': readyUntilStopped(), mv: () => 1 } } },
      [TOKEN_MOVE],
    ],
  ])(
    'fails the session, and stops its sandbox, when its git token cannot be put in place: %s',
    (_case, options, commands) =>
      run(
        Effect.gen(function* () {
          const h = yield* harness(options);
          yield* h.start(startOf('session-acme-no-token'));
          const failed = yield* h.next;
          expect(failed).toMatchObject({ sessionId: 'session-acme-no-token', status: 'failed' });
          expect(failed.error).toMatch(
            /^The session's git token could not be written into the sandbox: /,
          );
          yield* h.untilEnded('session-acme-no-token');
          expect(h.fake.sandboxes[0]?.state).toBe('stopped');
          // The start script never ran.
          expect(h.fake.sandboxes[0]?.commands.map((command) => command.argv)).toEqual(commands);
          expect(finalsOf(h.sent, 'session-acme-no-token')).toHaveLength(1);
          expectNoSecret(h);
        }),
      ),
  );

  it("fails the session, and stops its sandbox, when its git token's write never answers, and starts nothing", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          callTimeout: Duration.millis(300),
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                writeFile: (path, content) =>
                  path === TOKEN_NEXT
                    ? new Promise<void>(() => undefined)
                    : sandbox.writeFile(path, content),
              };
            },
          }),
        });
        yield* h.start(startOf('session-acme-token-hangs'));
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-token-hangs',
          status: 'failed',
          error: "The session's git token could not be written into the sandbox within 0.3 s.",
        });
        yield* h.untilEnded('session-acme-token-hangs');
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        // Neither moved into place nor the start script run.
        expect(h.fake.sandboxes[0]?.commands).toEqual([]);
        expectNoSecret(h);
      }),
    ));

  it('logs a fresh token that could not be written, never quoting it, and the session runs on', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                writeFile: async (path, content) => {
                  const text = new TextDecoder().decode(content);
                  if (text.includes(FRESH_TOKEN)) throw new Error(`No room for ${text.trim()}`);
                  await sandbox.writeFile(path, content);
                },
              };
            },
          }),
        });
        const sessionId = 'session-acme-fresh-fails';
        yield* h.start(startOf(sessionId));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        h.secrets.add(sessionId, [FRESH_TOKEN]);
        yield* h.sessions.writeGitToken(sessionId, FRESH_TOKEN);
        expect(h.logged).toContainEqual(
          expect.stringMatching(
            /^session session-acme-fresh-fails: its fresh git token was not written: The session's git token could not be written into the sandbox: .*No room for \[redacted\]$/,
          ),
        );
        // The session runs on, its file holding the token before, and nothing was moved.
        yield* Effect.sleep(Duration.millis(100));
        expect(finalsOf(h.sent, sessionId)).toEqual([]);
        expect(h.fake.sandboxes[0]?.state).toBe('running');
        expect(h.fake.sandboxes[0]?.files.readText(GIT_TOKEN_FILE)).toBe(`${GIT_TOKEN}\n`);
        expect(
          h.fake.sandboxes[0]?.commands.filter((command) => command.argv[0] === 'mv'),
        ).toHaveLength(1);
        yield* h.sessions.stopAll;
        expect(finalsOf(h.sent, sessionId)).toEqual([
          { type: 'session.update', sessionId, status: 'stopped' },
        ]);
        expectNoSecret(h);
      }),
    ));

  it("lets an abandoned session go: reads it no more, renews and stops nothing, says no end, and drops its record's copy", () =>
    run(
      Effect.gen(function* () {
        const later = gate();
        const h = yield* harness({
          leaseRenewEvery: Duration.millis(50),
          fake: {
            capabilities: ['keepAlive'],
            programs: {
              'consola-session-start': async (child) => {
                const id = child.env.CONSOLA_SESSION_ID ?? '';
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(line(recordHead(id)));
                child.stdout(line({ type: 'record-event', event: storedEvent(1) }));
                await later.opened;
                child.stdout(line({ type: 'title', title: 'After the abandon' }));
                child.stdout(line({ type: 'record-event', event: storedEvent(2) }));
                child.stderr('fatal: after the abandon\n');
                child.stdout(line({ type: 'exit', reason: 'idle' }));
                child.stdout(
                  line({ type: 'record-done', copy: 'whole', events: 2, appDocuments: 0 }),
                );
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-gone'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* untilRecorded(h, 'session-acme-gone');
        yield* until(() => h.events.some((event) => event.kind === 'renew'), 'a renewal');

        yield* h.sessions.abandon('session-acme-gone');
        // It returns once the session's own path is over.
        expect(h.logged).toContain('session session-acme-gone: ended');
        expect(h.logged).toContain(
          "session session-acme-gone: its record's copy is dropped: its session was let go to another runner",
        );
        const recorded = h.recorded().length;
        const events = h.events.length;
        later.open();
        yield* Effect.sleep(Duration.millis(300));

        // Nothing more is read, said or recorded: no title, no end, no seal.
        expect(h.sent).toEqual([expect.objectContaining({ status: 'running' })]);
        expect(h.recorded()).toHaveLength(recorded);
        expect(h.recorded().some((message) => message.type === 'record.seal')).toBe(false);
        expect(h.records.done('session-acme-gone')).toBe('dropped');
        // No renewal since, and no stop: another runner holds its sandbox now.
        expect(h.events.slice(events)).toEqual([]);
        expect(h.fake.sandboxes[0]?.state).toBe('running');

        // Neither the cell's stop nor the runner's own reaches it any more.
        yield* h.sessions.stop('session-acme-gone');
        yield* h.sessions.stopAll;
        expect(h.events.some((event) => event.kind === 'stop')).toBe(false);
        expect(h.fake.sandboxes[0]?.state).toBe('running');
        expectNoSecret(h);
      }),
    ));
});

describe('makeSandboxSessions, when a stop, an abandon or a token comes around a start', () => {
  it('makes no sandbox for a session stopped before its start began, and says it failed', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        // It does not wait for a start that has not begun.
        yield* h.sessions.stop('session-acme-early').pipe(Effect.timeout(Duration.seconds(1)));
        yield* h.start(startOf('session-acme-early'));
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-acme-early',
          status: 'failed',
          error: STOPPED_BEFORE_READY,
        });
        expect(h.fake.sandboxes).toHaveLength(0);
        expect(h.said).toHaveLength(1);
        expectNoSecret(h);
      }),
    ));

  it('stops the sandbox of a session stopped while it was being made, once made, its id said first', () =>
    run(
      Effect.gen(function* () {
        const made = gate();
        const asked = { value: false };
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: creatingWhen(made, asked),
        });
        yield* h.start(startOf('session-acme-making'));
        yield* until(() => asked.value, 'the create');
        const stopping = yield* h.sessions.stop('session-acme-making').pipe(Effect.forkChild);
        yield* Effect.sleep(Duration.millis(50));
        made.open();
        yield* Fiber.join(stopping);
        expect(h.said).toEqual([
          {
            sessionId: 'session-acme-making',
            update: { type: 'session.update', sessionId: 'session-acme-making' },
            sandboxId: 'fake-1',
          },
          {
            sessionId: 'session-acme-making',
            update: {
              type: 'session.update',
              sessionId: 'session-acme-making',
              status: 'failed',
              error: STOPPED_BEFORE_READY,
            },
          },
        ]);
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        expect(h.fake.sandboxes[0]?.commands).toEqual([]);
        expectNoSecret(h);
      }),
    ));

  it('starts nothing for a session abandoned before its start began, and says nothing', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.sessions.abandon('session-acme-lost');
        yield* h.start(startOf('session-acme-lost'));
        yield* Effect.sleep(Duration.millis(200));
        expect(h.fake.sandboxes).toHaveLength(0);
        expect(h.said).toEqual([]);
        expect(h.logged).toContain(
          'session session-acme-lost: let go before its start began; nothing is started',
        );
      }),
    ));

  it('leaves running, and says nothing of, the sandbox of a session abandoned while it was being made', () =>
    run(
      Effect.gen(function* () {
        const made = gate();
        const asked = { value: false };
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: creatingWhen(made, asked),
        });
        yield* h.start(startOf('session-acme-lost-making'));
        yield* until(() => asked.value, 'the create');
        yield* h.sessions.abandon('session-acme-lost-making');
        expect(h.logged).toContain('session session-acme-lost-making: ended');
        made.open();
        yield* until(() => h.fake.sandboxes.length === 1, 'the sandbox');
        yield* Effect.sleep(Duration.millis(200));
        expect(h.fake.sandboxes[0]?.state).toBe('running');
        expect(h.said).toEqual([]);
        // Nothing written, started or stopped in it.
        expect(h.events).toEqual([]);
        yield* h.sessions.stopAll;
        expect(h.fake.sandboxes[0]?.state).toBe('running');
      }),
    ));

  it("asks nothing more of an abandoned session's sandbox: a token under way is not moved into place, and a fresh one waiting behind it is not written", () =>
    run(
      Effect.gen(function* () {
        const written = gate();
        let writing = false;
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                // The first write (the claim's token) waits for the test.
                writeFile: async (path, content) => {
                  if (!writing) {
                    writing = true;
                    await written.opened;
                  }
                  await sandbox.writeFile(path, content);
                },
              };
            },
          }),
        });
        const sessionId = 'session-acme-lost-writing';
        yield* h.start(startOf(sessionId));
        yield* until(() => writing, "the start's write");
        // A fresh token waits behind the start's write, as a renewal's would.
        h.secrets.add(sessionId, [FRESH_TOKEN]);
        const fresh = yield* h.sessions
          .writeGitToken(sessionId, FRESH_TOKEN)
          .pipe(Effect.forkChild);
        yield* Effect.sleep(Duration.millis(50));
        yield* h.sessions.abandon(sessionId);
        written.open();
        yield* Fiber.join(fresh);
        yield* Effect.sleep(Duration.millis(200));
        // The write under way finished, and nothing followed it: no move, no fresh write, no
        // start script, no stop.
        expect(writesAndCommands(h)).toEqual([['write', TOKEN_NEXT, `${GIT_TOKEN}\n`]]);
        expect(h.fake.sandboxes[0]?.files.paths()).toEqual([TOKEN_NEXT]);
        expect(h.events.some((event) => event.kind === 'stop')).toBe(false);
        expect(h.fake.sandboxes[0]?.state).toBe('running');
        expect(h.said).toEqual([
          {
            sessionId,
            update: { type: 'session.update', sessionId },
            sandboxId: 'fake-1',
          },
        ]);
        expect(h.logged.some((logged) => logged.includes('wrote a fresh git token'))).toBe(false);
        expectNoSecret(h);
      }),
    ));

  it("writes no more of an abandoned agent run's files than the batch under way, and no token", () =>
    run(
      Effect.gen(function* () {
        const written = gate();
        let writing = false;
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                // The first file of the first batch waits for the test.
                writeFile: async (path, content) => {
                  if (!writing) {
                    writing = true;
                    await written.opened;
                  }
                  await sandbox.writeFile(path, content);
                },
              };
            },
          }),
        });
        const sessionId = 'session-acme-lost-files';
        // Ten files and the run itself: a batch of eight, then three.
        const files = Array.from({ length: 10 }, (_, index) => ({
          path: `agents/agent-${index}.md`,
          content: `# Agent ${index}\n`,
        }));
        yield* h.start({
          ...startOf(sessionId),
          agentRun: { agent: 'orchestrator', prompt: 'Review it.', agents: [], files },
        });
        yield* until(() => writing, 'the first batch');
        yield* h.sessions.abandon(sessionId);
        written.open();
        yield* Effect.sleep(Duration.millis(200));
        const writes = writesAndCommands(h);
        expect(writes).toHaveLength(8);
        expect(writes.every(([kind, path]) => kind === 'write' && path !== TOKEN_NEXT)).toBe(true);
        expect(h.fake.sandboxes[0]?.state).toBe('running');
        expect(h.events.some((event) => event.kind === 'stop')).toBe(false);
      }),
    ));

  it.each([
    ['before its start began', false],
    ['while its sandbox was being made', true],
  ])('writes the newest token a session was given %s, not its claim’s', (_case, whileMaking) =>
    run(
      Effect.gen(function* () {
        const made = gate();
        const asked = { value: false };
        const seen: Array<string | undefined> = [];
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                seen.push(child.files.readText(GIT_TOKEN_FILE));
                child.stdout(line({ type: 'ready', port: 4100 }));
                await child.killed;
              },
            },
          },
          provider: creatingWhen(made, asked),
        });
        const sessionId = 'session-acme-newest';
        h.secrets.add(sessionId, [FRESH_TOKEN]);
        if (whileMaking) {
          yield* h.start(startOf(sessionId));
          yield* until(() => asked.value, 'the create');
          yield* h.sessions.writeGitToken(sessionId, FRESH_TOKEN);
        } else {
          yield* h.sessions.writeGitToken(sessionId, FRESH_TOKEN);
          yield* h.start(startOf(sessionId));
        }
        made.open();
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(seen).toEqual([`${FRESH_TOKEN}\n`]);
        expect(writesAndCommands(h)).toEqual([
          ['write', TOKEN_NEXT, `${FRESH_TOKEN}\n`],
          ['start', TOKEN_MOVE.join(' ')],
          ['start', 'consola-session-start'],
        ]);
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ),
  );

  it("lands a token given while the start writes its own last, after the start's", () =>
    run(
      Effect.gen(function* () {
        const written = gate();
        let writing = false;
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                // The first write (the claim's token) waits for the test.
                writeFile: async (path, content) => {
                  if (!writing) {
                    writing = true;
                    await written.opened;
                  }
                  await sandbox.writeFile(path, content);
                },
              };
            },
          }),
        });
        const sessionId = 'session-acme-overlap';
        yield* h.start(startOf(sessionId));
        yield* until(() => writing, "the start's write");
        h.secrets.add(sessionId, [FRESH_TOKEN]);
        const fresh = yield* h.sessions
          .writeGitToken(sessionId, FRESH_TOKEN)
          .pipe(Effect.forkChild);
        yield* Effect.sleep(Duration.millis(50));
        written.open();
        yield* Fiber.join(fresh);
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(h.fake.sandboxes[0]?.files.readText(GIT_TOKEN_FILE)).toBe(`${FRESH_TOKEN}\n`);
        const tokenSteps = writesAndCommands(h).filter(
          ([kind, what]) => kind === 'write' || what === TOKEN_MOVE.join(' '),
        );
        expect(tokenSteps).toEqual([
          ['write', TOKEN_NEXT, `${GIT_TOKEN}\n`],
          ['start', TOKEN_MOVE.join(' ')],
          ['write', TOKEN_NEXT, `${FRESH_TOKEN}\n`],
          ['start', TOKEN_MOVE.join(' ')],
        ]);
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));
});

describe('makeSandboxSessions, for an agent run', () => {
  const AGENT_RUN: AgentRun = {
    agent: 'orchestrator',
    prompt: 'Review pull request 12 and post the review with gh.',
    checkout: { ref: 'refs/pull/12/head', sha: 'b'.repeat(40) },
    agents: [{ name: 'reviewer', description: 'Reviews a diff', instructions: 'Review it.' }],
    files: [
      { path: 'factory.yml', content: 'automations: {}\n' },
      { path: 'agents/reviewer.md', content: '# Reviewer\n' },
    ],
  };
  const AGENT_RUN_JSON = `${JSON.stringify(AGENT_RUN)}\n`;
  const agentRunStart = (sessionId: string): SessionStart => ({
    ...startOf(sessionId),
    agentRun: AGENT_RUN,
  });

  it("writes the run's files, the run itself and the token's file before its start script runs, and gives it the run's variables, no token", () =>
    run(
      Effect.gen(function* () {
        const seen: Record<string, string | undefined> = {};
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                for (const path of [
                  '/workspace/factory/factory.yml',
                  '/workspace/factory/agents/reviewer.md',
                  '/workspace/.consola/agent-run.json',
                  GIT_TOKEN_FILE,
                ]) {
                  seen[path] = child.files.readText(path);
                }
                child.stdout(line({ type: 'ready', port: 4100 }));
                await child.killed;
              },
            },
          },
        });
        yield* h.start(agentRunStart('session-run-1'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(seen).toEqual({
          '/workspace/factory/factory.yml': 'automations: {}\n',
          '/workspace/factory/agents/reviewer.md': '# Reviewer\n',
          '/workspace/.consola/agent-run.json': AGENT_RUN_JSON,
          [GIT_TOKEN_FILE]: `${GIT_TOKEN}\n`,
        });
        const env = h.fake.sandboxes[0]?.env ?? {};
        expect(env).toMatchObject({
          CONSOLA_AGENT_RUN: '/workspace/.consola/agent-run.json',
          CONSOLA_CHECKOUT_REF: 'refs/pull/12/head',
          CONSOLA_CHECKOUT_SHA: 'b'.repeat(40),
          // `gh` and git read the token from its file, which a fresh token replaces.
          CONSOLA_GIT_TOKEN_FILE: GIT_TOKEN_FILE,
          CONSOLA_GH_TOKEN_FILE: GIT_TOKEN_FILE,
        });
        expect(env).not.toHaveProperty('GIT_TOKEN');
        expect(env).not.toHaveProperty('GH_TOKEN');
        expect(writesAndCommands(h)).toEqual([
          ['write', '/workspace/factory/factory.yml', 'automations: {}\n'],
          ['write', '/workspace/factory/agents/reviewer.md', '# Reviewer\n'],
          ['write', '/workspace/.consola/agent-run.json', AGENT_RUN_JSON],
          ['write', TOKEN_NEXT, `${GIT_TOKEN}\n`],
          ['start', TOKEN_MOVE.join(' ')],
          ['start', 'consola-session-start'],
        ]);
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  it('starts an agent run with no repository with no git token at all, neither a variable nor a file', () =>
    run(
      Effect.gen(function* () {
        const seen: Record<string, string | undefined> = {};
        const h = yield* harness({
          harnesses: ['claude'],
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                seen.factory = child.files.readText('/workspace/factory/factory.yml');
                child.stdout(line({ type: 'ready', port: 4100 }));
                await child.killed;
              },
            },
          },
        });
        const { repository: _repository, ...withNone } = startOf('session-run-norepo');
        const { checkout: _checkout, ...onNoCheckout } = AGENT_RUN;
        yield* h.start({ ...withNone, agentRun: onNoCheckout });
        expect(yield* h.next).toMatchObject({ sessionId: 'session-run-norepo', status: 'running' });
        // The agent-run files still go under the factory folder.
        expect(seen.factory).toBe('automations: {}\n');
        const env = h.fake.sandboxes[0]?.env ?? {};
        for (const name of [
          'CONSOLA_REPOSITORY',
          'GIT_TOKEN',
          'GH_TOKEN',
          'CONSOLA_GIT_TOKEN_FILE',
          'CONSOLA_GH_TOKEN_FILE',
          'CONSOLA_CHECKOUT_REF',
        ]) {
          expect(env).not.toHaveProperty(name);
        }
        // Its agents can push nowhere: no token file, and no command but the start script.
        expect(h.fake.sandboxes[0]?.files.paths()).not.toContain(GIT_TOKEN_FILE);
        expect(h.fake.sandboxes[0]?.files.paths()).not.toContain(TOKEN_NEXT);
        expect(h.fake.sandboxes[0]?.commands.map((command) => command.argv)).toEqual([
          ['consola-session-start'],
        ]);
        expect(env).toMatchObject({
          CONSOLA_AGENT_RUN: '/workspace/.consola/agent-run.json',
          ANTHROPIC_API_KEY: ANTHROPIC_KEY,
        });
        expect(h.logged).toContain('session session-run-norepo: starting (claude, no repository)');
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  it('fails a start with no repository for a harness the runner does not run, with no sandbox', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          harnesses: ['claude'],
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        const { repository: _repository, ...withNone } = startOf('session-run-norepo-codex', {
          harness: 'codex',
        });
        yield* h.start(withNone);
        const failed = yield* h.next;
        expect(failed).toMatchObject({ sessionId: 'session-run-norepo-codex', status: 'failed' });
        expect(failed.error).toMatch(/codex/);
        expect(h.fake.sandboxes).toHaveLength(0);
      }),
    ));

  it('fails the session and stops its sandbox when a file cannot be written, and starts nothing', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          provider: (fake) => ({
            ...byId(fake),
            create: async (options) => {
              const sandbox = await fake.create(options);
              return {
                ...sandbox,
                writeFile: async (path) => {
                  throw new Error(`No room for ${path} (${GIT_TOKEN})`);
                },
              };
            },
          }),
        });
        yield* h.start(agentRunStart('session-run-2'));
        const failed = yield* h.next;
        expect(failed).toMatchObject({ sessionId: 'session-run-2', status: 'failed' });
        expect(failed.error).toMatch(
          /^The agent run's file \/workspace\/\S+ could not be written into the sandbox: .*No room/,
        );
        yield* h.untilEnded('session-run-2');
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
        expect(h.fake.sandboxes[0]?.commands).toEqual([]);
        expect(finalsOf(h.sent, 'session-run-2')).toHaveLength(1);
        expectNoSecret(h);
      }),
    ));

  it("says each agent-run line as the run's report, scrubbed", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(line({ type: 'agent-run', state: 'working' }));
                child.stdout(
                  line({
                    type: 'agent-run',
                    state: 'done',
                    summary: `Posted the review with ${GIT_TOKEN}.`,
                    agents: [{ id: 'thread-2', agent: 'reviewer', status: 'done' }],
                  }),
                );
                await child.killed;
              },
            },
          },
        });
        yield* h.start(agentRunStart('session-run-3'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-run-3',
          agentRun: { state: 'working' },
        });
        const done = {
          state: 'done',
          summary: 'Posted the review with [redacted].',
          agents: [{ id: 'thread-2', agent: 'reviewer', status: 'done' }],
        };
        expect(yield* h.next).toEqual({
          type: 'session.update',
          sessionId: 'session-run-3',
          agentRun: done,
        });
        yield* h.sessions.stopAll;
        expectNoSecret(h);
      }),
    ));

  describe("its relay's tokens", () => {
    /** A run token's shape: 64 base64url letters, the cell's. One for each of two agents. */
    const RELAY_TOKEN = `SprocketRelay${'k'.repeat(51)}`;
    const OTHER_TOKEN = `SprocketOther${'j'.repeat(51)}`;
    const WITH_RELAY: AgentRun = {
      ...AGENT_RUN,
      relay: {
        url: 'https://relay.sprocket.dev',
        agents: [
          { agent: 'reviewer', token: RELAY_TOKEN, servers: ['tracker'] },
          { agent: AGENT_RUN.agent, token: OTHER_TOKEN, servers: ['docs'] },
        ],
      },
    };
    const relayStart = (sessionId: string): SessionStart => ({
      ...startOf(sessionId),
      agentRun: WITH_RELAY,
    });

    it("go in a file of their own, never the run's file or a variable, which the start script names", () =>
      run(
        Effect.gen(function* () {
          const seen: Record<string, string | undefined> = {};
          const h = yield* harness({
            fake: {
              programs: {
                'consola-session-start': async (child) => {
                  for (const path of [
                    '/workspace/.consola/agent-run.json',
                    '/workspace/.consola/agent-run-relay-tokens',
                  ]) {
                    seen[path] = child.files.readText(path);
                  }
                  child.stdout(line({ type: 'ready', port: 4100 }));
                  await child.killed;
                },
              },
            },
          });
          yield* h.start(relayStart('session-relay-1'));
          expect(yield* h.next).toMatchObject({ status: 'running' });
          const written = JSON.parse(seen['/workspace/.consola/agent-run.json'] ?? '{}');
          expect(written.relay).toEqual({
            url: 'https://relay.sprocket.dev',
            agents: [
              { agent: 'reviewer', servers: ['tracker'] },
              { agent: AGENT_RUN.agent, servers: ['docs'] },
            ],
          });
          const tokens = JSON.parse(seen['/workspace/.consola/agent-run-relay-tokens'] ?? '{}');
          expect(tokens).toEqual({ reviewer: RELAY_TOKEN, [AGENT_RUN.agent]: OTHER_TOKEN });
          for (const token of [RELAY_TOKEN, OTHER_TOKEN]) {
            expect(seen['/workspace/.consola/agent-run.json']).not.toContain(token);
          }
          const env = h.fake.sandboxes[0]?.env ?? {};
          expect(env).toMatchObject({
            CONSOLA_AGENT_RUN: '/workspace/.consola/agent-run.json',
            CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE: '/workspace/.consola/agent-run-relay-tokens',
          });
          yield* h.sessions.stopAll;
          const said = JSON.stringify({ env, said: h.said, logged: h.logged });
          for (const token of [RELAY_TOKEN, OTHER_TOKEN]) expect(said).not.toContain(token);
        }),
      ));

    it('names no token file for a run whose agents name no server', () =>
      run(
        Effect.gen(function* () {
          const h = yield* harness({
            fake: { programs: { 'consola-session-start': readyUntilStopped() } },
          });
          yield* h.start(agentRunStart('session-relay-none'));
          yield* h.next;
          expect(h.fake.sandboxes[0]?.env).not.toHaveProperty(
            'CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE',
          );
          expect(h.fake.sandboxes[0]?.files.paths()).not.toContain(
            '/workspace/.consola/agent-run-relay-tokens',
          );
          yield* h.sessions.stopAll;
        }),
      ));

    it("are taken out of what its sandbox prints: a title, the run's report, the record, its failure and the log", () =>
      run(
        Effect.gen(function* () {
          const h = yield* harness({
            fake: {
              programs: {
                'consola-session-start': (child) => {
                  const id = child.env.CONSOLA_SESSION_ID ?? '';
                  child.stdout(line({ type: 'ready', port: 4100 }));
                  child.stdout(line({ type: 'title', title: `Using ${RELAY_TOKEN}` }));
                  child.stdout(
                    line({
                      type: 'agent-run',
                      state: 'working',
                      summary: `tokens ${RELAY_TOKEN} and ${OTHER_TOKEN}`,
                    }),
                  );
                  child.stdout(line(recordHead(id)));
                  child.stdout(
                    line({ type: 'record-event', event: { n: 1, output: `cat: ${OTHER_TOKEN}` } }),
                  );
                  child.stdout(
                    line({ type: 'record-done', copy: 'whole', events: 1, appDocuments: 0 }),
                  );
                  // Split across chunks, as a pipe may hand it over.
                  child.stderr(`Bearer ${RELAY_TOKEN.slice(0, 20)}`);
                  child.stderr(`${RELAY_TOKEN.slice(20)} was refused\n`);
                  return 1;
                },
              },
            },
          });
          yield* h.start(relayStart('session-relay-2'));
          yield* h.untilEnded('session-relay-2');
          const record = yield* recordOf(h, 'session-relay-2');
          const said = JSON.stringify({ said: h.said, logged: h.logged, recorded: h.recorded() });
          expect(said).not.toContain(RELAY_TOKEN);
          expect(said).not.toContain(RELAY_TOKEN.slice(0, 20));
          expect(said).not.toContain(OTHER_TOKEN.slice(0, 20));
          expect(h.sent).toContainEqual(expect.objectContaining({ title: 'Using [redacted]' }));
          expect(h.sent).toContainEqual(
            expect.objectContaining({
              agentRun: { state: 'working', summary: 'tokens [redacted] and [redacted]' },
            }),
          );
          expect(finalsOf(h.sent, 'session-relay-2')).toEqual([
            expect.objectContaining({ status: 'failed', error: 'Bearer [redacted] was refused' }),
          ]);
          expect(record).toMatchObject({ events: [{ n: 1, output: 'cat: [redacted]' }] });
          expectNoSecret(h);
        }),
      ));

    it("are taken out of the runner's log of their session", () =>
      run(
        Effect.gen(function* () {
          let asked = 0;
          const h = yield* harness({
            fake: {
              capabilities: ['keepAlive'],
              programs: { 'consola-session-start': readyUntilStopped() },
            },
            leaseRenewEvery: Duration.millis(50),
            provider: (fake) => ({
              ...byId(fake),
              create: (options) => fake.create(options),
              keepAlive: {
                renew: async () => {
                  asked += 1;
                  throw new SandboxError('provider', `E2B: refused (${RELAY_TOKEN})`);
                },
              },
            }),
          });
          yield* h.start(relayStart('session-relay-log'));
          yield* h.next;
          while (asked < 1) yield* Effect.sleep(Duration.millis(10));
          expect(h.logged).toContain(
            "session session-relay-log: its sandbox's lease was not renewed: E2B: refused ([redacted])",
          );
          yield* h.sessions.stopAll;
          expect(JSON.stringify(h.logged)).not.toContain(RELAY_TOKEN);
        }),
      ));

    it('are no secret of a session that holds none: its text is its own', () =>
      run(
        Effect.gen(function* () {
          const h = yield* harness({
            fake: {
              programs: {
                'consola-session-start': async (child) => {
                  child.stdout(line({ type: 'ready', port: 4100 }));
                  child.stdout(line({ type: 'title', title: `Using ${RELAY_TOKEN}` }));
                  await child.killed;
                },
              },
            },
          });
          yield* h.start(agentRunStart('session-relay-other'));
          yield* h.next;
          // No session held has a run with a relay, so no token is known to take out.
          expect(yield* h.next).toMatchObject({ title: `Using ${RELAY_TOKEN}` });
          yield* h.sessions.stopAll;
        }),
      ));
  });

  it("writes nothing but the token's file into the sandbox of an ordinary session", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': readyUntilStopped() } },
        });
        yield* h.start(startOf('session-acme-plain'));
        yield* h.next;
        // The fake's `mv` copies, so the file the token was written to stays beside it.
        expect(h.fake.sandboxes[0]?.files.paths()).toEqual([GIT_TOKEN_FILE, TOKEN_NEXT]);
        expect(h.fake.sandboxes[0]?.env).not.toHaveProperty('CONSOLA_AGENT_RUN');
        yield* h.sessions.stopAll;
      }),
    ));
});

/**
 * What the cell would make of `sessionId`'s messages, once its seal is acknowledged: each read as
 * it reads them, then sealed.
 */
const recordOf = (h: Harnessed, sessionId: string) =>
  until(() => h.records.done(sessionId) === 'sealed', `the seal of ${sessionId}`).pipe(
    Effect.map(() => sealedRecordOf(h, sessionId)),
  );

const sealedRecordOf = (h: Harnessed, sessionId: string) => {
  const messages = h
    .recorded()
    .filter((message) => message.sessionId === sessionId)
    .map((message) => {
      const read = readRunnerMessage(message);
      if (!read.ok) throw new Error(`the cell would refuse it: ${read.reason}`);
      return read.value;
    });
  expect(messages.map((message) => ('sequence' in message ? message.sequence : -1))).toEqual(
    messages.map((_, index) => index),
  );
  const seal = messages.at(-1);
  if (seal?.type !== 'record.seal') throw new Error(`no seal for ${sessionId}`);
  const parts = messages.flatMap((message) =>
    message.type === 'record.batch' ? [message.part] : [],
  );
  const sealed = sealConversationRecordParts({ parts, end: seal.end });
  if (!sealed.ok) throw new Error(sealed.reason);
  return sealed.value.record;
};

describe("makeSandboxSessions: each session's record", () => {
  it("copies its host's record lines to its own copy, and seals it once its command's lines are all read, with the runner's end", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                const id = child.env.CONSOLA_SESSION_ID ?? '';
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(line(recordHead(id)));
                // Split across chunks, as a pipe hands them over.
                const second = line({ type: 'record-event', event: storedEvent(2) });
                child.stdout(
                  `${line({ type: 'record-event', event: storedEvent(1) })}${second.slice(0, 9)}`,
                );
                await delay(Duration.millis(30));
                child.stdout(second.slice(9));
                child.stdout(line({ type: 'exit', reason: 'idle' }));
                child.stdout(
                  line({ type: 'record-done', copy: 'whole', events: 2, appDocuments: 0 }),
                );
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-rec'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* h.untilEnded('session-acme-rec');
        expect(finalsOf(h.sent, 'session-acme-rec')).toEqual([
          { type: 'session.update', sessionId: 'session-acme-rec', status: 'stopped' },
        ]);
        const record = yield* recordOf(h, 'session-acme-rec');
        expect(record).toMatchObject({
          threadId: 'session-acme-rec',
          startedAt: RECORD_STARTED_AT,
          events: [storedEvent(1), storedEvent(2)],
          appDocuments: [],
          cutOff: null,
        });
        expect(record.endedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
        // No record line is said to the cell as an update.
        expect(h.sent.map((update) => update.status)).toEqual(['running', 'stopped']);
        expect(h.sent.filter((update) => update.title !== undefined)).toEqual([]);
        expectNoSecret(h);
      }),
    ));

  it.each<[string, string, RegExp]>([
    [
      'its reader refuses',
      line({ type: 'record-event' }),
      /^session session-acme-gap: a line of its record could not be read \(.*event.*\): /,
    ],
    [
      'is not JSON, never quoting it',
      `{"type":"record-event","event":{"text":"${GIT_TOKEN}\n`,
      /^session session-acme-gap: a line of its record could not be read \(it is not JSON\): /,
    ],
    [
      'is longer than a record line may be',
      line({ type: 'record-event', event: { text: 'x'.repeat(MAX_LINE_BYTES) } }),
      new RegExp(
        `^session session-acme-gap: a line of its record could not be read \\(it is longer than ${MAX_LINE_BYTES} bytes\\): `,
      ),
    ],
  ])(
    'takes nothing of a record after a record line that %s: the lines after it are not taken, and its seal says copy-fell-behind',
    (_what, unreadable, logged) =>
      run(
        Effect.gen(function* () {
          const h = yield* harness({
            fake: {
              programs: {
                'consola-session-start': async (child) => {
                  const id = child.env.CONSOLA_SESSION_ID ?? '';
                  child.stdout(line({ type: 'ready', port: 4100 }));
                  child.stdout(line(recordHead(id)));
                  child.stdout(line({ type: 'record-event', event: storedEvent(1) }));
                  child.stdout(unreadable);
                  child.stdout(line({ type: 'record-event', event: storedEvent(2) }));
                  child.stdout(line({ type: 'exit', reason: 'idle' }));
                  // Its counts match what came on either side of the gap: taken whole, they would
                  // seal a record that misses the line no one could read.
                  child.stdout(
                    line({ type: 'record-done', copy: 'whole', events: 2, appDocuments: 0 }),
                  );
                },
              },
            },
          });
          yield* h.start(startOf('session-acme-gap'));
          yield* h.untilEnded('session-acme-gap');
          expect(yield* recordOf(h, 'session-acme-gap')).toMatchObject({
            events: [storedEvent(1)],
            cutOff: 'copy-fell-behind',
          });
          expect(h.logged.filter((text) => logged.test(text))).toEqual([
            expect.stringMatching(
              /its copy takes nothing more, and its seal says copy-fell-behind$/,
            ),
          ]);
          // The session itself runs and ends as it would.
          expect(finalsOf(h.sent, 'session-acme-gap')).toEqual([
            { type: 'session.update', sessionId: 'session-acme-gap', status: 'stopped' },
          ]);
          expectNoSecret(h);
        }),
      ),
  );

  /** A host that prints its record and, once asked to finish, its `record-done`, as SIGTERM has it. */
  const finishingHost = () => {
    let finish: () => void = () => undefined;
    const asked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const finishes: string[][] = [];
    return {
      finishes,
      programs: {
        'consola-session-start': async (child: FakeProcess) => {
          const id = child.env.CONSOLA_SESSION_ID ?? '';
          child.stdout(line({ type: 'ready', port: 4100 }));
          child.stdout(line(recordHead(id)));
          child.stdout(line({ type: 'record-event', event: storedEvent(1) }));
          await Promise.race([asked, child.killed]);
          // Dropped once the sandbox has stopped: a stop that asked nothing first loses it.
          child.stdout(line({ type: 'record-done', copy: 'whole', events: 1, appDocuments: 0 }));
          await child.killed;
        },
        'consola-session-finish': (child: FakeProcess) => {
          finishes.push([...child.argv]);
          finish();
          return 0;
        },
      },
    };
  };

  it("asks a ready host to finish before the cell's stop stops its sandbox, so its record seals whole", () =>
    run(
      Effect.gen(function* () {
        const host = finishingHost();
        const h = yield* harness({ fake: { programs: host.programs } });
        yield* h.start(startOf('session-acme-finish'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* untilRecorded(h, 'session-acme-finish');
        yield* h.sessions.stop('session-acme-finish');
        expect(host.finishes).toEqual([['consola-session-finish']]);
        expect(finalsOf(h.sent, 'session-acme-finish')).toEqual([
          { type: 'session.update', sessionId: 'session-acme-finish', status: 'stopped' },
        ]);
        expect(yield* recordOf(h, 'session-acme-finish')).toMatchObject({
          events: [storedEvent(1)],
          cutOff: null,
        });
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
      }),
    ));

  it('asks it to finish at the lifetime cap, and as the runner stops', () =>
    run(
      Effect.gen(function* () {
        const capped = finishingHost();
        const h = yield* harness({
          fake: { programs: capped.programs },
          maxLifetime: Duration.seconds(3),
          stopTimeout: Duration.millis(500),
          hostFinishGrace: Duration.millis(500),
        });
        yield* h.start(startOf('session-acme-cap'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* h.untilEnded('session-acme-cap');
        expect(capped.finishes).toHaveLength(1);
        expect(yield* recordOf(h, 'session-acme-cap')).toMatchObject({ cutOff: null });

        const shutdown = finishingHost();
        const s = yield* harness({ fake: { programs: shutdown.programs } });
        yield* s.start(startOf('session-acme-shutdown'));
        expect(yield* s.next).toMatchObject({ status: 'running' });
        yield* untilRecorded(s, 'session-acme-shutdown');
        yield* s.sessions.stopAll;
        expect(shutdown.finishes).toHaveLength(1);
        expect(yield* recordOf(s, 'session-acme-shutdown')).toMatchObject({ cutOff: null });
      }),
    ));

  it('stops the sandbox at once, its record unfinished, when the template has no finish script', () =>
    run(
      Effect.gen(function* () {
        const { programs } = finishingHost();
        // A template made before the finish script: a program it does not have exits 127.
        const h = yield* harness({
          fake: { programs: { 'consola-session-start': programs['consola-session-start'] } },
        });
        yield* h.start(startOf('session-acme-old'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* untilRecorded(h, 'session-acme-old');
        yield* h.sessions.stop('session-acme-old');
        expect(yield* recordOf(h, 'session-acme-old')).toMatchObject({ cutOff: 'unfinished' });
        expect(h.logged).toContain(
          'session session-acme-old: its host was not asked to finish (exit 127); its sandbox is stopped now',
        );
        expect(finalsOf(h.sent, 'session-acme-old')).toEqual([
          { type: 'session.update', sessionId: 'session-acme-old', status: 'stopped' },
        ]);
      }),
    ));

  it('stops the sandbox anyway once a host asked to finish has not, within the grace', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          hostFinishGrace: Duration.millis(200),
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                const id = child.env.CONSOLA_SESSION_ID ?? '';
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(line(recordHead(id)));
                child.stdout(line({ type: 'record-event', event: storedEvent(1) }));
                await child.killed;
              },
              // It answers, but the host never says its record is done.
              'consola-session-finish': () => 0,
            },
          },
        });
        yield* h.start(startOf('session-acme-slow'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* untilRecorded(h, 'session-acme-slow');
        yield* h.sessions.stop('session-acme-slow');
        expect(h.logged).toContain(
          'session session-acme-slow: its host did not finish within 0.2 s; its sandbox is stopped anyway',
        );
        expect(yield* recordOf(h, 'session-acme-slow')).toMatchObject({ cutOff: 'unfinished' });
        expect(h.fake.sandboxes[0]?.state).toBe('stopped');
      }),
    ));

  it('goes on with a finishing stop at once after a record line it could not read, since no record-done would be taken', () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          hostFinishGrace: Duration.seconds(3),
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                const id = child.env.CONSOLA_SESSION_ID ?? '';
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(line(recordHead(id)));
                child.stdout(line({ type: 'record-event', event: storedEvent(1) }));
                child.stdout(line({ type: 'record-event' }));
                await child.killed;
              },
              // It answers, but the host never prints its `record-done`.
              'consola-session-finish': () => 0,
            },
          },
        });
        yield* h.start(startOf('session-acme-broken'));
        expect(yield* h.next).toMatchObject({ status: 'running' });
        yield* until(
          () => h.logged.some((text) => text.includes('could not be read')),
          'the unreadable line',
        );
        const began = yield* Clock.currentTimeMillis;
        yield* h.sessions.stop('session-acme-broken');
        expect((yield* Clock.currentTimeMillis) - began).toBeLessThan(2000);
        expect(h.logged.filter((text) => text.includes('did not finish within'))).toEqual([]);
        expect(yield* recordOf(h, 'session-acme-broken')).toMatchObject({
          events: [storedEvent(1)],
          cutOff: 'copy-fell-behind',
        });
      }),
    ));

  it("takes the runner's secrets, and the session's own key and token, out of the record's head, events and app documents, as out of every line", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                const id = child.env.CONSOLA_SESSION_ID ?? '';
                child.stdout(line({ type: 'ready', port: 4100 }));
                const head = recordHead(id);
                child.stdout(line({ ...head, head: { ...head.head, note: GIT_TOKEN } }));
                child.stdout(
                  line({
                    type: 'record-event',
                    event: {
                      n: 1,
                      output: `GIT_TOKEN=${GIT_TOKEN} ${encodeURIComponent(ANTHROPIC_KEY)}`,
                    },
                  }),
                );
                child.stdout(
                  line({
                    type: 'record-app-document',
                    document: {
                      attachmentId: `doc-${RUNNER_SECRET}`,
                      sha256: 'b'.repeat(64),
                      bytes: 10,
                    },
                  }),
                );
                child.stdout(line({ type: 'exit', reason: 'idle' }));
                child.stdout(
                  line({ type: 'record-done', copy: 'whole', events: 1, appDocuments: 1 }),
                );
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-leak'));
        yield* h.untilEnded('session-acme-leak');
        expect(yield* recordOf(h, 'session-acme-leak')).toMatchObject({
          events: [{ n: 1, output: 'GIT_TOKEN=[redacted] [redacted]' }],
          appDocuments: [{ attachmentId: 'doc-[redacted]' }],
          cutOff: null,
        });
        expectNoSecret(h);
      }),
    ));

  it("never lets a session's line reach another's record: a head naming another session's thread ends its own copy, logged, and leaves the other's whole", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                const id = child.env.CONSOLA_SESSION_ID ?? '';
                const own = id === 'session-acme-own';
                child.stdout(line({ type: 'ready', port: 4100 }));
                // The agent in the second sandbox prints a head naming the first one's thread.
                child.stdout(line(recordHead('session-acme-own')));
                child.stdout(line({ type: 'record-event', event: storedEvent(own ? 1 : 666) }));
                if (own) await delay(Duration.millis(200));
                child.stdout(line({ type: 'exit', reason: 'idle' }));
                child.stdout(
                  line({ type: 'record-done', copy: 'whole', events: 1, appDocuments: 0 }),
                );
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-own'));
        yield* h.start(startOf('session-acme-agent'));
        yield* h.untilEnded('session-acme-agent');
        yield* h.untilEnded('session-acme-own');
        expect(
          h.recorded().filter((message) => message.sessionId === 'session-acme-agent'),
        ).toEqual([]);
        expect(yield* recordOf(h, 'session-acme-own')).toMatchObject({
          threadId: 'session-acme-own',
          events: [storedEvent(1)],
          cutOff: null,
        });
        expect(h.logged).toContainEqual(
          expect.stringMatching(
            /^session session-acme-agent: its record's copy is dropped: its record\.batch 0 is not one the cell reads \(.*threadId/,
          ),
        );
      }),
    ));

  it("seals unfinished a record whose host ended without its last word, and seals it on the runner's stop", () =>
    run(
      Effect.gen(function* () {
        const h = yield* harness({
          fake: {
            programs: {
              'consola-session-start': async (child) => {
                const id = child.env.CONSOLA_SESSION_ID ?? '';
                child.stdout(line({ type: 'ready', port: 4100 }));
                child.stdout(line(recordHead(id)));
                child.stdout(line({ type: 'record-event', event: storedEvent(1) }));
                if (id === 'session-acme-crash') return 1;
                await child.killed;
              },
            },
          },
        });
        yield* h.start(startOf('session-acme-crash'));
        yield* h.untilEnded('session-acme-crash');
        expect(finalsOf(h.sent, 'session-acme-crash')).toMatchObject([{ status: 'failed' }]);
        expect(yield* recordOf(h, 'session-acme-crash')).toMatchObject({
          events: [storedEvent(1)],
          cutOff: 'unfinished',
        });
        yield* h.start(startOf('session-acme-stopping'));
        yield* untilRecorded(h, 'session-acme-stopping');
        yield* h.sessions.stopAll;
        expect(yield* recordOf(h, 'session-acme-stopping')).toMatchObject({
          events: [storedEvent(1)],
          cutOff: 'unfinished',
        });
      }),
    ));
});
