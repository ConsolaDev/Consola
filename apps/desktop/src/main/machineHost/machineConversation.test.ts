import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, promises, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MessageChannel } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import {
  EnvironmentId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
} from '@consola/conversation';
import {
  Connectivity,
  ConnectionTransientError,
  EnvironmentSupervisor,
  HostConnectionTarget,
  MessagePortConnection,
  Wakeups,
} from '@consola/conversation-client/connection';
import type { PortProvider } from '@consola/conversation-client/connection';
import { startThreadTurn } from '@consola/conversation-client/operations';
import { followThread } from '@consola/conversation-client/state/thread';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';
import * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import { afterEach, describe, expect, it } from 'vitest';
import type { Harness } from '../../shared/harness';
import type { ConversationFolderAnswer } from '../../shared/machineConversation';
import type { Session, Workspace } from '../../shared/workspace';
import { ConversationService } from './ConversationService';
import type { ConversationWindow } from './ConversationService';
import { machineHostFolders } from './hostProgram';
import { MachineHostProcess } from './MachineHostProcess';
import { machineHostCalls } from './machineHostClient';
import { openRelay } from './relay';
import type { RelayPort } from './relay';

/**
 * A conversation from a window, end to end, as main runs it: the machine host started by main's
 * `MachineHostProcess` (over a replay of t3's `simple` fixture, `@consola/host`'s
 * `testing/replayMachine.ts`, its harness record's binary a fake `claude` of the test's own), its
 * sessions opened by main's `ConversationService` from main's records, and a port main relays to
 * the host's socket (`relay.ts`), on which a test window runs `@consola/conversation-client` as
 * the renderer will. The folder asks first; the person says yes; the message is answered; the host
 * is killed mid-conversation and started again, and the window's client follows the thread on from
 * its last sequence on a new port; Quit stops the host.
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
const ASSISTANT_TEXT = 'fixture simple ok';

/**
 * `@consola/host`'s replay kit, loaded as Vitest runs the test: its types reach the
 * orchestration's whole source, which the desktop's typecheck does not read
 * (`tsconfig.machine-tests.json`), so the test names only what it uses of it.
 */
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

/**
 * The renderer's conversation (`services/sessionConversation.ts`), loaded as Vitest runs the test:
 * its types reach the window's, which main's typecheck does not read, so the test names only what
 * it uses of it.
 */
const WINDOW_CONVERSATION = '../../renderer/services/sessionConversation';
/** How long each recorded frame waits, so the command runs for a while. */
const ROW_PACE_MS = 400;

interface CommandRef {
  readonly threadId: ThreadId;
  readonly itemId: string;
}
interface CommandItem {
  readonly id: string;
  readonly type: string;
  readonly status: string;
  readonly output?: string;
}
type CommandOutputUpdate =
  | {
      readonly view: { readonly running: boolean; readonly output: { readonly text: string } };
    }
  | { readonly error: string };
interface WindowConversationView {
  readonly access: { readonly kind: string };
  readonly threadModel: { readonly instanceId: string } | null;
  readonly conversation: {
    readonly stream: {
      readonly projection: {
        readonly turnItems: readonly CommandItem[];
        readonly runs: ReadonlyArray<{ readonly status: string }>;
      } | null;
    };
  } | null;
  readonly itemSource: {
    readonly item: (ref: CommandRef) => Promise<CommandItem | null>;
    readonly image: (ref: CommandRef, image: { readonly kind: 'viewed' }) => Promise<unknown>;
    readonly commandOutput?: (
      ref: CommandRef,
      onChange: (update: CommandOutputUpdate) => void,
    ) => () => void;
  };
}
interface WindowConversation {
  readonly view: () => WindowConversationView;
  readonly subscribe: (onChange: () => void) => () => void;
  readonly runCommand: (command: unknown) => Promise<unknown>;
  readonly answerFolder: (answer: ConversationFolderAnswer) => Promise<void>;
  readonly close: () => void;
}
interface WindowConversationModule {
  readonly CLOSED_WORDS: string;
  readonly openSessionConversation: (
    session: Pick<Session, 'id' | 'claudeSessionId'>,
    ports: {
      readonly openPort: () => Promise<unknown>;
      readonly answerFolder: (
        sessionId: string,
        answer: ConversationFolderAnswer,
      ) => Promise<unknown>;
      readonly appDocumentAddress: () => Promise<undefined>;
    },
  ) => WindowConversation;
}

const commandOf = (view: WindowConversationView): CommandItem | undefined =>
  view.conversation?.stream.projection?.turnItems.find((item) => item.type === 'command_execution');

/** Waits until the conversation's view is what `ready` asks for. */
const until = (
  conversation: WindowConversation,
  ready: (view: WindowConversationView) => boolean,
): Promise<WindowConversationView> =>
  new Promise((resolve) => {
    let stop: () => void = () => {};
    const settle = () => {
      if (!ready(conversation.view())) return;
      stop();
      resolve(conversation.view());
    };
    stop = conversation.subscribe(settle);
    settle();
  });

const made: string[] = [];
const hosts: MachineHostProcess[] = [];
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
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

/** What the client asked on each port it was handed: its thread subscriptions. */
type Subscription = { port: number; afterSequence: number | undefined };

/**
 * The machine host over a replay of `fixture`, started and opened as main does, with the one
 * session of a test workspace, and a test window that takes the ports main hands it.
 */
const startSprocket = async (
  scope: Scope.Scope,
  fixture: string,
  env: Readonly<Record<string, string>> = {},
) => {
  const { loadReplay } = (await import(REPLAY_KIT)) as ReplayKit;
  const replay = await Effect.runPromise(loadReplay(fixture).pipe(Scope.provide(scope)));
  const bin = folder('consola-mc-bin-');
  const harness: Harness = {
    id: 'sprocket',
    driverId: 'claude',
    name: 'Sprocket',
    accentColor: '#000',
    enabled: true,
    archived: false,
    isBuiltIn: false,
    binaryPath: fakeClaude(bin),
    configDir: join(folder('consola-mc-config-'), '.claude-sprocket'),
    extraArgs: [],
    createdAt: 1,
    updatedAt: 1,
  };
  const session: Session = {
    id: 'session-sprocket',
    name: 'New Session',
    workspaceId: 'ws-sprocket',
    instanceId: 'workspace-ws-sprocket-session-sprocket',
    claudeSessionId: 'session-sprocket-desktop',
    hasStarted: false,
    onMachineHost: true,
    harnessId: 'sprocket',
    scopeId: 'scope-1',
    cwd: replay.cwd,
    kind: 'interactive',
    createdAt: 1,
    lastActiveAt: 1,
  };
  const workspace: Workspace = {
    id: 'ws-sprocket',
    name: 'sprocket',
    defaultHarnessId: 'sprocket',
    scopes: [
      {
        id: 'scope-1',
        name: 'catalog-portal',
        path: replay.cwd,
        isGitRepo: true,
        createdAt: 1,
      },
    ],
    groups: [],
    labels: [],
    actions: [],
    sectionDefaults: {},
    sessions: [session],
    createdAt: 1,
    updatedAt: 1,
  };

  const { stateDir, socketPath } = machineHostFolders({
    userData: folder('consola-mc-profile-'),
    tmpdir: tmpdir(),
    uid: process.getuid?.() ?? 0,
  });
  const host = new MachineHostProcess({
    program: () => ({
      program: {
        command: process.execPath,
        args: [REPLAY_MACHINE, fixture, 'full-access'],
        cwd: bin,
      },
    }),
    stateDir,
    socketPath,
    env: () => ({ ...process.env, ...env }),
    log: () => undefined,
    restartDelaysMs: [100],
  });
  hosts.push(host);
  const answers = new Map<string, ConversationFolderAnswer>();
  const service = new ConversationService({
    host,
    calls: machineHostCalls,
    locate: (id) => (id === session.id ? { workspace, session } : undefined),
    harness: (id) => (id === harness.id ? harness : undefined),
    answers: {
      get: (path) => answers.get(path),
      set: (path, answer) => answers.set(path, answer),
    },
    realpath: (path) => promises.realpath(path),
    prepareFolder: async () => undefined,
    channel: () => {
      const { port1, port2 } = new MessageChannel();
      return { local: relayPortOf(port1), remote: port2 };
    },
    relay: openRelay,
    log: () => undefined,
  });
  host.onExit(() => service.hostEnded());
  host.start();

  // The test window: it holds the session's workspace, and takes the ports main hands it.
  const delivered = new Map<string, MessagePort>();
  const window: ConversationWindow = {
    id: 1,
    workspaceId: () => workspace.id,
    deliver: (requestId, port) => delivered.set(requestId, port as MessagePort),
  };
  return { replay, session, host, service, window, delivered, socketPath };
};

describe('a conversation from a window, through main, on the machine host', () => {
  it(
    'asks about the folder, answers the message, follows on after the host restarts, and stops at quit',
    async () => {
      const scope = await Effect.runPromise(Scope.make());
      try {
        const { replay, session, host, service, window, delivered, socketPath } =
          await startSprocket(scope, 'simple');

        // The fixture's folder is one no CLI trusts: the first open asks, and the person says yes.
        const first = await service.openPort(window, session.id, randomUUID());
        expect(first).toEqual({
          status: 'question',
          question: {
            cwd: await promises.realpath(replay.cwd),
            harnessId: 'sprocket',
            loads: expect.any(Array),
          },
        });
        expect(delivered.size).toBe(0);
        await expect(service.answerFolder(window, session.id, 'yes')).resolves.toEqual({
          status: 'answered',
        });

        // The window's provider: a port per attempt, from main, as the renderer's bridge asks.
        let portsOpened = 0;
        const subscriptions: Subscription[] = [];
        const port: PortProvider = Effect.tryPromise({
          try: async () => {
            const requestId = randomUUID();
            const answer = await service.openPort(window, session.id, requestId);
            if (answer.status !== 'port') throw new Error(JSON.stringify(answer));
            const handed = delivered.get(requestId) as MessagePort;
            portsOpened += 1;
            const number = portsOpened;
            const post = handed.postMessage.bind(handed);
            handed.postMessage = (frame: unknown) => {
              const request =
                typeof frame === 'string'
                  ? (JSON.parse(frame) as Record<string, unknown>)
                  : undefined;
              if (
                request?._tag === 'Request' &&
                request.tag === ORCHESTRATION_V2_WS_METHODS.subscribeThread
              ) {
                const payload = request.payload as { afterSequence?: number } | undefined;
                subscriptions.push({ port: number, afterSequence: payload?.afterSequence });
              }
              post(frame);
            };
            return handed;
          },
          catch: (error) =>
            new ConnectionTransientError({ reason: 'network', detail: String(error) }),
        });
        const client = EnvironmentSupervisor.layer(
          new HostConnectionTarget({
            environmentId: EnvironmentId.make(session.claudeSessionId),
            label: "Sprocket's Mac",
            local: true,
          }),
        ).pipe(
          Layer.provide(MessagePortConnection.layer({ port })),
          Layer.provide(Layer.mergeAll(Connectivity.layerUnknown, Wakeups.layerNone)),
        );

        await Effect.runPromise(
          Effect.gen(function* () {
            const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
            const threadId = ThreadId.make(session.claudeSessionId);
            const thread = yield* followThread(threadId);
            yield* SubscriptionRef.changes(supervisor.state).pipe(
              Stream.filter((state) => state.phase === 'connected'),
              Stream.runHead,
            );
            yield* thread.live;
            const opened = yield* SubscriptionRef.get(thread.state);
            const instanceId = opened.stream.projection?.thread.modelSelection.instanceId;
            // The session runs on the instance that loads the folder: the person said yes.
            expect(instanceId).toBe('harness-sprocket');

            yield* startThreadTurn({
              threadId,
              message: {
                messageId: MessageId.make(`message:${threadId}:1`),
                role: 'user',
                text: replay.text,
                attachments: [],
              },
              modelSelection: { ...replay.variant.modelSelection, instanceId: instanceId as never },
              titleSeed: replay.text,
            });
            const answered = yield* thread.projections.pipe(
              Stream.filter(
                (projection) =>
                  projection.runs.some((run) => run.status === 'completed') &&
                  projection.turnItems.some(
                    (item) =>
                      item.type === 'assistant_message' && item.text.includes(ASSISTANT_TEXT),
                  ),
              ),
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            );
            expect(answered.turnItems.filter((item) => item.type === 'user_message')).toHaveLength(
              1,
            );
            const before = yield* SubscriptionRef.get(thread.state);
            expect(portsOpened).toBe(1);

            // The host dies; main starts it again, and the window's client asks for a new port.
            // The state as the new port subscribes holds every item the first port delivered.
            const resuming = yield* SubscriptionRef.changes(thread.state).pipe(
              Stream.filter((state) => state.status === 'synchronizing'),
              Stream.runHead,
              Effect.map(Option.getOrThrow),
              Effect.forkChild,
            );
            const crashed = host.pid as number;
            process.kill(crashed, 'SIGKILL');
            const resumedAt = (yield* Fiber.join(resuming)).stream.sequence;
            expect(resumedAt).toBeGreaterThanOrEqual(before.stream.sequence);
            const resumed = yield* SubscriptionRef.changes(thread.state).pipe(
              Stream.filter(
                (state) =>
                  state.status === 'live' && state.synchronizations > before.synchronizations,
              ),
              Stream.runHead,
              Effect.map(Option.getOrThrow),
            );
            expect(host.pid).not.toBe(crashed);
            expect(portsOpened).toBe(2);
            // The new port's subscription went on after the last sequence the first one applied,
            // and the conversation is all there: read back from the host's record.
            expect(subscriptions).toEqual([
              { port: 1, afterSequence: undefined },
              { port: 2, afterSequence: resumedAt },
            ]);
            const conversation = (resumed.stream.projection?.turnItems ?? []).flatMap((item) =>
              item.type === 'user_message' || item.type === 'assistant_message' ? [item.type] : [],
            );
            expect(conversation).toEqual(['user_message', 'assistant_message']);
          }).pipe(
            Effect.provide(client),
            Effect.provide(SecureRandom.layerWebCrypto),
            Effect.scoped,
          ),
        );

        // Quit: the host stops, and takes its socket with it.
        const pid = host.pid as number;
        await host.stop();
        expect(() => process.kill(pid, 0)).toThrow();
        expect(existsSync(socketPath)).toBe(false);
      } finally {
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "reads an opened row over the window's own conversation, and no more once it is let go",
    async () => {
      const scope = await Effect.runPromise(Scope.make());
      const opened: WindowConversation[] = [];
      try {
        const { openSessionConversation, CLOSED_WORDS } = (await import(
          WINDOW_CONVERSATION
        )) as WindowConversationModule;
        const { replay, session, service, window, delivered } = await startSprocket(
          scope,
          'command_output_streaming',
          { CONSOLA_TEST_REPLAY_PACE_MS: String(ROW_PACE_MS) },
        );
        const open = () => {
          const conversation = openSessionConversation(session, {
            openPort: async () => {
              const requestId = randomUUID();
              const answer = await service.openPort(window, session.id, requestId);
              return answer.status === 'port'
                ? { status: 'port', port: delivered.get(requestId) as MessagePort }
                : answer;
            },
            answerFolder: (sessionId, answer) => service.answerFolder(window, sessionId, answer),
            appDocumentAddress: async () => undefined,
          });
          opened.push(conversation);
          return conversation;
        };

        const conversation = open();
        // Before the host's config has come, a row waits for its command to end.
        expect(conversation.view().itemSource.commandOutput).toBeUndefined();
        await until(conversation, (view) => view.access.kind === 'question');
        await conversation.answerFolder('yes');
        // The host's config says it streams a command's output, so its rows follow it.
        const { threadModel } = await until(
          conversation,
          (view) => view.itemSource.commandOutput !== undefined && view.threadModel !== null,
        );
        const threadId = ThreadId.make(session.claudeSessionId);
        await conversation.runCommand({
          type: 'send-message',
          input: {
            threadId,
            message: {
              messageId: MessageId.make(`message:${threadId}:1`),
              role: 'user',
              text: replay.text,
              attachments: [],
            },
            modelSelection: {
              ...replay.variant.modelSelection,
              instanceId: threadModel?.instanceId,
            },
          },
        });
        const running = await until(conversation, (view) => commandOf(view)?.status === 'running');
        const item = commandOf(running);
        if (item === undefined) throw new Error('The turn ran no command.');
        const ref = { threadId, itemId: item.id };

        // Followed while it runs, and let go: the follow ends, and nothing is read any more.
        const told: CommandOutputUpdate[] = [];
        const source = conversation.view().itemSource;
        const hearsOutput = new Promise<void>((resolve) => {
          source.commandOutput?.(ref, (update) => {
            told.push(update);
            resolve();
          });
        });
        await hearsOutput;
        expect(told[0]).toMatchObject({ view: { running: true } });
        conversation.close();
        const toldByThen = told.filter((update) => 'view' in update).length;
        await expect(source.item(ref)).rejects.toHaveProperty('message', CLOSED_WORDS);
        await expect(source.image(ref, { kind: 'viewed' })).rejects.toHaveProperty(
          'message',
          CLOSED_WORDS,
        );
        const refused = await new Promise<CommandOutputUpdate>((resolve) => {
          source.commandOutput?.(ref, resolve);
        });
        expect(refused).toHaveProperty('error');

        // The host's own turn ran on: the conversation opened again follows it to its end.
        const again = open();
        await until(again, (view) => view.itemSource.commandOutput !== undefined);
        await until(again, (view) => commandOf(view) !== undefined);
        const last = await new Promise<CommandOutputUpdate>((resolve) => {
          again.view().itemSource.commandOutput?.(ref, (update) => {
            if ('error' in update || !update.view.running) resolve(update);
          });
        });
        expect(last).toMatchObject({ view: { running: false } });
        expect('view' in last ? last.view.output.text : '').toContain('progress 100%');
        expect(told.filter((update) => 'view' in update)).toHaveLength(toldByThen);

        // The thread's own copy leaves the output out; the item read whole holds it.
        const ended = await until(again, (view) => commandOf(view)?.status === 'completed');
        expect(commandOf(ended)?.output).toBeUndefined();
        const whole = await again.view().itemSource.item(ref);
        expect(whole).toMatchObject({ id: ref.itemId });
        expect(whole?.output).toContain('progress 100%');
        await until(again, (view) =>
          (view.conversation?.stream.projection?.runs ?? []).some(
            (run) => run.status === 'completed',
          ),
        );
      } finally {
        for (const conversation of opened) conversation.close();
        await Effect.runPromise(Scope.close(scope, Exit.void));
      }
    },
    TEST_TIMEOUT_MS,
  );
});
