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
import type { HostPort, PortProvider } from '@consola/conversation-client/connection';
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

describe('a conversation from a window, through main, on the machine host', () => {
  it(
    'asks about the folder, answers the message, follows on after the host restarts, and stops at quit',
    async () => {
      const scope = await Effect.runPromise(Scope.make());
      try {
        const { loadReplay } = (await import(REPLAY_KIT)) as ReplayKit;
        const replay = await Effect.runPromise(loadReplay('simple').pipe(Scope.provide(scope)));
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
              args: [REPLAY_MACHINE, 'simple', 'full-access'],
              cwd: bin,
            },
          }),
          stateDir,
          socketPath,
          env: () => process.env,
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
            return handed as unknown as HostPort;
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
});
