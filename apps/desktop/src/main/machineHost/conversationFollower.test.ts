import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, promises, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { EnvironmentId, MessageId, ThreadId } from '@consola/conversation';
import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import {
  ConnectionTransientError,
  Connectivity,
  EnvironmentSupervisor,
  HostConnectionTarget,
  MessagePortConnection,
  Wakeups,
} from '@consola/conversation-client/connection';
import type { PortProvider } from '@consola/conversation-client/connection';
import { respondToThreadApproval, startThreadTurn } from '@consola/conversation-client/operations';
import { followThread } from '@consola/conversation-client/state/thread';
import type { ConversationThread } from '@consola/conversation-client/state/thread';
import * as Effect from 'effect/Effect';
import * as Stream from 'effect/Stream';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Scope from 'effect/Scope';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import { afterEach, describe, expect, it } from 'vitest';
import type { Attention } from '../../shared/attention';
import type { Harness } from '../../shared/harness';
import type { TerminalStatus } from '../../shared/terminalStatus';
import type { HarnessLimits } from '../../shared/usageLimits';
import type { Session, SessionUpdates, Workspace } from '../../shared/workspace';
import { NotificationPolicy, sessionsToNotify } from '../attention';
import { JsonAttentionLedger } from '../attention/AttentionLedger';
import type { AttentionLedgerStateFile } from '../attention/AttentionLedger';
import { AttentionService } from '../attention/AttentionService';
import { ConversationAttention } from '../attention/ConversationAttention';
import { SessionSource } from '../attention/SessionSource';
import { Snoozer } from '../attention/Snoozer';
import { TurnActivity } from '../attention/TurnActivity';
import type { HarnessDriver } from '../drivers/HarnessDriver';
import { SessionNamer } from '../sessionTitles/SessionNamer';
import { standInName } from '../sessionTitles/titleText';
import { JsonStateFile } from '../state/JsonStateFile';
import { HarnessLimitsCache } from '../usageLimits/HarnessLimitsCache';
import { UsageLimitService } from '../usageLimits/UsageLimitService';
import type { UsageLimitsStateFile } from '../usageLimits/UsageLimitService';
import { ConversationFollowers } from './ConversationFollowers';
import { ConversationService } from './ConversationService';
import type { ConversationWindow } from './ConversationService';
import {
  conversationFacts,
  followConversation,
  readConversation,
} from './follower/conversationFollower';
import { retainForFacts } from './follower/retainForFacts';
import type { ConversationFacts } from './followerContract';
import { machineHostFolders } from './hostProgram';
import { MachineHostProcess } from './MachineHostProcess';
import { machineHostCalls } from './machineHostClient';
import { openRelay } from './relay';
import type { RelayPort } from './relay';

/**
 * Main's attention, snoozes, usage limits and names, driven by replayed conversations (42.38,
 * CON-206). The machine host runs over a replay of one of t3's fixtures (`@consola/host`'s
 * `testing/replayMachine.ts`); main's `ConversationService` opens the session from its records
 * for a test window, which sends the fixture's messages through `@consola/conversation-client`
 * as the renderer does. Main's own follower (`follower/conversationFollower.ts`, from source)
 * follows the conversation on ports of its own, and its facts reach main's real attention, as
 * `ipc-handlers.ts` wires them: `ConversationAttention` into `TurnActivity`, `SessionSource`,
 * the `Snoozer`, `UsageLimitService` and the `SessionNamer`, with the OS notification read off
 * the derived attention (`sessionsToNotify`).
 */

const REPLAY_MACHINE = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'packages',
  'host',
  'src',
  'testing',
  'replayMachine.ts',
);

/** `@consola/host`'s replay kit, loaded as Vitest runs it (see `machineConversation.test.ts`). */
const REPLAY_KIT = '@consola/host/src/testing/replay.ts';
interface ReplayKit {
  loadReplay(name: string): Effect.Effect<
    {
      cwd: string;
      text: string;
      variant: {
        modelSelection: NonNullable<Parameters<typeof startThreadTurn>[0]['modelSelection']>;
      };
    },
    unknown,
    Scope.Scope
  >;
}

const TEST_TIMEOUT_MS = 240_000;
const WAIT_MS = 90_000;
const HOUR = 60 * 60 * 1000;

const made: string[] = [];
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

/** A fake `claude`: it says its version, as a probe asks, and fails anything else. */
const fakeClaude = (bin: string): string => {
  const path = join(bin, 'claude');
  writeFileSync(
    path,
    [
      '#!/bin/sh',
      '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
      'exit 1',
      '',
    ].join('\n'),
  );
  chmodSync(path, 0o755);
  return path;
};

/** Node's port as a relay reads Electron's `MessagePortMain`. */
const relayPortOf = (port: MessagePort): RelayPort => ({
  postMessage: (message) => port.postMessage(message),
  start: () => port.start(),
  close: () => port.close(),
  on: (event, listener) =>
    event === 'message'
      ? port.on('message', (data: unknown) => listener({ data }))
      : port.on('close', () => listener({ data: undefined })),
});

/** Polls `read` until `done` holds, or fails naming `what`. */
async function waitFor<A>(what: string, read: () => A, done: (value: A) => boolean): Promise<A> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${String(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Polls `read`, which answers later, until `done` holds, or fails naming `what`. */
async function waitForAsync<A>(
  what: string,
  read: () => Promise<A>,
  done: (value: A) => boolean,
): Promise<A> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}: ${String(value)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/**
 * What main's follower keeps of each state of the thread the window saw (`retainForFacts`)
 * reads the same facts as the whole state.
 */
function expectKeptReadsTheSame(conversation: Conversation): void {
  const now = Date.now();
  expect(conversation.seen.length).toBeGreaterThan(0);
  for (const projection of conversation.seen) {
    expect(readConversation(retainForFacts(projection), now).facts).toEqual(
      readConversation(projection, now).facts,
    );
  }
}

interface Conversation {
  /** The fixture's first message. */
  text: string;
  /** Every state of the thread the test window saw, in order. */
  seen: OrchestrationV2ThreadProjection[];
  session(): Session;
  attention(): Attention | undefined;
  /** Every attention the session was derived to, in order, as main pushed it. */
  attentions: Attention[];
  /** Every name main wrote, in order. */
  names: string[];
  /** Sessions an OS notification would ring for. */
  notified: string[];
  facts: ConversationFacts[];
  moves: Array<string | null>;
  snoozer: Snoozer;
  ledger: JsonAttentionLedger;
  usageLimits: UsageLimitService;
  /** The test window sends a message, as the composer does. */
  send(text: string): Promise<void>;
  /** The test window's projection now. */
  projection(): Promise<OrchestrationV2ThreadProjection | null>;
  /** The test window answers the pending approval. */
  decline(): Promise<void>;
  /** Main stops following the conversation and follows it again, as after a restart. */
  refollow(): void;
  /** A conductor's prompt, through main's follower (`ConversationFollowers.send`). */
  prompt(text: string): Promise<boolean>;
  /** What the harness's CLI answers about its usage from now on. */
  answerUsage(limits: HarnessLimits): void;
  /** Moves main's usage-limit clock this far ahead, as if that much time had passed. */
  passTime(ms: number): void;
}

/** The usage the fake harness's CLI answers with: its five-hour window spent until `resetsAt`. */
const usedUpUntil = (resetsAt: number): HarnessLimits => ({
  available: true,
  checkedAt: Date.now(),
  windows: [{ id: 'five_hour', kind: 'session', usedPercent: 100, resetsAt }],
});

async function openConversation(
  fixture: string,
  mode: string,
  /** Paces the recording's frames this many ms apart (`CONSOLA_TEST_REPLAY_PACE_MS`). */
  paceMs?: number,
): Promise<Conversation> {
  const scope = await Effect.runPromise(Scope.make());
  cleanups.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const { loadReplay } = (await import(REPLAY_KIT)) as ReplayKit;
  const replay = await Effect.runPromise(loadReplay(fixture).pipe(Scope.provide(scope)));
  const bin = folder('consola-cf-bin-');
  const harness: Harness = {
    id: 'sprocket',
    driverId: 'claude',
    name: 'Sprocket',
    accentColor: '#000',
    enabled: true,
    archived: false,
    isBuiltIn: false,
    binaryPath: fakeClaude(bin),
    configDir: join(folder('consola-cf-config-'), '.claude-sprocket'),
    extraArgs: [],
    createdAt: 1,
    updatedAt: 1,
  };
  let workspace: Workspace = {
    id: 'ws-sprocket',
    name: 'sprocket',
    defaultHarnessId: 'sprocket',
    scopes: [
      { id: 'scope-1', name: 'catalog-portal', path: replay.cwd, isGitRepo: true, createdAt: 1 },
    ],
    groups: [],
    labels: [],
    actions: [],
    sectionDefaults: {},
    sessions: [
      {
        id: 'session-sprocket',
        name: 'New Session',
        workspaceId: 'ws-sprocket',
        instanceId: 'workspace-ws-sprocket-session-sprocket',
        claudeSessionId: `session-sprocket-${fixture}`,
        hasStarted: false,
        onMachineHost: true,
        harnessId: 'sprocket',
        scopeId: 'scope-1',
        cwd: replay.cwd,
        kind: 'interactive',
        createdAt: 1,
        lastActiveAt: 1,
      },
    ],
    createdAt: 1,
    updatedAt: 1,
  };
  const session = (): Session => {
    const [only] = workspace.sessions;
    if (!only) throw new Error('The workspace lost its session.');
    return only;
  };
  const getWorkspaces = () => [workspace];
  const updateSession = (_workspaceId: string, sessionId: string, updates: SessionUpdates) => {
    workspace = {
      ...workspace,
      sessions: workspace.sessions.map((candidate) =>
        candidate.id === sessionId ? { ...candidate, ...updates } : candidate,
      ),
    };
  };

  // The machine host over the replay, and main's service that opens the session on it.
  const { stateDir, socketPath } = machineHostFolders({
    userData: folder('consola-cf-profile-'),
    tmpdir: tmpdir(),
    uid: process.getuid?.() ?? 0,
  });
  const host = new MachineHostProcess({
    program: () => ({
      program: { command: process.execPath, args: [REPLAY_MACHINE, fixture, mode], cwd: bin },
    }),
    stateDir,
    socketPath,
    env: () =>
      paceMs === undefined
        ? process.env
        : { ...process.env, CONSOLA_TEST_REPLAY_PACE_MS: String(paceMs) },
    log: () => undefined,
  });
  cleanups.push(() => host.stop());
  const answers = new Map<string, 'yes' | 'no'>();
  const channel = () => {
    const { port1, port2 } = new MessageChannel();
    return { local: relayPortOf(port1), remote: port2 };
  };
  const service = new ConversationService({
    host,
    calls: machineHostCalls,
    locate: (id) => (id === session().id ? { workspace, session: session() } : undefined),
    harness: (id) => (id === harness.id ? harness : undefined),
    answers: { get: (path) => answers.get(path), set: (path, answer) => answers.set(path, answer) },
    realpath: (path) => promises.realpath(path),
    prepareFolder: async () => undefined,
    channel,
    relay: openRelay,
    log: () => undefined,
  });
  host.onExit(() => service.hostEnded());

  // Main's attention, wired as `ipc-handlers.ts` wires it.
  const dir = folder('consola-cf-state-');
  const ledger = new JsonAttentionLedger(
    new JsonStateFile<AttentionLedgerStateFile>(join(dir, 'attention.json')),
  );
  let snoozer: Snoozer | undefined;
  const status = (instanceId: string): TerminalStatus =>
    conversationAttention.status(instanceId) ?? 'exited';
  const source = new SessionSource({
    getWorkspaces,
    terminalStatus: status,
    ledger,
    hands: {
      // As ipc-handlers wires it: the thread says when its question was asked.
      raised: (instanceId) =>
        snoozer?.raisedHand(instanceId, conversationAttention.askedAt(instanceId)),
      lowered: (instanceId) => snoozer?.loweredHand(instanceId),
    },
  });
  const attention = new AttentionService();
  attention.register(source);
  snoozer = new Snoozer({
    getWorkspaces,
    ledger,
    attention: () => attention.snapshot(),
    isViewedInFocusedWindow: () => false,
    isAsking: (instanceId) => source.isAsking(instanceId),
    preferences: { get: () => ({ snoozeAtUsageLimit: false }) },
    changed: () => source.refresh(),
  });
  const turnActivity = new TurnActivity(ledger, (instanceId) =>
    instanceId === session().instanceId
      ? { sessionId: session().id, workspaceId: workspace.id }
      : undefined,
  );
  // The harness's CLI answers its usage: the five-hour window, spent for two more hours.
  let usage = usedUpUntil(Date.now() + 2 * HOUR);
  let clockAhead = 0;
  const driver = {
    id: 'claude',
    usageLimits: { read: async () => usage },
  } as unknown as HarnessDriver;
  const usageLimits = new UsageLimitService({
    getWorkspaces,
    harnessOf: () => ({ harnessId: harness.id, driver, config: { extraArgs: [] } }),
    cache: new HarnessLimitsCache(),
    snoozer,
    terminalStatus: status,
    file: new JsonStateFile<UsageLimitsStateFile>(join(dir, 'usage-limits.json')),
    // As ipc-handlers wires it: the person's resume at the reset, through main's follower.
    resume: async (sessionId, runId) => {
      const read = followers.facts(sessionId);
      if (read === null) return 'wait';
      if (read.limitStop?.runId !== runId) return 'stale';
      if (read.status !== 'ready') return 'wait';
      return (await followers.resumeAfterLimit(sessionId, runId)) ? 'sent' : 'wait';
    },
    now: () => Date.now() + clockAhead,
  });
  usageLimits.load();
  const names: string[] = [];
  const namer = new SessionNamer({
    getWorkspaces,
    getHarnesses: () => [harness],
    updateSession: (workspaceId, sessionId, updates) => {
      if (updates.name !== undefined) names.push(updates.name);
      updateSession(workspaceId, sessionId, updates);
    },
    getDriver: () => driver,
    modelInfo: async () => undefined,
  });
  const facts: ConversationFacts[] = [];
  /** Where the conversation's thread worked, each time it moved (its first reading included). */
  const moves: Array<string | null> = [];
  const conversationAttention = new ConversationAttention({
    getWorkspaces,
    emit: (instanceId, next) => {
      turnActivity.statusChanged(instanceId, next);
      source.statusChanged(instanceId, next);
      usageLimits.statusChanged(instanceId, next);
    },
    usageLimits: {
      threadStopped: (instanceId, stop) => usageLimits.threadStopped(instanceId, stop),
      threadCleared: (instanceId) => usageLimits.threadCleared(instanceId),
    },
    snoozer: {
      turnFailed: (sessionId, info) => snoozer?.turnFailed(sessionId, info),
      personActed: (instanceId) => snoozer?.personActed(instanceId),
    },
    namer: { conversationChanged: (sessionId, read) => namer.conversationChanged(sessionId, read) },
    folder: { moved: (_sessionId, worktreePath) => moves.push(worktreePath) },
  });
  const attentions: Attention[] = [];
  const notified: string[] = [];
  const policy = new NotificationPolicy();
  attention.onChange((change) => {
    const derived = change.changed[session().id];
    if (derived !== undefined) attentions.push(derived);
    // No Consola window is focused: a session that needs the person rings.
    notified.push(...sessionsToNotify(change, policy, false));
  });

  // Main's followers, on ports of their own, from the moment a session is open on the host.
  const followers = new ConversationFollowers({
    opened: () => service.openSessions(),
    onOpenedChange: (listener) => service.onOpenedChange(listener),
    host,
    channel,
    relay: openRelay,
    follow: followConversation,
    log: () => undefined,
  });
  followers.onFacts((sessionId, read, since) => {
    if (read) facts.push(read);
    conversationAttention.facts(sessionId, read, since);
    if (read !== null) usageLimits.conversationRead(sessionId);
  });
  followers.start();
  cleanups.push(async () => {
    followers.dispose();
    snoozer?.stop();
    usageLimits.stop();
  });
  host.start();

  // The test window: it holds the session's workspace, takes the ports main hands it, and says
  // yes to the folder, as the person would.
  const delivered = new Map<string, MessagePort>();
  const window: ConversationWindow = {
    id: 1,
    workspaceId: () => workspace.id,
    deliver: (requestId, port) => delivered.set(requestId, port as MessagePort),
  };
  const first = await service.openPort(window, session().id, randomUUID());
  expect(first.status).toBe('question');
  await service.answerFolder(window, session().id, 'yes');
  const port: PortProvider = Effect.tryPromise({
    try: async () => {
      const requestId = randomUUID();
      const answer = await service.openPort(window, session().id, requestId);
      if (answer.status !== 'port') throw new Error(JSON.stringify(answer));
      return delivered.get(requestId) as MessagePort;
    },
    catch: (error) => new ConnectionTransientError({ reason: 'network', detail: String(error) }),
  });
  const threadId = ThreadId.make(session().claudeSessionId);
  const client = ManagedRuntime.make(
    EnvironmentSupervisor.layer(
      new HostConnectionTarget({
        environmentId: EnvironmentId.make(session().claudeSessionId),
        label: "Sprocket's Mac",
        local: true,
      }),
    ).pipe(
      Layer.provide(MessagePortConnection.layer({ port })),
      Layer.provide(Layer.mergeAll(Connectivity.layerUnknown, Wakeups.layerNone)),
      Layer.provideMerge(SecureRandom.layerWebCrypto),
    ),
  );
  cleanups.push(() => client.dispose());
  const thread: ConversationThread = await client.runPromise(
    followThread(threadId).pipe(Scope.provide(scope)),
  );
  // Every state of the thread the window saw, to read as main's follower reads it.
  const seen: OrchestrationV2ThreadProjection[] = [];
  client.runFork(
    thread.projections.pipe(
      Stream.runForEach((projection) => Effect.sync(() => seen.push(projection))),
    ),
  );
  const live = await client.runPromise(thread.live);
  const instanceId = live.thread.modelSelection.instanceId;
  let sent = 0;

  return {
    text: replay.text,
    seen,
    session,
    attention: () => attention.get(session().id),
    attentions,
    names,
    notified,
    facts,
    moves,
    snoozer,
    ledger,
    usageLimits,
    async send(text) {
      sent += 1;
      await client.runPromise(
        startThreadTurn({
          threadId,
          message: {
            messageId: MessageId.make(`message:${threadId}:${sent}`),
            role: 'user',
            text,
            attachments: [],
          },
          modelSelection: { ...replay.variant.modelSelection, instanceId },
          ...(sent === 1 ? { titleSeed: text } : {}),
        }),
      );
    },
    prompt: (text) => followers.send(session().id, text),
    answerUsage(limits) {
      usage = limits;
    },
    passTime(ms) {
      clockAhead += ms;
    },
    refollow() {
      followers.dispose();
      followers.start();
    },
    projection: async () =>
      (await client.runPromise(SubscriptionRef.get(thread.state))).stream.projection,
    async decline() {
      const projection = (await client.runPromise(SubscriptionRef.get(thread.state))).stream
        .projection;
      const request = projection?.runtimeRequests.find(
        (candidate) => candidate.status === 'pending',
      );
      if (!request) throw new Error('No request waits for an answer.');
      await client.runPromise(
        respondToThreadApproval({ threadId, requestId: request.id, decision: 'decline' }),
      );
    },
  };
}

describe('main follows a conversation on the machine host (replayed)', () => {
  it(
    'derives working, then done, and names the session from the first message, then the host’s title',
    async () => {
      const conversation = await openConversation('simple', 'full-access');
      // Followed from its opening, before any turn: ready, and nothing to name yet.
      await waitFor(
        'the first facts',
        () => conversation.facts.length,
        (count) => count > 0,
      );
      expect(conversation.facts[0]).toMatchObject({ status: 'ready', hasRuns: false });
      expect(conversation.attention()).toBe('ready');

      expect((await conversation.projection())?.runs).toEqual([]);
      const fixtureText = conversation.text;
      await conversation.send(fixtureText);

      await waitFor('the turn to finish', conversation.attention, (now) => now === 'done');
      expect(conversation.attentions).toContain('working');
      // Nobody looked: a finished turn waits as done, and nothing rang (no question was asked).
      await waitFor(
        'the push',
        () => conversation.attentions,
        (seen) => seen.includes('done'),
      );
      expect(conversation.notified).toEqual([]);
      expect(conversation.ledger.get(conversation.session().id)?.lastActiveAt).toBeGreaterThan(1);

      // The stand-in from the first message first, then the host's generated title in its place.
      const titled = await waitFor(
        'the generated title',
        () => conversation.session().name,
        (name) => name !== 'New Session' && name !== standInName(fixtureText),
      );
      expect(conversation.names).toEqual([standInName(fixtureText), titled]);
      expect(titled).toBe((await conversation.projection())?.thread.title);
      expect(conversation.session().nameIsUserSet).toBeUndefined();
      // The thread worked in the session's own folder throughout: said once, as it was followed.
      expect(conversation.moves).toEqual([null]);
      expectKeptReadsTheSame(conversation);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'wakes a snooze on the approval the turn waits for, rings for it, and works on once answered',
    async () => {
      const conversation = await openConversation('tool_call_denied_write', 'default');
      await waitFor(
        'the first facts',
        () => conversation.facts.length,
        (count) => count > 0,
      );
      const sessionId = conversation.session().id;
      const snoozed = conversation.snoozer.snooze(
        'ws-sprocket',
        [sessionId],
        Date.now() + 24 * HOUR,
        { by: 'person' },
      );
      expect(snoozed.refused).toEqual([]);
      expect(snoozed.applied).toEqual([sessionId]);
      expect(conversation.attention()).toBe('snoozed');

      await conversation.send(conversation.text);
      // The person's send is their act, as Enter is in a terminal: the snooze ends.
      await waitFor('the send to wake it', conversation.attention, (now) => now !== 'snoozed');

      // Snoozed again while it works: the question still brings it back, before anything derives.
      conversation.snoozer.snooze('ws-sprocket', [sessionId], Date.now() + 24 * HOUR, {
        by: 'person',
      });
      await waitFor('the approval', conversation.attention, (now) => now === 'needs-attention');
      expect(conversation.ledger.get(sessionId)?.wakeCause).toBe('question');
      // Main's push is coalesced; the OS notification follows the derived attention.
      await waitFor(
        'the notification',
        () => conversation.notified,
        (rung) => rung.length > 0,
      );
      expect(conversation.notified).toEqual([sessionId]);

      // Snoozed at the question, then followed again (main restarted): the thread still asks the
      // same question, which is no new one, so the snooze holds.
      conversation.snoozer.snooze('ws-sprocket', [sessionId], Date.now() + 24 * HOUR, {
        by: 'person',
      });
      expect(conversation.attention()).toBe('snoozed');
      const read = conversation.facts.length;
      conversation.refollow();
      await waitFor(
        'the first reading of the new follower',
        () => conversation.facts.slice(read),
        (after) => after.some((facts) => facts.status === 'needs-attention'),
      );
      expect(conversation.attention()).toBe('snoozed');

      await conversation.decline();
      await waitFor('the turn to finish', conversation.attention, (now) => now === 'done');
      // The person's last act is the answer, after the message that started the turn.
      expect(conversation.facts.at(-1)?.lastPersonActAt).toBeGreaterThan(
        conversation.facts.find((read) => read.lastPersonActAt !== null)?.lastPersonActAt ?? 0,
      );
      expectKeptReadsTheSame(conversation);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'takes a conductor’s prompt through main’s follower, never as the person’s act',
    async () => {
      const conversation = await openConversation('simple', 'full-access');
      await waitFor(
        'the first facts',
        () => conversation.facts.length,
        (count) => count > 0,
      );
      // Answered once the host has taken it.
      await expect(conversation.prompt(conversation.text)).resolves.toBe(true);
      await waitFor('the turn to finish', conversation.attention, (now) => now === 'done');
      const projection = await conversation.projection();
      expect(projection?.messages.find((message) => message.role === 'user')).toMatchObject({
        text: conversation.text,
        creationSource: 'mcp',
      });
      expect(conversation.facts.at(-1)?.lastPersonActAt).toBeNull();
      // Its first message seeded the thread's title, as the composer's does.
      await waitFor(
        'the generated title',
        () => conversation.session().name,
        (name) => name === projection?.thread.title && name !== standInName(conversation.text),
      );
      expectKeptReadsTheSame(conversation);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'reads working while a background subagent outlives its run, until the agent’s wake turn ends',
    async () => {
      // The root run ends at once; the subagent it launched works on, and the agent takes a turn
      // on its result. Paced, so the subagent's work after the root run is long enough to read.
      const conversation = await openConversation(
        'claude_background_subagent_after_root',
        'full-access',
        25,
      );
      await waitFor(
        'the first facts',
        () => conversation.facts.length,
        (count) => count > 0,
      );
      await conversation.send(conversation.text);

      // The wake turn ends (the replay's wake turn sometimes fails against the recording; it has
      // ended all the same, and whatever ended it, the root run's end was no finish).
      const runs = await waitForAsync(
        'the wake turn to end',
        async () =>
          ((await conversation.projection())?.runs ?? []).map(
            (run) => `${run.ordinal}:${run.status}`,
          ),
        (now) => now.length >= 2 && now.every((run) => /:(completed|failed)$/.test(run)),
      );
      expect(runs[0]).toBe('1:completed');
      await waitFor('the turn to finish', conversation.attention, (now) => now === 'done');

      // Every state in which the root run had ended with its subagent still out reads working, as
      // main's follower reads it: the conversation was not finished then.
      const subagentOut = conversation.seen.filter((projection) => {
        const root = projection.runs.find((run) => run.ordinal === 1);
        return (
          root?.status === 'completed' &&
          !projection.runs.some((run) => run.ordinal > 1) &&
          projection.turnItems.some(
            (item) =>
              item.type === 'subagent' && item.runId === root.id && item.status === 'running',
          )
        );
      });
      for (const projection of subagentOut) {
        expect(conversationFacts(projection).status).toBe('working');
      }
      // Main read it working, and it ends finished, with nothing rung. (The replay can end the
      // subagent just before its root run: then the agent's wake turn is a turn of its own, as a
      // terminal's hooks read it too, and main may read ready between the two.)
      const statuses = conversation.facts.map((read) => read.status);
      expect(statuses).toContain('working');
      expect(statuses.at(-1)).toBe('ready');
      expect(conversation.notified).toEqual([]);
      expectKeptReadsTheSame(conversation);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'records a turn that failed on a usage limit, with the reset the harness’s CLI answers',
    async () => {
      const conversation = await openConversation('usage_limit', 'full-access');
      await waitFor(
        'the first facts',
        () => conversation.facts.length,
        (count) => count > 0,
      );
      await conversation.send(conversation.text);

      const sessionId = conversation.session().id;
      const limit = await waitFor(
        'the usage limit',
        () => conversation.usageLimits.state().sessions[sessionId],
        (now) => now?.resetsAt !== undefined,
      );
      expect(limit).toMatchObject({ signal: 'thread', window: 'five_hour' });
      // The thread carries no reset time (t3's fixture: the hub dropped it); the CLI's is kept.
      const failed = (await conversation.projection())?.turnItems.find(
        (item) => item.type === 'error',
      );
      expect(failed?.type === 'error' ? failed.failure.resetAt : 'none').toBeNull();
      expect(conversation.usageLimits.resetFor(sessionId)).toBe(limit?.resetsAt);
      expect(conversation.facts.filter((read) => read.limitStop !== null)).not.toEqual([]);
      expectKeptReadsTheSame(conversation);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'resumes the run a usage limit stopped once the CLI says the limit reset, as the person asked',
    async () => {
      const conversation = await openConversation('usage_limit', 'full-access');
      await waitFor(
        'the first facts',
        () => conversation.facts.length,
        (count) => count > 0,
      );
      await conversation.send(conversation.text);
      const sessionId = conversation.session().id;
      await waitFor(
        'the usage limit',
        () => conversation.usageLimits.state().sessions[sessionId],
        (now) => now?.resetsAt !== undefined,
      );
      const limited = conversation.facts.at(-1)?.limitStop?.runId;
      expect(limited).toBeDefined();
      expect(conversation.usageLimits.resumeAtReset(sessionId, true)).toEqual({ ok: true });

      // Before the reset nothing is sent.
      conversation.usageLimits.recheck();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect((await conversation.projection())?.runs).toHaveLength(1);

      // The reset comes, and the CLI no longer counts the window spent.
      conversation.answerUsage({
        available: true,
        checkedAt: Date.now(),
        windows: [{ id: 'five_hour', kind: 'session', usedPercent: 3 }],
      });
      conversation.passTime(3 * HOUR);
      conversation.usageLimits.recheck();

      // The run that stopped is resumed, as t3's Continue resumes it, and as the person's own.
      const resumed = await waitForAsync(
        'the resumed run',
        async () =>
          (await conversation.projection())?.runs.find(
            (run) => run.manualContinuationOfRunId === limited,
          ),
        (run) => run !== undefined,
      );
      const projection = await conversation.projection();
      const message = projection?.messages.find((each) => each.id === resumed?.userMessageId);
      expect(message).toMatchObject({
        role: 'user',
        createdBy: 'user',
        creationSource: 'web',
        notification: { summary: 'Resumed thread' },
      });
      expect(String(message?.id)).toBe(`resume-at-reset:${limited}`);
      // Sent once, and the limit is over.
      await waitFor(
        'the limit to end',
        () => conversation.usageLimits.state().sessions[sessionId],
        (now) => now === undefined,
      );
      expect(
        projection?.runs.filter((run) => run.manualContinuationOfRunId === limited),
      ).toHaveLength(1);
    },
    TEST_TIMEOUT_MS,
  );
});
