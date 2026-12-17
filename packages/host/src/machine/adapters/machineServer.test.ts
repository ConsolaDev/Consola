// @effect-diagnostics nodeBuiltinImport:off - It starts the machine host with node and talks to it over its Unix socket.
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CommandId,
  MessageId,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
} from '@consola/conversation';
import { WS_METHODS } from '@consola/orchestration/serverWire.ts';
import { readMachineRefusal } from '@consola/runner-protocol';
import type {
  ModelSelection,
  OrchestrationV2Command,
  OrchestrationV2ThreadProjection,
} from '@consola/conversation';
import { ATTACHMENT_READ_WS_METHODS } from '@consola/conversation/attachmentRead';
import { ATTACHMENT_UPLOAD_WS_METHODS } from '@consola/conversation/attachmentUpload';
import { RUNNING_WS_METHODS } from '@consola/conversation/running';
import type { RunningServer } from '@consola/conversation/running';
import { SIDE_CHATS_WS_METHODS } from '@consola/conversation/sideChats';
import { TURN_ITEM_IMAGE_WS_METHODS } from '@consola/conversation/turnItemImage';
import { mcpAppDocumentResponse } from '@consola/conversation/mcpApp';
import { mcpAppFromToolItem } from '@consola/harness-core/shared/toolOutput';
import { resolveAttachmentPathById } from '@consola/orchestration/attachmentStore.ts';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import { afterEach, describe, expect, it, onTestFinished } from 'vite-plus/test';
import NodeWebSocket from 'ws';
import type { SessionSpec } from '../../core/sessionSpec.ts';
import { isolateMachine, readCalls, writeFakeClis } from '../../testing/machine.ts';
import { loadReplay, replayTitleOn, sendMessage, statuses } from '../../testing/replay.ts';
import {
  connectMachineSession,
  connectMachineItemImages,
  connectMachineSideChats,
  connectMachineReads,
  connectMachineRunning,
  connectMachineUploads,
  machineSocketUrl,
} from '../../testing/hostClient.ts';
import type { HostClient } from '../../testing/hostClient.ts';
import { MCP_APP_REPLAY_FIXTURE } from '../../testing/mcpAppReplay.ts';
import { ARTIFACT_APP_HTML, CHANGES_APP_HTML } from '../../core/consolaAppDocuments.ts';
import { APP_DOCUMENTS_SEGMENT, MACHINE_SESSIONS_PATH } from '../core/requests.ts';
import { sessionClosedReason } from './machineServer.ts';

/**
 * The machine host end to end, as desktop main will drive it (CON-205): started with node over a
 * replay of t3's `simple` fixture (`testing/replayMachine.ts`), on a Unix socket in a state folder
 * of the test's own; two sessions on two harness instances, each made from a harness record with
 * a binary and a config folder of its own; a message to each; a restart; both conversations read
 * back from the record on disk.
 */
const machine = isolateMachine();

const REPLAY_MACHINE = join(import.meta.dirname, '..', '..', 'testing', 'replayMachine.ts');
const TEST_TIMEOUT_MS = 240_000;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

/** A state folder whose t3 settings turn update checks off: the host asks no one online. */
const offlineState = (): string => {
  const stateDir = folder('mh-state-');
  mkdirSync(join(stateDir, 'userdata'));
  writeFileSync(
    join(stateDir, 'userdata', 'settings.json'),
    JSON.stringify({ enableProviderUpdateChecks: false }),
  );
  return stateDir;
};

type Started = { readonly child: ChildProcess; readonly stderr: () => string };

/** Starts the machine host and waits for its ready line, which names the socket. */
const startMachine = (
  stateDir: string,
  socketPath: string,
  fixture = 'simple',
  env: Record<string, string> = {},
) =>
  new Promise<Started>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [REPLAY_MACHINE, fixture, 'full-access', '--state-dir', stateDir, '--socket', socketPath],
      { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (!stdout.includes('\n')) return;
      expect(JSON.parse(stdout.split('\n')[0] ?? '')).toEqual({
        type: 'ready',
        socket: socketPath,
      });
      resolve({ child, stderr: () => stderr });
    });
    // Once its output has ended too, so what it said is all there.
    child.once('close', (code) => reject(new Error(`exited ${code}: ${stderr}`)));
  });

const stopMachine = ({ child }: Started) =>
  new Promise<number | null>((resolve) => {
    child.removeAllListeners('close');
    child.once('close', (code) => resolve(code));
    child.kill('SIGTERM');
  });

/** One of the machine host's own calls, over its socket. */
const call = (socketPath: string, method: string, path: string, body?: unknown) =>
  new Promise<{ readonly status: number; readonly json: unknown }>((resolve, reject) => {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const req = request(
      {
        socketPath,
        path,
        method,
        headers: text === undefined ? {} : { 'content-type': 'application/json' },
      },
      (response) => {
        let answer = '';
        response.on('data', (chunk: Buffer) => {
          answer += chunk.toString();
        });
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            json: answer === '' ? null : (JSON.parse(answer) as unknown),
          }),
        );
      },
    );
    req.once('error', reject);
    req.end(text);
  });

/** One of the machine host's own calls, read as it came: its status, its headers and its text. */
const fetchRaw = (socketPath: string, method: string, path: string) =>
  new Promise<{
    readonly status: number;
    readonly headers: Record<string, string | string[] | undefined>;
    readonly text: string;
  }>((resolve, reject) => {
    const req = request({ socketPath, path, method }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () =>
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          text: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.once('error', reject);
    req.end();
  });

/** A `POST` whose body is sent in chunks, with no length: `chunks` of 1 KiB each. */
const postChunked = (socketPath: string, path: string, chunks: number) =>
  new Promise<number>((resolve, reject) => {
    const req = request({ socketPath, path, method: 'POST' }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode ?? 0));
    });
    req.once('error', reject);
    const chunk = 'x'.repeat(1024);
    const write = (left: number) => {
      if (left === 0) {
        req.end();
        return;
      }
      if (req.write(chunk)) write(left - 1);
      else req.once('drain', () => write(left - 1));
    };
    write(chunks);
  });

/** The thread's projection, as the first item of a fresh subscription carries it. */
const projectionOf = (client: HostClient, sessionId: string) =>
  client.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
    threadId: ThreadId.make(sessionId),
  }).pipe(
    Stream.filter((item) => item.kind === 'snapshot'),
    Stream.runHead,
    Effect.map((head) => {
      if (Option.isNone(head) || head.value.kind !== 'snapshot') throw new Error('no snapshot');
      return head.value.projection;
    }),
  );

/** What a conversation says: its messages, in order. */
const conversationOf = (projection: OrchestrationV2ThreadProjection) =>
  projection.turnItems.flatMap((item) =>
    item.type === 'user_message' || item.type === 'assistant_message'
      ? [{ type: item.type, text: item.text }]
      : [],
  );

const withSession = <A, E>(
  socketPath: string,
  sessionId: string,
  use: (client: HostClient) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.scoped(
      connectMachineSession(socketPath, sessionId).pipe(
        Effect.flatMap(use),
        Effect.timeout(Duration.seconds(90)),
      ),
    ),
  );

/**
 * Sends one of the fixture's messages (the first, unless `order` says) on the session's instance
 * and waits until `order` runs have completed.
 */
const converse = (
  socketPath: string,
  spec: SessionSpec,
  text: string,
  modelSelection: ModelSelection,
  order = 1,
) =>
  withSession(socketPath, spec.sessionId, (client) =>
    Effect.gen(function* () {
      yield* client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
        sendMessage(spec, text, modelSelection, order),
      );
      for (;;) {
        const projection = yield* projectionOf(client, spec.sessionId);
        const done = statuses(projection).filter((status) => status === 'completed');
        if (done.length >= order) return projection;
        yield* Effect.sleep(Duration.millis(100));
      }
    }),
  );

/** A socket opened on a session as main opens one, and how it closed once it does. */
const openRawSocket = (socketPath: string, sessionId: string) =>
  new Promise<{ readonly closed: Promise<{ readonly code: number; readonly reason: string }> }>(
    (resolve, reject) => {
      const socket = new NodeWebSocket(machineSocketUrl(socketPath, sessionId));
      const closed = new Promise<{ readonly code: number; readonly reason: string }>((done) => {
        socket.once('close', (code, reason) => done({ code, reason: reason.toString() }));
      });
      socket.once('open', () => resolve({ closed }));
      socket.once('error', reject);
    },
  );

describe('the machine host', () => {
  it(
    'opens two sessions on two harness instances, answers each, and reads both conversations back after a restart',
    async () => {
      // The fixture's workspace lives as long as the test does.
      const scope = await Effect.runPromise(Scope.make());
      onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
      const replay = await Effect.runPromise(loadReplay('simple').pipe(Scope.provide(scope)));
      const model = replay.variant.modelSelection.model;
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      // Each harness record pins a binary and a config folder of its own.
      const own = folder('mh-clis-');
      const records = new Map<string, string>();
      const harnesses = ['personal', 'work'].map((id) => {
        const bin = join(own, id);
        mkdirSync(bin);
        const record = join(own, `${id}.tsv`);
        writeFileSync(record, '');
        records.set(id, record);
        writeFakeClis(bin, record, ['claude']);
        return {
          id,
          driverId: 'claude',
          binaryPath: join(bin, 'claude'),
          configDir: join(machine.home(), `.claude-${id}`),
          extraArgs: [],
        };
      });
      const sessions = harnesses.map((harness) => ({
        spec: { sessionId: `session-sprocket-${harness.id}`, harness: 'claude', cwd: replay.cwd },
        // The fixture's folder is one no CLI trusts: the person said yes to it.
        open: {
          sessionId: `session-sprocket-${harness.id}`,
          cwd: replay.cwd,
          harness,
          model,
          folderAnswer: 'yes',
        },
        modelSelection: { instanceId: `harness-${harness.id}`, model } as ModelSelection,
      })) satisfies ReadonlyArray<{ spec: SessionSpec }>;

      const first = await startMachine(stateDir, socketPath);
      expect(lstatSync(socketPath).mode & 0o777).toBe(0o600);
      for (const session of sessions) {
        const opened = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, session.open);
        expect(opened).toMatchObject({
          status: 201,
          json: {
            sessionId: session.spec.sessionId,
            instanceId: session.modelSelection.instanceId,
          },
        });
      }
      // Opening an open session again answers it as it is.
      const again = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, sessions[0]?.open);
      expect(again.status).toBe(201);
      const listed = await call(socketPath, 'GET', MACHINE_SESSIONS_PATH);
      expect(listed.json).toEqual({
        sessions: sessions.map((session) => ({
          sessionId: session.spec.sessionId,
          harnessId: session.open.harness.id,
          instanceId: session.modelSelection.instanceId,
          cwd: replay.cwd,
        })),
      });

      const answered: unknown[] = [];
      for (const session of sessions) {
        const projection = await converse(
          socketPath,
          session.spec,
          replay.text,
          session.modelSelection,
        );
        expect(projection.thread.modelSelection.instanceId).toBe(session.modelSelection.instanceId);
        const conversation = conversationOf(projection);
        expect(conversation.map((message) => message.type)).toEqual([
          'user_message',
          'assistant_message',
        ]);
        expect(conversation[1]?.text).toContain('fixture simple ok');
        answered.push(conversation);
      }
      // Both sessions share the fixture's folder, and with it t3's project and its title model:
      // each thread is titled on its own instance all the same (the orchestration's
      // `ThreadTitleModel`), which is asked once, for that thread alone. Each instance names
      // itself and counts its asks in the titles it gives (`replayTitleOn`).
      for (const session of sessions) {
        const title = await withSession(socketPath, session.spec.sessionId, (client) =>
          Effect.gen(function* () {
            for (;;) {
              const { thread } = yield* projectionOf(client, session.spec.sessionId);
              // `New thread`, then the first message's seed, then the generated title.
              if (thread.title !== 'New thread' && thread.title !== replay.text.trim()) {
                return thread.title;
              }
              yield* Effect.sleep(Duration.millis(100));
            }
          }),
        );
        expect(title).toBe(replayTitleOn(session.modelSelection.instanceId, 1));
      }
      expect(await stopMachine(first)).toBe(0);
      expect(existsSync(socketPath)).toBe(false);

      // Restarted over the same state folder: nothing is open until main opens it again, and then
      // each session's conversation is there, from the record on disk.
      // No replay this time: the production composition, its CLIs the records' fakes.
      const second = await startMachine(stateDir, socketPath, 'none');
      expect((await call(socketPath, 'GET', MACHINE_SESSIONS_PATH)).json).toEqual({ sessions: [] });
      for (const [index, session] of sessions.entries()) {
        expect((await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, session.open)).status).toBe(
          201,
        );
        const projection = await withSession(socketPath, session.spec.sessionId, (client) =>
          projectionOf(client, session.spec.sessionId),
        );
        expect(statuses(projection)).toEqual(['completed']);
        expect(conversationOf(projection)).toEqual(answered[index]);
      }

      // Closing one leaves the other open; a session that is not open is a 404.
      const closing = sessions[0]?.spec.sessionId ?? '';
      expect((await call(socketPath, 'DELETE', `${MACHINE_SESSIONS_PATH}/${closing}`)).status).toBe(
        204,
      );
      expect((await call(socketPath, 'DELETE', `${MACHINE_SESSIONS_PATH}/${closing}`)).status).toBe(
        404,
      );
      expect((await call(socketPath, 'GET', MACHINE_SESSIONS_PATH)).json).toEqual({
        sessions: [
          {
            sessionId: sessions[1]?.spec.sessionId,
            harnessId: 'work',
            instanceId: 'harness-work',
            cwd: replay.cwd,
          },
        ],
      });
      expect(await stopMachine(second)).toBe(0);

      // Each record's own binary ran with that record's config folder, and no other's; nothing ran
      // from the PATH, not even the `codex` Codex's installation service probes, which the host
      // builds only when something needs it (`layerLazy`).
      for (const harness of harnesses) {
        const calls = readCalls(records.get(harness.id) ?? '');
        expect(calls.length).toBeGreaterThan(0);
        for (const cli of calls) {
          expect(cli).toMatchObject({ home: machine.home(), claudeConfigDir: harness.configDir });
        }
      }
      expect(machine.calls()).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'resumes a session after a restart: a turn runs on, the CLI resuming its conversation; a reopen on another harness or folder is refused; closing it closes its sockets',
    async () => {
      const scope = await Effect.runPromise(Scope.make());
      onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
      // Recorded as one CLI's two turns with a restart between them: the second `query.open`
      // resumes the first one's conversation (`resume`), which the replay checks it is sent.
      const replay = await Effect.runPromise(
        loadReplay('multi_turn_restart').pipe(Scope.provide(scope)),
      );
      const model = replay.variant.modelSelection.model;
      const [first, second] = replay.messages;
      if (first === undefined || second === undefined) throw new Error('two messages expected');
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      const record = join(own, 'personal.tsv');
      writeFileSync(record, '');
      writeFakeClis(own, record, ['claude']);
      const harness = {
        id: 'personal',
        driverId: 'claude',
        binaryPath: join(own, 'claude'),
        configDir: join(machine.home(), '.claude-personal'),
        extraArgs: [],
      };
      const sessionId = 'session-sprocket-resume';
      const spec: SessionSpec = { sessionId, harness: 'claude', cwd: replay.cwd };
      const open = { sessionId, cwd: replay.cwd, harness, model, folderAnswer: 'yes' };
      const modelSelection = { instanceId: 'harness-personal', model } as ModelSelection;

      // The first CLI process: the first turn. Exit 0 says the replay played all of its part.
      const before = await startMachine(stateDir, socketPath, 'multi_turn_restart:1');
      expect((await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, open)).status).toBe(201);
      await converse(socketPath, spec, first, modelSelection);
      expect(await stopMachine(before)).toBe(0);

      // After the restart: the record holds the thread on `harness-personal` in the fixture's
      // folder, so another harness or another folder is refused, as for an open session.
      const after = await startMachine(stateDir, socketPath, 'multi_turn_restart:2');
      const otherHarness = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        ...open,
        harness: { ...harness, id: 'work' },
      });
      expect(otherHarness.status).toBe(409);
      expect(JSON.stringify(otherHarness.json)).toMatch(/recorded on harness-personal/);
      const otherFolder = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        ...open,
        cwd: folder('mh-elsewhere-'),
      });
      expect(otherFolder.status).toBe(409);
      expect(JSON.stringify(otherFolder.json)).toMatch(/is recorded in .*, not in /);
      expect((await call(socketPath, 'GET', MACHINE_SESSIONS_PATH)).json).toEqual({ sessions: [] });

      // Opened as recorded, the second message runs a turn: t3 resumes the CLI's conversation
      // from the record (the replay's second `query.open`, with `resume`).
      expect((await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, open)).status).toBe(201);
      const projection = await converse(socketPath, spec, second, modelSelection, 2);
      expect(statuses(projection)).toEqual(['completed', 'completed']);
      const conversation = conversationOf(projection);
      expect(conversation.map((message) => message.type)).toEqual([
        'user_message',
        'assistant_message',
        'user_message',
        'assistant_message',
      ]);
      expect(conversation[1]?.text).toContain('first fixture turn complete');
      expect(conversation[3]?.text).toContain('second fixture turn complete');

      // A socket open on the session when main closes it is closed with it (`4401`), and a new
      // one is refused.
      const socket = await openRawSocket(socketPath, sessionId);
      expect(
        (await call(socketPath, 'DELETE', `${MACHINE_SESSIONS_PATH}/${sessionId}`)).status,
      ).toBe(204);
      expect(await socket.closed).toEqual({ code: 4401, reason: sessionClosedReason(sessionId) });
      const refused = await openRawSocket(socketPath, sessionId);
      expect(await refused.closed).toEqual({
        code: 4401,
        reason: `No session ${sessionId} is open.`,
      });
      expect(await stopMachine(after)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "keeps the folder-trust rule: a no runs on an instance that loads nothing from the folder; no answer where the CLI does not trust the folder is a question; the CLI's trust needs none",
    async () => {
      const scope = await Effect.runPromise(Scope.make());
      onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
      const replay = await Effect.runPromise(loadReplay('simple').pipe(Scope.provide(scope)));
      const model = replay.variant.modelSelection.model;
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      const record = join(own, 'personal.tsv');
      writeFileSync(record, '');
      writeFakeClis(own, record, ['claude']);
      const configDir = join(machine.home(), '.claude-personal');
      mkdirSync(configDir, { recursive: true });
      const harness = {
        id: 'personal',
        driverId: 'claude',
        binaryPath: join(own, 'claude'),
        configDir,
        extraArgs: [],
      };
      const sessionId = 'session-sprocket-no';
      const spec: SessionSpec = { sessionId, harness: 'claude', cwd: replay.cwd };
      const no = { sessionId, cwd: replay.cwd, harness, model, folderAnswer: 'no' };
      const modelSelection = { instanceId: 'nofolder-personal', model } as ModelSelection;

      // The person said no: the session runs on the record's instance that loads Claude Code's
      // user settings alone, and a turn there runs (the turn's options are harness-claude's to
      // test: `settingSources: ["user"]` reaches the SDK).
      const first = await startMachine(stateDir, socketPath);
      expect(await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, no)).toMatchObject({
        status: 201,
        json: { sessionId, harnessId: 'personal', instanceId: 'nofolder-personal' },
      });
      const settings = JSON.parse(
        readFileSync(join(stateDir, 'userdata', 'settings.json'), 'utf8'),
      ) as { providerInstances: Record<string, { config: Record<string, unknown> }> };
      expect(settings.providerInstances['nofolder-personal']?.config).toMatchObject({
        binaryPath: harness.binaryPath,
        homePath: configDir,
        settingSources: ['user'],
      });
      expect(settings.providerInstances['harness-personal']).toBeUndefined();
      // A session of the same record the person answered yes for, before their no, keeps the
      // record's instance that loads the folder registered beside it (and in the model picker,
      // under the same name). Each instance plays the fixture through once.
      const before = {
        sessionId: 'session-sprocket-before',
        cwd: replay.cwd,
        harness,
        model,
        folderAnswer: 'yes',
      };
      expect(await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, before)).toMatchObject({
        status: 201,
        json: { instanceId: 'harness-personal' },
      });
      const onFolder = { instanceId: 'harness-personal', model } as ModelSelection;
      const answeredYes = await converse(
        socketPath,
        { ...spec, sessionId: before.sessionId },
        replay.text,
        onFolder,
      );
      expect(answeredYes.thread.modelSelection.instanceId).toBe('harness-personal');
      // The no's own socket may not move its thread there: a message or a model naming that
      // instance is refused, in words, before t3 would take it as a provider switch.
      const moved = await withSession(socketPath, sessionId, (client) =>
        Effect.gen(function* () {
          const dispatch = client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand];
          const message = yield* dispatch(sendMessage(spec, replay.text, onFolder)).pipe(
            Effect.flip,
          );
          const selection = yield* dispatch({
            type: 'thread.model-selection.set',
            commandId: CommandId.make('command-sprocket-move'),
            threadId: ThreadId.make(sessionId),
            modelSelection: onFolder,
          }).pipe(Effect.flip);
          return [message, selection].map((error) => error.message);
        }),
      );
      expect(moved).toEqual([
        'This session runs on nofolder-personal and stays there: message.dispatch may not move it to harness-personal. Start a new session to use another harness.',
        'This session runs on nofolder-personal and stays there: thread.model-selection.set may not move it to harness-personal. Start a new session to use another harness.',
      ]);
      // Nor may it have the folder scanned for the composer's `/` and `$` menus on that instance
      // (`server.refreshProviders`): the probe loads its instance's setting sources, so the
      // folder's commands and skills, and what its settings run, would reach the no's session.
      const scanned = await withSession(socketPath, sessionId, (client) =>
        client.client[WS_METHODS.serverRefreshProviders]({
          instanceId: ProviderInstanceId.make('harness-personal'),
          cwd: replay.cwd,
          workspaceSnapshotsOnDemand: true,
        }).pipe(Effect.flip),
      );
      expect(scanned).toMatchObject({
        _tag: 'ProviderSetupError',
        detail: 'This session runs on nofolder-personal; it refreshes no other instance.',
      });
      const projection = await converse(socketPath, spec, replay.text, modelSelection);
      expect(projection.thread.modelSelection.instanceId).toBe('nofolder-personal');
      expect(conversationOf(projection)[1]?.text).toContain('fixture simple ok');
      // A yes now changes nothing for it: it is answered as it is.
      expect(
        (await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, { ...no, folderAnswer: 'yes' }))
          .status,
      ).toBe(201);
      expect(await stopMachine(first)).toBe(0);

      // The production composition, its CLI the record's fake: opens that need no turn.
      const second = await startMachine(stateDir, socketPath, 'none');
      // Recorded without its folder's settings, it goes on without them, whatever is answered.
      expect(
        (await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, { ...no, folderAnswer: undefined }))
          .status,
      ).toBe(201);
      const reopened = await withSession(socketPath, sessionId, (client) =>
        projectionOf(client, sessionId),
      );
      expect(reopened.thread.modelSelection.instanceId).toBe('nofolder-personal');

      // No answer, in a folder the CLI does not trust: refused, with the question for the person.
      const untrusted = folder('mh-untrusted-');
      mkdirSync(join(untrusted, '.claude'));
      writeFileSync(join(untrusted, '.claude', 'settings.json'), '{"hooks":{}}');
      writeFileSync(join(untrusted, '.mcp.json'), '{"mcpServers":{}}');
      const ask = { sessionId: 'session-sprocket-ask', cwd: untrusted, harness, model };
      const asked = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, ask);
      expect(asked.status).toBe(409);
      const refusal = readMachineRefusal(asked.json);
      if (!refusal.ok) throw new Error(refusal.reason);
      // The folder by its real path (the temporary folder is a link's target on a Mac).
      expect(refusal.value.question).toEqual({
        type: 'folder-settings',
        cwd: realpathSync(untrusted),
        harnessId: 'personal',
        loads: ['.claude/settings.json', '.mcp.json'],
      });
      expect((await call(socketPath, 'GET', MACHINE_SESSIONS_PATH)).json).toEqual({
        sessions: [
          { sessionId, harnessId: 'personal', instanceId: 'nofolder-personal', cwd: replay.cwd },
        ],
      });

      // Once Claude Code's own record trusts the folder (the person answered its prompt in a
      // terminal), the same open needs no answer, and loads what the CLI loads.
      writeFileSync(
        join(configDir, '.claude.json'),
        JSON.stringify({
          projects: { [realpathSync(untrusted)]: { hasTrustDialogAccepted: true } },
        }),
      );
      expect((await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, ask)).status).toBe(201);
      const trusted = await withSession(socketPath, ask.sessionId, (client) =>
        projectionOf(client, ask.sessionId),
      );
      expect(trusted.thread.modelSelection.instanceId).toBe('harness-personal');

      // A conversation that loads its folder's settings is refused once the answer is no.
      const yes = { sessionId: 'session-sprocket-yes', cwd: folder('mh-yes-'), harness, model };
      expect(
        (await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, { ...yes, folderAnswer: 'yes' }))
          .status,
      ).toBe(201);
      const changed = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        ...yes,
        folderAnswer: 'no',
      });
      expect(changed.status).toBe(409);
      expect(changed.json).toEqual({
        error:
          "Session session-sprocket-yes's conversation loads its folder's own settings, which the answer for its folder now refuses: start a new session there.",
      });

      // On a no, a record's argument may not name a file of the folder: `--agents` can define MCP
      // servers, and a relative path resolves inside the folder. An absolute one opens.
      const agentsFolder = folder('mh-agents-');
      const withAgents = (agents: string) => ({
        sessionId: 'session-sprocket-agents',
        cwd: agentsFolder,
        harness: { ...harness, extraArgs: ['--agents', agents] },
        model,
        folderAnswer: 'no',
      });
      expect(
        await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, withAgents('team.json')),
      ).toEqual({
        status: 409,
        json: {
          error:
            'Harness personal\'s arguments give --agents "team.json", which its CLI could read inside the session\'s folder, whose own settings the answer for it keeps out: give it an absolute path, or a JSON object where the flag takes one.',
        },
      });
      expect(
        (
          await call(
            socketPath,
            'POST',
            MACHINE_SESSIONS_PATH,
            withAgents(join(configDir, 'team.json')),
          )
        ).status,
      ).toBe(201);
      expect(await stopMachine(second)).toBe(0);
      // The host's start no longer warns that the rule is not kept.
      expect(second.stderr()).not.toMatch(/CON-203 is not enforced/);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "refuses a change of Claude's mode while its turn runs, since its session restarts for it, and takes it once the turn ended",
    async () => {
      const scope = await Effect.runPromise(Scope.make());
      onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
      const replay = await Effect.runPromise(loadReplay('simple').pipe(Scope.provide(scope)));
      const model = replay.variant.modelSelection.model;
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      const record = join(own, 'personal.tsv');
      writeFileSync(record, '');
      writeFakeClis(own, record, ['claude']);
      const harness = {
        id: 'personal',
        driverId: 'claude',
        binaryPath: join(own, 'claude'),
        configDir: join(machine.home(), '.claude-personal'),
        extraArgs: [],
      };
      const sessionId = 'session-sprocket-turn';
      const spec: SessionSpec = { sessionId, harness: 'claude', cwd: replay.cwd };
      const modelSelection = { instanceId: 'harness-personal', model } as ModelSelection;
      const setMode = (runtimeMode: 'approval-required', key: string) => ({
        type: 'thread.runtime-mode.set' as const,
        commandId: CommandId.make(`command-sprocket-${key}`),
        threadId: ThreadId.make(sessionId),
        runtimeMode,
      });

      // Each recorded frame waits, so the turn runs for a while (the fixture's recorded in full access).
      const started = await startMachine(stateDir, socketPath, 'simple', {
        CONSOLA_TEST_REPLAY_PACE_MS: '250',
      });
      const opened = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        sessionId,
        cwd: replay.cwd,
        harness,
        model,
        folderAnswer: 'yes',
      });
      expect(opened.status).toBe(201);
      const outcome = await withSession(socketPath, sessionId, (client) =>
        Effect.gen(function* () {
          const dispatch = client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand];
          yield* dispatch(sendMessage(spec, replay.text, modelSelection));
          // While the turn runs on Claude's live session: refused, in words, and nothing stored.
          for (;;) {
            const projection = yield* projectionOf(client, sessionId);
            if (
              projection.runs.some((run) => run.status === 'running') &&
              projection.providerSessions.some((session) => session.status !== 'stopped')
            ) {
              break;
            }
            yield* Effect.sleep(Duration.millis(50));
          }
          const refused = yield* dispatch(setMode('approval-required', 'during')).pipe(Effect.flip);
          const during = (yield* projectionOf(client, sessionId)).thread.runtimeMode;
          // Once the turn ended, the change is taken: the next turn starts Claude in it.
          for (;;) {
            const projection = yield* projectionOf(client, sessionId);
            if (statuses(projection).includes('completed')) break;
            yield* Effect.sleep(Duration.millis(100));
          }
          yield* dispatch(setMode('approval-required', 'after'));
          const after = (yield* projectionOf(client, sessionId)).thread.runtimeMode;
          return { refused: refused.message, during, after };
        }),
      );
      expect(outcome).toEqual({
        refused:
          'This harness restarts its session to change the access mode, which would end the turn under way. Change it once the turn ends, or stop the turn first.',
        during: 'full-access',
        after: 'approval-required',
      });
      expect(await stopMachine(started)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "opens a new thread in the access mode main asks for, keeps a recorded thread's own, and changes a running thread's mode on the person's command",
    async () => {
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      const record = join(own, 'personal.tsv');
      writeFileSync(record, '');
      writeFakeClis(own, record, ['claude']);
      const configDir = join(machine.home(), '.claude-personal');
      mkdirSync(configDir, { recursive: true });
      const harness = {
        id: 'personal',
        driverId: 'claude',
        binaryPath: join(own, 'claude'),
        configDir,
        extraArgs: [],
      };
      const folders = new Map<string, string>();
      const open = (sessionId: string, extra: Record<string, unknown> = {}) => {
        const cwd = folders.get(sessionId) ?? folder('mh-mode-');
        folders.set(sessionId, cwd);
        return call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
          sessionId,
          cwd,
          harness,
          folderAnswer: 'no',
          ...extra,
        });
      };
      const modeOf = (sessionId: string) =>
        withSession(socketPath, sessionId, (client) =>
          projectionOf(client, sessionId).pipe(
            Effect.map((projection) => projection.thread.runtimeMode),
          ),
        );

      // The production composition, its CLI the record's fake: opens that need no turn.
      const started = await startMachine(stateDir, socketPath, 'none');
      // No mode asked for (no choice made yet): the thread asks before it acts.
      expect((await open('session-sprocket-plain')).status).toBe(201);
      expect(await modeOf('session-sprocket-plain')).toBe('approval-required');
      // The person's last choice: Claude offers every mode, so the thread opens in it.
      expect(
        (await open('session-sprocket-edits', { runtimeMode: 'auto-accept-edits' })).status,
      ).toBe(201);
      expect(await modeOf('session-sprocket-edits')).toBe('auto-accept-edits');
      // A mode that is none of the wire's is main's mistake, refused in words.
      expect(await open('session-sprocket-odd', { runtimeMode: 'bypassPermissions' })).toEqual({
        status: 400,
        json: {
          error:
            'runtimeMode, when given, must be "approval-required", "auto-accept-edits", "auto" or "full-access".',
        },
      });

      // The person's switcher: the machine host offers the change, and the thread takes it.
      const changed = await withSession(socketPath, 'session-sprocket-edits', (client) =>
        Effect.gen(function* () {
          yield* client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: 'thread.runtime-mode.set',
            commandId: CommandId.make('command-sprocket-mode'),
            threadId: ThreadId.make('session-sprocket-edits'),
            runtimeMode: 'full-access',
          });
          for (;;) {
            const projection = yield* projectionOf(client, 'session-sprocket-edits');
            if (projection.thread.runtimeMode === 'full-access') return projection.thread;
            yield* Effect.sleep(Duration.millis(50));
          }
        }),
      );
      expect(changed.runtimeMode).toBe('full-access');
      // Another session's thread is not this socket's to change.
      const elsewhere = await withSession(socketPath, 'session-sprocket-plain', (client) =>
        client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: 'thread.runtime-mode.set',
          commandId: CommandId.make('command-sprocket-elsewhere'),
          threadId: ThreadId.make('session-sprocket-edits'),
          runtimeMode: 'approval-required',
        }).pipe(Effect.flip),
      );
      expect(elsewhere.message).toBe(
        'This host runs its session’s thread and its side chats, not session-sprocket-edits.',
      );
      expect(await stopMachine(started)).toBe(0);

      // After a restart a recorded thread keeps the mode it had, whatever main asks for now.
      const again = await startMachine(stateDir, socketPath, 'none');
      expect(
        (await open('session-sprocket-edits', { runtimeMode: 'approval-required' })).status,
      ).toBe(201);
      expect(await modeOf('session-sprocket-edits')).toBe('full-access');
      expect(await stopMachine(again)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'serves a session’s side chats to its own socket alone, finds them again after a restart, and starts or deletes none for another session',
    async () => {
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      const record = join(own, 'personal.tsv');
      writeFileSync(record, '');
      writeFakeClis(own, record, ['claude']);
      const configDir = join(machine.home(), '.claude-personal');
      mkdirSync(configDir, { recursive: true });
      const harness = {
        id: 'personal',
        driverId: 'claude',
        binaryPath: join(own, 'claude'),
        configDir,
        extraArgs: [],
      };
      const folders = new Map<string, string>();
      const open = (sessionId: string) => {
        const cwd = folders.get(sessionId) ?? folder('mh-side-');
        folders.set(sessionId, cwd);
        return call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
          sessionId,
          cwd,
          harness,
          folderAnswer: 'no',
        });
      };
      const sideChatsOf = (sessionId: string) =>
        Effect.runPromise(
          Effect.scoped(
            connectMachineSideChats(socketPath, sessionId).pipe(
              Effect.flatMap((client) =>
                client[SIDE_CHATS_WS_METHODS.subscribe]({}).pipe(Stream.runHead),
              ),
              Effect.map((head) => Option.getOrThrow(head).sideChats),
              Effect.timeout(Duration.seconds(60)),
            ),
          ),
        );
      const sideChatId = ThreadId.make('session-sprocket-asks-side-1');

      const started = await startMachine(stateDir, socketPath, 'none');
      expect((await open('session-sprocket-asks')).status).toBe(201);
      expect((await open('session-sprocket-elsewhere')).status).toBe(201);

      // Another session's socket forks nothing of this session's thread.
      const foreignFork = await withSession(socketPath, 'session-sprocket-elsewhere', (client) =>
        client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
          type: 'thread.fork',
          commandId: CommandId.make('command-sprocket-foreign-fork'),
          createdBy: 'user',
          creationSource: 'web',
          sourceThreadId: ThreadId.make('session-sprocket-asks'),
          targetThreadId: ThreadId.make('session-sprocket-elsewhere-side-1'),
          sourcePoint: { type: 'latest_stable' },
          sideChat: true,
        }).pipe(Effect.flip),
      );
      expect(foreignFork.message).toBe(
        'This host starts side chats of its session’s own thread alone.',
      );

      // Its own socket starts one, on the session's instance (a no's, `nofolder-`).
      const forked = await withSession(socketPath, 'session-sprocket-asks', (client) =>
        Effect.gen(function* () {
          yield* client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: 'thread.fork',
            commandId: CommandId.make('command-sprocket-fork'),
            createdBy: 'user',
            creationSource: 'web',
            sourceThreadId: ThreadId.make('session-sprocket-asks'),
            targetThreadId: sideChatId,
            sourcePoint: { type: 'latest_stable' },
            title: 'Side chat',
            sideChat: true,
          });
          return yield* projectionOf(client, sideChatId);
        }),
      );
      expect(forked.thread.lineage).toMatchObject({
        parentThreadId: 'session-sprocket-asks',
        sideChat: true,
      });
      expect(forked.thread.providerInstanceId).toBe('nofolder-personal');
      expect(await sideChatsOf('session-sprocket-asks')).toEqual([
        { threadId: sideChatId, title: 'Side chat', createdAt: expect.any(String) },
      ]);

      // Another session lists none, reads none, writes none and deletes none of it.
      expect(await sideChatsOf('session-sprocket-elsewhere')).toEqual([]);
      const foreign = await withSession(socketPath, 'session-sprocket-elsewhere', (client) =>
        Effect.gen(function* () {
          const read = yield* projectionOf(client, sideChatId).pipe(Effect.flip);
          const write = yield* client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: 'message.dispatch',
            commandId: CommandId.make('command-sprocket-foreign-write'),
            createdBy: 'user',
            creationSource: 'web',
            threadId: sideChatId,
            messageId: MessageId.make('message-sprocket-foreign-write'),
            text: 'Hello from elsewhere',
            attachments: [],
            dispatchMode: { type: 'start_immediately' },
          }).pipe(Effect.flip);
          const remove = yield* client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            type: 'thread.delete',
            commandId: CommandId.make('command-sprocket-foreign-delete'),
            threadId: sideChatId,
            onlyIfUnused: true,
          }).pipe(Effect.flip);
          // Nor does it follow a command's output there, or in the other session's own thread.
          const outputs = yield* Effect.forEach(
            [sideChatId, ThreadId.make('session-sprocket-asks')],
            (threadId) =>
              client.client[ORCHESTRATION_V2_WS_METHODS.subscribeCommandOutput]({
                threadId,
                itemId: TurnItemId.make('item:sprocket:1'),
              }).pipe(
                Stream.runDrain,
                Effect.flip,
                Effect.map((error) => error.message),
              ),
          );
          return { read, write, remove, outputs };
        }),
      );
      expect(foreign.outputs).toEqual([
        `This host serves one thread, not ${sideChatId}.`,
        'This host serves one thread, not session-sprocket-asks.',
      ]);
      // Nor is an image of either thread's items found from there.
      const images = await Effect.runPromise(
        Effect.scoped(
          connectMachineItemImages(socketPath, 'session-sprocket-elsewhere').pipe(
            Effect.flatMap((client) =>
              Effect.forEach([sideChatId, ThreadId.make('session-sprocket-asks')], (threadId) =>
                client[TURN_ITEM_IMAGE_WS_METHODS.read]({
                  threadId,
                  itemId: TurnItemId.make('item:sprocket:1'),
                  image: { kind: 'viewed' },
                  offset: 0,
                }).pipe(
                  Effect.flip,
                  Effect.map((error) => error.message),
                ),
              ),
            ),
            Effect.timeout(Duration.seconds(60)),
          ),
        ),
      );
      expect(images).toEqual([
        'The conversation has no such image.',
        'The conversation has no such image.',
      ]);
      expect(String(foreign.read)).toContain(sideChatId);
      for (const refusal of [foreign.write, foreign.remove]) {
        expect(refusal.message).toBe(
          `This host runs its session’s thread and its side chats, not ${sideChatId}.`,
        );
      }
      expect(await stopMachine(started)).toBe(0);

      // After a restart the record holds it, and the session, opened again, serves it again.
      const again = await startMachine(stateDir, socketPath, 'none');
      expect((await open('session-sprocket-asks')).status).toBe(201);
      expect((await sideChatsOf('session-sprocket-asks')).map((chat) => chat.threadId)).toEqual([
        sideChatId,
      ]);
      const reread = await withSession(socketPath, 'session-sprocket-asks', (client) =>
        projectionOf(client, sideChatId),
      );
      expect(reread.thread.lineage.sideChat).toBe(true);
      // A side chat is never opened as a session of its own, even in its session's folder.
      folders.set(sideChatId, folders.get('session-sprocket-asks') ?? '');
      expect((await open(sideChatId)).status).not.toBe(201);
      expect(await stopMachine(again)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "serves a session's subagents' threads on its own socket alone, as they work, and again after a restart",
    async () => {
      const scope = await Effect.runPromise(Scope.make());
      onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
      const replay = await Effect.runPromise(loadReplay('subagent').pipe(Scope.provide(scope)));
      const model = replay.variant.modelSelection.model;
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      writeFileSync(join(own, 'calls.tsv'), '');
      writeFakeClis(own, join(own, 'calls.tsv'), ['claude']);
      const harness = {
        id: 'personal',
        driverId: 'claude',
        binaryPath: join(own, 'claude'),
        configDir: join(machine.home(), '.claude-personal'),
        extraArgs: [],
      };
      const open = (sessionId: string) =>
        call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
          sessionId,
          cwd: replay.cwd,
          harness,
          model,
          folderAnswer: 'yes',
        });
      const spec: SessionSpec = {
        sessionId: 'session-sprocket-asks',
        harness: 'claude',
        cwd: replay.cwd,
      };

      // Paced, as a desktop test watches a subagent work.
      const started = await startMachine(stateDir, socketPath, 'subagent', {
        CONSOLA_TEST_REPLAY_PACE_MS: '50',
      });
      expect((await open(spec.sessionId)).status).toBe(201);
      expect((await open('session-sprocket-elsewhere')).status).toBe(201);
      const seen = await withSession(socketPath, spec.sessionId, (client) =>
        Effect.gen(function* () {
          expect(client.initialConfig.environment.capabilities.subagentThreads).toBe(true);
          yield* client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
            sendMessage(spec, replay.text, {
              instanceId: ProviderInstanceId.make('harness-personal'),
              model,
            }),
          );
          const states: string[] = [];
          for (;;) {
            const { subagents, runs } = yield* projectionOf(client, spec.sessionId);
            states.push(...subagents.map((subagent) => subagent.status));
            const child = subagents[0]?.childThreadId;
            if (child != null && runs[0]?.status === 'completed') {
              return { child, states, thread: yield* projectionOf(client, child) };
            }
            yield* Effect.sleep(Duration.millis(50));
          }
        }),
      );
      // It is seen working, then done.
      expect(seen.states).toContain('running');
      expect(seen.states.at(-1)).toBe('completed');
      expect(seen.thread.thread.lineage).toMatchObject({
        parentThreadId: spec.sessionId,
        relationshipToParent: 'subagent',
      });
      expect(conversationOf(seen.thread).map((said) => said.type)).toEqual([
        'user_message',
        'assistant_message',
      ]);

      // Another session's socket reads nothing of it.
      const foreign = await withSession(socketPath, 'session-sprocket-elsewhere', (client) =>
        Effect.gen(function* () {
          const followed = yield* projectionOf(client, seen.child).pipe(Effect.flip);
          const item = yield* client.client[ORCHESTRATION_V2_WS_METHODS.getTurnItem]({
            threadId: seen.child,
            itemId: seen.thread.turnItems[0]?.id ?? TurnItemId.make('item:sprocket:none'),
          }).pipe(Effect.flip);
          return [followed, item].map(String);
        }),
      );
      for (const refusal of foreign) expect(refusal).toContain(seen.child);
      // Nor does a subagent's thread open as a session of its own.
      expect((await open(seen.child)).status).not.toBe(201);
      expect(await stopMachine(started)).toBe(0);

      const again = await startMachine(stateDir, socketPath, 'none');
      expect((await open(spec.sessionId)).status).toBe(201);
      const reread = await withSession(socketPath, spec.sessionId, (client) =>
        projectionOf(client, seen.child),
      );
      expect(conversationOf(reread)).toEqual(conversationOf(seen.thread));
      expect(await stopMachine(again)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "lists the servers a session's agent has open on its own socket alone, and stops one only for it",
    async () => {
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      writeFileSync(join(own, 'calls.tsv'), '');
      writeFakeClis(own, join(own, 'calls.tsv'), ['claude']);
      const configDir = join(machine.home(), '.claude-personal');
      mkdirSync(configDir, { recursive: true });
      const harness = {
        id: 'personal',
        driverId: 'claude',
        binaryPath: join(own, 'claude'),
        configDir,
        extraArgs: [],
      };
      const open = (sessionId: string) =>
        call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
          sessionId,
          cwd: folder('mh-run-'),
          harness,
          folderAnswer: 'no',
        });
      const withRunning = <A, E>(
        sessionId: string,
        use: (
          client: Effect.Success<ReturnType<typeof connectMachineRunning>>,
        ) => Effect.Effect<A, E, Scope.Scope>,
      ) =>
        Effect.runPromise(
          Effect.scoped(
            connectMachineRunning(socketPath, sessionId).pipe(
              Effect.flatMap(use),
              Effect.timeout(Duration.seconds(60)),
            ),
          ),
        );
      const serversOf = (sessionId: string) =>
        withRunning(sessionId, (client) =>
          client[RUNNING_WS_METHODS.subscribeServers]({}).pipe(
            Stream.runHead,
            Effect.map((head) => Option.getOrThrow(head).servers),
          ),
        );
      // A server as an agent's command would have started it: in a group of its own, marked with
      // the thread that the harness gives the CLI.
      const listening = (threadId: string) =>
        new Promise<{ readonly child: ChildProcess; readonly port: number }>((resolve, reject) => {
          const child = spawn(
            process.execPath,
            [
              '-e',
              "const s = require('node:http').createServer().listen(0, '127.0.0.1', () => console.log(s.address().port));",
            ],
            {
              env: { ...process.env, CONSOLA_THREAD_ID: threadId },
              stdio: ['ignore', 'pipe', 'ignore'],
              detached: true,
            },
          );
          onTestFinished(() => {
            child.kill('SIGKILL');
          });
          child.once('error', reject);
          child.stdout?.once('data', (chunk: Buffer) =>
            resolve({ child, port: Number(chunk.toString()) }),
          );
        });

      const mine = await listening('session-sprocket-runs');
      const theirs = await listening('session-sprocket-other');
      // macOS keeps `lsof` in /usr/sbin, which the fakes' PATH leaves out.
      const started = await startMachine(stateDir, socketPath, 'none', {
        PATH: `${process.env.PATH ?? ''}:/usr/sbin`,
      });
      expect((await open('session-sprocket-runs')).status).toBe(201);
      expect((await open('session-sprocket-other')).status).toBe(201);

      const listed = await serversOf('session-sprocket-runs');
      expect(listed).toEqual([
        {
          pid: mine.child.pid,
          port: mine.port,
          url: `http://localhost:${mine.port}`,
          processName: expect.any(String),
          // No harness here runs it, and it is in a group of its own.
          command: null,
          canStop: true,
        },
      ]);
      const others = await serversOf('session-sprocket-other');
      expect(others.map(({ port }) => port)).toEqual([theirs.port]);

      // The other session's socket cannot stop it, even naming it as this one's list does.
      const server = { pid: mine.child.pid ?? 0, port: mine.port };
      const refused = await withRunning('session-sprocket-other', (client) =>
        client[RUNNING_WS_METHODS.stopServer](server).pipe(Effect.flip),
      );
      expect(refused).toMatchObject({ _tag: 'RunningStopError', reason: 'not-running' });
      expect(mine.child.exitCode).toBeNull();
      expect(mine.child.signalCode).toBeNull();

      // Its own does, and the list that is being followed says so.
      const seen = await withRunning('session-sprocket-runs', (client) =>
        Effect.gen(function* () {
          const lists: RunningServer[][] = [];
          yield* client[RUNNING_WS_METHODS.subscribeServers]({}).pipe(
            Stream.tap(({ servers }) =>
              Effect.gen(function* () {
                lists.push([...servers]);
                if (lists.length === 1) yield* client[RUNNING_WS_METHODS.stopServer](server);
              }),
            ),
            Stream.takeUntil(({ servers }) => servers.length === 0),
            Stream.runDrain,
          );
          return lists.map((list) => list.map(({ port }) => port));
        }),
      );
      expect(seen).toEqual([[mine.port], []]);
      expect(mine.child.signalCode).toBe('SIGTERM');
      expect(theirs.child.exitCode).toBeNull();
      expect(await stopMachine(started)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'stores an upload for its own session alone, and takes a message naming it once, as it stored it',
    async () => {
      const scope = await Effect.runPromise(Scope.make());
      onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
      const replay = await Effect.runPromise(loadReplay('simple').pipe(Scope.provide(scope)));
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      const record = join(own, 'personal.tsv');
      writeFileSync(record, '');
      writeFakeClis(own, record, ['claude']);
      const harness = {
        id: 'personal',
        driverId: 'claude',
        binaryPath: join(own, 'claude'),
        configDir: join(machine.home(), '.claude-personal'),
        extraArgs: [],
      };
      const model = replay.variant.modelSelection.model;
      const modelSelection = { instanceId: 'harness-personal', model } as ModelSelection;
      const specs = ['uploads', 'other'].map(
        (name): SessionSpec => ({
          sessionId: `session-sprocket-${name}`,
          harness: 'claude',
          cwd: replay.cwd,
        }),
      );
      const [spec, other] = specs;
      if (spec === undefined || other === undefined) throw new Error('two sessions expected');

      // Every frame the replay's adapter sends the SDK, so the test reads the prompt it built.
      const outbound = join(folder('mh-frames-'), 'outbound.jsonl');
      writeFileSync(outbound, '');
      const started = await startMachine(stateDir, socketPath, 'simple', {
        CONSOLA_TEST_OUTBOUND_FILE: outbound,
      });
      for (const { sessionId } of specs) {
        // The fixture's folder is one no CLI trusts: the person said yes to it.
        const opened = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
          sessionId,
          cwd: replay.cwd,
          harness,
          model,
          folderAnswer: 'yes',
        });
        expect(opened.status).toBe(201);
      }

      // A PNG in two chunks, sent by a raw client of the upload: none of the client's checks.
      const bytes = new Uint8Array(1000);
      bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const upload = {
        threadId: ThreadId.make(spec.sessionId),
        uploadId: '6f1c2b9e-0d4a-4c8e-9b7f-3a2d1e0c9b8a',
        type: 'image',
        name: 'catalog-portal.png',
        mimeType: 'image/png',
        sizeBytes: bytes.length,
      } as const;
      const uploaded = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const uploads = yield* connectMachineUploads(socketPath, spec.sessionId);
            const first = yield* uploads[ATTACHMENT_UPLOAD_WS_METHODS.upload]({
              ...upload,
              offset: 0,
              data: bytes.subarray(0, 600),
            });
            expect(first).toEqual({ status: 'receiving', receivedBytes: 600 });
            const stored = yield* uploads[ATTACHMENT_UPLOAD_WS_METHODS.upload]({
              ...upload,
              offset: 600,
              data: bytes.subarray(600),
            });
            if (stored.status !== 'stored') throw new Error('not stored');
            // Another session's socket takes no chunk of this session's thread.
            const elsewhere = yield* connectMachineUploads(socketPath, other.sessionId);
            const refused = yield* elsewhere[ATTACHMENT_UPLOAD_WS_METHODS.upload]({
              ...upload,
              offset: 0,
              data: bytes.subarray(0, 600),
            }).pipe(Effect.flip);
            expect(refused).toMatchObject({ reason: 'not-this-thread' });
            return stored.attachment;
          }),
        ).pipe(Effect.timeout(Duration.seconds(60))),
      );
      // Into the composition's attachments folder, which every session of the host shares.
      expect(existsSync(join(stateDir, 'userdata', 'attachments', `${uploaded.id}.png`))).toBe(
        true,
      );

      const dispatchError = (client: HostClient, command: OrchestrationV2Command) =>
        client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](command).pipe(
          Effect.flip,
          Effect.map((error) => String((error as { message?: unknown }).message)),
        );
      // The other session's store holds none of this session's uploads.
      await withSession(socketPath, other.sessionId, (client) =>
        Effect.gen(function* () {
          const message = yield* dispatchError(client, {
            ...sendMessage(other, 'Look at this.', modelSelection),
            attachments: [uploaded],
          } as OrchestrationV2Command);
          expect(message).toMatch(/does not hold/);
        }),
      );
      const projection = await withSession(socketPath, spec.sessionId, (client) =>
        Effect.gen(function* () {
          // Named twice, it is refused before the orchestrator sees it.
          const twice = yield* dispatchError(client, {
            ...sendMessage(spec, 'Look at this.', modelSelection),
            attachments: [uploaded, uploaded],
          } as OrchestrationV2Command);
          expect(twice).toMatch(/twice/);
          // A window asks for the image as soon as it hears of the message, which the host's own
          // snapshot of the thread may not hold yet.
          const reads = yield* connectMachineReads(socketPath, spec.sessionId);
          const readAtOnce = client.client[ORCHESTRATION_V2_WS_METHODS.subscribeThread]({
            threadId: upload.threadId,
          }).pipe(
            Stream.filter((item) => JSON.stringify(item).includes(uploaded.id)),
            Stream.take(1),
            Stream.mapEffect(() =>
              reads[ATTACHMENT_READ_WS_METHODS.read]({
                threadId: upload.threadId,
                attachmentId: uploaded.id,
                offset: 0,
              }),
            ),
            Stream.runHead,
          );
          const dispatched = client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
            ...sendMessage(spec, 'Look at this.', modelSelection),
            attachments: [uploaded],
          } as OrchestrationV2Command).pipe(Effect.delay(Duration.millis(500)));
          const [read] = yield* Effect.all([readAtOnce, dispatched], { concurrency: 'unbounded' });
          expect(Option.getOrThrow(read).data).toEqual(bytes);
          for (;;) {
            const current = yield* projectionOf(client, spec.sessionId);
            if (current.turnItems.some((item) => item.type === 'user_message')) return current;
            yield* Effect.sleep(Duration.millis(100));
          }
        }).pipe(Effect.scoped),
      );
      const sent = projection.turnItems.find((item) => item.type === 'user_message');
      expect(sent?.type === 'user_message' && sent.attachments).toEqual([uploaded]);
      // The sent image is read back on its own session's socket, from any byte, and on no other's.
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const own = yield* connectMachineReads(socketPath, spec.sessionId);
            const read = own[ATTACHMENT_READ_WS_METHODS.read];
            const asked = { threadId: upload.threadId, attachmentId: uploaded.id };
            expect(yield* read({ ...asked, offset: 0 })).toEqual({
              data: bytes,
              sizeBytes: bytes.length,
            });
            expect((yield* read({ ...asked, offset: 600 })).data).toEqual(bytes.subarray(600));
            const elsewhere = yield* connectMachineReads(socketPath, other.sessionId);
            const readOther = elsewhere[ATTACHMENT_READ_WS_METHODS.read];
            const refusals = [
              // Another session's thread, and an id its own thread never sent.
              yield* readOther({ ...asked, offset: 0 }).pipe(Effect.flip),
              yield* readOther({
                ...asked,
                threadId: ThreadId.make(other.sessionId),
                offset: 0,
              }).pipe(Effect.flip),
              yield* read({ ...asked, attachmentId: `${uploaded.id}0`, offset: 0 }).pipe(
                Effect.flip,
              ),
            ];
            for (const refusal of refusals) expect(refusal).toMatchObject({ reason: 'not-found' });
          }),
        ).pipe(Effect.timeout(Duration.seconds(60))),
      );
      // Claude's harness read the stored file into its prompt: an image block of its bytes.
      const imageData = Buffer.from(bytes).toString('base64');
      const promptWithImage = () =>
        readFileSync(outbound, 'utf8')
          .split('\n')
          .some((line) => line.includes('"type":"image"') && line.includes(imageData));
      await Effect.runPromise(
        Effect.gen(function* () {
          for (let waited = 0; !promptWithImage() && waited < 30_000; waited += 100) {
            yield* Effect.sleep(Duration.millis(100));
          }
        }),
      );
      expect(promptWithImage()).toBe(true);
      // The replay's script is the fixture's own message, without an image, so the turn stops at
      // that prompt frame (cursor 1, the one read above), and the host exits 1 saying so as it
      // stops. That is the only failure the host reports: a harness that could not read the
      // stored file would fail before any prompt frame, and say so.
      expect(await stopMachine(started)).toBe(1);
      const failures = started
        .stderr()
        .split('\n')
        .filter(
          (line) =>
            line.startsWith('consola-machine-host:') &&
            !line.startsWith('consola-machine-host: warning:'),
        );
      expect(failures).toEqual([
        'consola-machine-host: Outbound Claude Agent SDK frame did not match replay cursor 1 in scenario simple.',
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'runs no codex until a Codex harness is opened, and then only the record’s own, for its probe and its turn',
    async () => {
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const cwd = folder('mh-cwd-');
      const own = folder('mh-clis-');
      const record = join(own, 'codex.tsv');
      writeFileSync(record, '');
      writeFakeClis(own, record, ['codex']);
      const harness = {
        id: 'sprocket-codex',
        driverId: 'codex',
        binaryPath: join(own, 'codex'),
        configDir: join(machine.home(), '.codex-sprocket'),
        extraArgs: [],
      };
      // Codex's record trusts the folder, so the host reads no version of it (below, the floor).
      mkdirSync(harness.configDir, { recursive: true });
      writeFileSync(
        join(harness.configDir, 'config.toml'),
        `[projects.${JSON.stringify(realpathSync(cwd))}]\ntrust_level = "trusted"\n`,
      );
      const spec: SessionSpec = { sessionId: 'session-sprocket-codex', harness: 'codex', cwd };
      const recorded = (args: RegExp) => readCalls(record).some((cli) => args.test(cli.args));
      const until = (done: () => boolean) =>
        Effect.runPromise(
          Effect.gen(function* () {
            while (!done()) yield* Effect.sleep(Duration.millis(100));
          }).pipe(
            Effect.timeoutOrElse({
              duration: Duration.minutes(1),
              orElse: () =>
                Effect.die(new Error(`no such call: ${JSON.stringify(readCalls(record))}`)),
            }),
          ),
        );

      // The production composition, which composes Codex's driver and its installation service:
      // started, with no Codex harness, it has run no codex, then or a moment later.
      const started = await startMachine(stateDir, socketPath, 'none');
      await Effect.runPromise(Effect.sleep(Duration.seconds(2)));
      expect(machine.calls()).toEqual([]);
      expect(readCalls(record)).toEqual([]);

      // Opened, the Codex instance probes its CLI: the record's own binary.
      const opened = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        sessionId: spec.sessionId,
        cwd,
        harness,
      });
      expect(opened).toMatchObject({
        status: 201,
        json: { harnessId: harness.id, instanceId: `harness-${harness.id}` },
      });
      await until(() => recorded(/--version/));
      // A message starts the session's CLI, its app-server (the fake fails it, so the turn does).
      await withSession(socketPath, spec.sessionId, (client) =>
        Effect.gen(function* () {
          const { modelSelection } = (yield* projectionOf(client, spec.sessionId)).thread;
          yield* client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
            sendMessage(spec, 'Say hello to sprocket.', modelSelection),
          );
        }),
      );
      await until(() => recorded(/^app-server(?! --help)/));
      expect(await stopMachine(started)).toBe(0);

      for (const cli of readCalls(record)) {
        expect(cli).toMatchObject({
          cli: 'codex',
          home: machine.home(),
          codexHome: harness.configDir,
        });
      }
      expect(machine.calls()).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "counts on Codex's own folder gate only from the version it was seen in: an older Codex opens only where its record trusts the folder",
    async () => {
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      const record = join(own, 'codex.tsv');
      writeFileSync(record, '');
      writeFakeClis(own, record, ['codex'], { codex: 'codex-cli 0.171.0' });
      const harness = {
        id: 'sprocket-codex',
        driverId: 'codex',
        binaryPath: join(own, 'codex'),
        configDir: join(machine.home(), '.codex-floor'),
        extraArgs: [],
      };
      mkdirSync(harness.configDir, { recursive: true });
      const open = (sessionId: string, cwd: string) =>
        call(socketPath, 'POST', MACHINE_SESSIONS_PATH, { sessionId, cwd, harness });
      const started = await startMachine(stateDir, socketPath, 'none');

      // Below the floor, in a folder Codex does not trust: refused, in words, and nothing opens.
      const untrusted = folder('mh-codex-untrusted-');
      expect(await open('session-sprocket-old', untrusted)).toEqual({
        status: 409,
        json: {
          error: `Harness sprocket-codex's CLI, 0.171.0, is older than 0.172.0, the first whose own folder-trust check was seen to keep an untrusted folder's settings out, and it does not trust ${untrusted}: update it, or trust the folder in the CLI itself, then open it again.`,
        },
      });
      expect((await call(socketPath, 'GET', MACHINE_SESSIONS_PATH)).json).toEqual({ sessions: [] });
      // Its version was asked of the record's own binary, from the home folder.
      expect(readCalls(record)).toContainEqual({
        cli: 'codex',
        home: machine.home(),
        claudeConfigDir: '',
        codexHome: harness.configDir,
        args: '--version',
      });
      // Asked once: another open of the unchanged binary is refused on the answer it gave.
      const versionAsks = () => readCalls(record).filter((cli) => cli.args === '--version').length;
      expect(versionAsks()).toBe(1);
      expect((await open('session-sprocket-old-again', folder('mh-codex-untrusted-'))).status).toBe(
        409,
      );
      expect(versionAsks()).toBe(1);

      // Once Codex's own record trusts the folder, the same Codex opens there.
      writeFileSync(
        join(harness.configDir, 'config.toml'),
        `[projects.${JSON.stringify(realpathSync(untrusted))}]\ntrust_level = "trusted"\n`,
      );
      expect((await open('session-sprocket-old', untrusted)).status).toBe(201);

      // A newer Codex keeps an untrusted folder out itself: it opens there, asking nothing. The
      // binary changed, so its version is asked again.
      writeFakeClis(own, record, ['codex'], { codex: 'codex-cli 0.172.10' });
      expect((await open('session-sprocket-new', folder('mh-codex-new-'))).status).toBe(201);
      expect(await stopMachine(started)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses a harness it does not run, and a body that is not an open request',
    async () => {
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const started = await startMachine(stateDir, socketPath);
      const cursor = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        sessionId: 'session-sprocket-cursor',
        cwd: stateDir,
        harness: { id: 'cursor', driverId: 'cursor', extraArgs: [] },
      });
      expect(cursor.status).toBe(409);
      expect(JSON.stringify(cursor.json)).toMatch(/does not run/);
      const bad = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, { sessionId: 'x' });
      expect(bad.status).toBe(400);
      // The cap holds while a body is read, whatever length it says it has (here none).
      expect(await postChunked(socketPath, MACHINE_SESSIONS_PATH, 80)).toBe(413);
      expect((await call(socketPath, 'GET', '/.well-known/consola/environment')).status).toBe(404);
      expect(await stopMachine(started)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'asks before loading an Antigravity folder, refuses on no, and runs an Antigravity CLI conversation on yes',
    async () => {
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-agy-');
      const launchesLog = join(own, 'launches.jsonl');
      const agyScript = join(own, 'agy-agent.mjs');
      const agy = join(own, 'agy');
      writeFileSync(
        agyScript,
        `import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const logPath = process.env.AGY_TEST_LOG;
const record = (entry) => appendFileSync(logPath, JSON.stringify(entry) + '\\n');
record({
  kind: 'launch',
  argv: process.argv.slice(2),
  geminiHome: process.env.GEMINI_HOME ?? null,
  electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
  sshConnection: process.env.SSH_CONNECTION ?? null,
});

const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
let currentModel = 'gemini-3-pro';
let currentMode = 'default';
const configOptions = () => [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: currentModel,
    options: [
      { value: 'gemini-3-pro', name: 'Gemini 3 Pro' },
      { value: 'gemini-3-flash', name: 'Gemini 3 Flash' },
    ],
  },
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: currentMode,
    options: [
      { value: 'default', name: 'Default' },
      { value: 'plan', name: 'Plan' },
      { value: 'auto', name: 'Auto' },
    ],
  },
];

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method) record({ kind: 'rpc', method: msg.method });
  if (msg.id === undefined) return;
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: 'antigravity-cli', version: '1.5.27' },
      },
    });
    return;
  }
  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { sessionId: 'agy-session-1', configOptions: configOptions() },
    });
    return;
  }
  if (msg.method === 'session/set_config_option') {
    if (msg.params?.configId === 'model' && typeof msg.params.value === 'string') {
      currentModel = msg.params.value;
    }
    if (msg.params?.configId === 'mode' && typeof msg.params.value === 'string') {
      currentMode = msg.params.value;
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: configOptions() } });
    return;
  }
  if (msg.method === 'session/set_mode') {
    if (typeof msg.params?.modeId === 'string') currentMode = msg.params.modeId;
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params?.sessionId ?? 'agy-session-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Hello from Sprocket Antigravity.' },
        },
      },
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ jsonrpc: '2.0', id: msg.id, result: {} });
});
`,
      );
      writeFileSync(
        agy,
        [
          '#!/bin/sh',
          `export AGY_TEST_LOG='${launchesLog}'`,
          `exec '${process.execPath}' '${agyScript}' "$@"`,
          '',
        ].join('\n'),
        { mode: 0o755 },
      );

      const cwd = folder('mh-agy-cwd-');
      mkdirSync(join(cwd, '.agents'), { recursive: true });
      writeFileSync(join(cwd, '.agents', 'hooks.json'), '{}\n');
      writeFileSync(join(cwd, 'AGENTS.md'), '# Sprocket\n');
      const geminiHome = join(machine.home(), '.gemini-sprocket');
      mkdirSync(geminiHome, { recursive: true });
      const harness = {
        id: 'sprocket-agy',
        driverId: 'antigravity',
        binaryPath: agy,
        configDir: geminiHome,
        extraArgs: ['--sandbox'],
      };

      const started = await startMachine(stateDir, socketPath, 'none', {
        ELECTRON_RUN_AS_NODE: '1',
      });

      // Unanswered folder: asks the person, naming the Antigravity files the folder would load.
      const asked = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        sessionId: 'session-sprocket-agy',
        cwd,
        harness,
      });
      expect(asked.status).toBe(409);
      const refusal = readMachineRefusal(asked.json);
      if (!refusal.ok) throw new Error(refusal.reason);
      expect(refusal.value.question).toEqual({
        type: 'folder-settings',
        cwd: realpathSync(cwd),
        harnessId: 'sprocket-agy',
        loads: ['.agents/hooks.json', 'AGENTS.md'],
      });

      // Answered no: agy has no flag to suppress workspace hooks, so the open is refused.
      const denied = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        sessionId: 'session-sprocket-agy',
        cwd,
        harness,
        folderAnswer: 'no',
      });
      expect(denied.status).toBe(409);
      const deniedRefusal = readMachineRefusal(denied.json);
      if (!deniedRefusal.ok) throw new Error(deniedRefusal.reason);
      expect(deniedRefusal.value.error).toMatch(/cannot run without its folder's own settings/);
      expect((await call(socketPath, 'GET', MACHINE_SESSIONS_PATH)).json).toEqual({ sessions: [] });

      // Answered yes: opens on harness-sprocket-agy, refreshes live models, and completes a turn.
      const opened = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        sessionId: 'session-sprocket-agy',
        cwd,
        harness,
        folderAnswer: 'yes',
      });
      expect(opened).toMatchObject({
        status: 201,
        json: {
          sessionId: 'session-sprocket-agy',
          harnessId: 'sprocket-agy',
          instanceId: 'harness-sprocket-agy',
        },
      });

      // Wait for the initial background refresh to publish Antigravity's models, then run a turn.
      const models = await withSession(socketPath, 'session-sprocket-agy', (client) =>
        client.client[WS_METHODS.subscribeServerConfig]({}).pipe(
          Stream.map((event) => {
            const providers =
              event.type === 'snapshot'
                ? event.config.providers
                : event.type === 'providerStatuses'
                  ? event.payload.providers
                  : null;
            const provider = providers?.find(
              (entry) => entry.instanceId === 'harness-sprocket-agy',
            );
            return provider ? provider.models.map((entry) => entry.slug) : [];
          }),
          Stream.filter((slugs) => slugs.length > 0),
          Stream.runHead,
          Effect.map(Option.getOrElse(() => [] as readonly string[])),
        ),
      );
      expect(models).toContain('gemini-3-pro');
      expect(models).toContain('gemini-3-flash');

      const after = await converse(
        socketPath,
        { sessionId: 'session-sprocket-agy', harness: 'antigravity', cwd },
        'Say hello to Sprocket.',
        { instanceId: ProviderInstanceId.make('harness-sprocket-agy'), model: 'gemini-3-pro' },
      );
      expect(conversationOf(after)).toEqual([
        { type: 'user_message', text: 'Say hello to Sprocket.' },
        { type: 'assistant_message', text: 'Hello from Sprocket Antigravity.' },
      ]);

      type AgyLogEntry =
        | {
            readonly kind: 'launch';
            readonly argv: readonly string[];
            readonly geminiHome: string | null;
            readonly electronRunAsNode: string | null;
            readonly sshConnection: string | null;
          }
        | { readonly kind: 'rpc'; readonly method: string };
      const entries = readFileSync(launchesLog, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as AgyLogEntry);
      const launches = entries.filter(
        (entry): entry is Extract<AgyLogEntry, { readonly kind: 'launch' }> =>
          entry.kind === 'launch',
      );
      expect(launches.length).toBeGreaterThan(0);
      for (const launch of launches) {
        expect(launch.argv).toEqual([
          'acp',
          '--gemini-dir',
          geminiHome,
          '--app-data-dir',
          'antigravity-cli',
          '--sandbox',
        ]);
        expect(launch.geminiHome).toBe(geminiHome);
        expect(launch.electronRunAsNode).toBeNull();
        expect(launch.sshConnection).toBeNull();
      }
      expect(entries.some((entry) => entry.kind === 'rpc' && entry.method === 'authenticate')).toBe(
        false,
      );

      expect(await stopMachine(started)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "takes ELECTRON_RUN_AS_NODE, which only started it on Electron's Node, from every CLI it runs",
    async () => {
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const own = folder('mh-clis-');
      const seen = join(own, 'seen');
      // A Codex that writes what it saw of the variable, on every run (`--version`, `app-server`).
      const codex = join(own, 'codex');
      writeFileSync(
        codex,
        [
          '#!/bin/sh',
          `printf '%s\\t%s\\n' "\${ELECTRON_RUN_AS_NODE-unset}" "$*" >> '${seen}'`,
          `[ "$*" = "--version" ] && echo 'codex-cli 0.172.10' && exit 0`,
          'exit 1',
          '',
        ].join('\n'),
        { mode: 0o755 },
      );
      const harness = {
        id: 'sprocket-codex',
        driverId: 'codex',
        binaryPath: codex,
        configDir: join(machine.home(), '.codex-launch'),
        extraArgs: [],
      };
      mkdirSync(harness.configDir, { recursive: true });
      const started = await startMachine(stateDir, socketPath, 'none', {
        ELECTRON_RUN_AS_NODE: '1',
      });
      const opened = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        sessionId: 'session-sprocket-launch',
        cwd: folder('mh-codex-launch-'),
        harness,
      });
      expect(opened.status).toBe(201);
      const runs = readFileSync(seen, 'utf8')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => line.split('\t'));
      expect(runs).toContainEqual(['unset', '--version']);
      expect(runs.filter(([variable]) => variable !== 'unset')).toEqual([]);
      expect(await stopMachine(started)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'stops as on SIGTERM once its stdin ends, with --end-with-stdin (the pipe main holds, which closes as main ends)',
    async () => {
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const child = spawn(
        process.execPath,
        [
          REPLAY_MACHINE,
          'simple',
          'full-access',
          '--state-dir',
          offlineState(),
          '--socket',
          socketPath,
          '--end-with-stdin',
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
      const closed = new Promise<number | null>((resolve) => child.once('close', resolve));
      await new Promise<void>((resolve) => {
        let stdout = '';
        child.stdout?.on('data', (chunk: Buffer) => {
          stdout += chunk.toString();
          if (stdout.includes('\n')) resolve();
        });
      });
      expect(lstatSync(socketPath).isSocket()).toBe(true);
      // Written to, it keeps serving: only the pipe's end stops it.
      child.stdin?.write('anything\n');
      expect((await call(socketPath, 'GET', MACHINE_SESSIONS_PATH)).json).toEqual({ sessions: [] });
      child.stdin?.end();
      expect(await closed).toBe(0);
      expect(existsSync(socketPath)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'makes its state folder private, its record and settings 0600 (a fresh one with update checks off), and refuses a second host on it',
    async () => {
      const stateDir = join(folder('mh-'), 'state');
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const started = await startMachine(stateDir, socketPath);
      const modeOf = (path: string) => lstatSync(path).mode & 0o777;
      expect(modeOf(stateDir)).toBe(0o700);
      expect(modeOf(join(stateDir, 'userdata'))).toBe(0o700);
      expect(modeOf(join(stateDir, 'userdata', 'statev2.sqlite'))).toBe(0o600);
      const settings = join(stateDir, 'userdata', 'settings.json');
      expect(modeOf(settings)).toBe(0o600);
      expect(JSON.parse(readFileSync(settings, 'utf8'))).toMatchObject({
        enableProviderUpdateChecks: false,
      });
      // Another host on the same folder, even on another socket, would open the same record.
      const second = await startMachine(stateDir, join(folder('mh-'), 's', 'host.sock')).then(
        () => 'started',
        String,
      );
      expect(second).toMatch(/Another machine host has the state folder .* open/);
      expect(await stopMachine(started)).toBe(0);
      // Its lock goes with it: the folder opens again.
      expect(await stopMachine(await startMachine(stateDir, socketPath))).toBe(0);

      // A folder of the user's that others may open is refused, and left as it was.
      const open = folder('mh-open-');
      chmodSync(open, 0o755);
      const refused = await startMachine(open, join(folder('mh-'), 's', 'host.sock')).then(
        () => 'started',
        String,
      );
      expect(refused).toMatch(/may be opened by other users/);
      expect(modeOf(open)).toBe(0o755);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "serves an MCP app's saved document to its own session alone, as mcpAppDocumentResponse answers it",
    async () => {
      const scope = await Effect.runPromise(Scope.make());
      onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
      const replay = await Effect.runPromise(
        loadReplay(MCP_APP_REPLAY_FIXTURE).pipe(Scope.provide(scope)),
      );
      const model = replay.variant.modelSelection.model;
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const bin = folder('mh-clis-');
      const record = join(bin, 'calls.tsv');
      writeFileSync(record, '');
      writeFakeClis(bin, record, ['claude']);
      const harness = {
        id: 'sprocket',
        driverId: 'claude',
        binaryPath: join(bin, 'claude'),
        configDir: join(machine.home(), '.claude-sprocket'),
        extraArgs: [],
      };
      const open = (sessionId: string) => ({
        sessionId,
        cwd: replay.cwd,
        harness,
        model,
        folderAnswer: 'yes',
      });
      const drawing = 'session-sprocket-app';
      const other = 'session-sprocket-other';
      const documentPath = (sessionId: string, attachmentId: string) =>
        `${MACHINE_SESSIONS_PATH}/${sessionId}/${APP_DOCUMENTS_SEGMENT}/${attachmentId}`;

      // The fixture's Claude calls the stand-in server's scrape, whose `ui://` document the
      // orchestration saves for the drawing session's thread.
      const started = await startMachine(stateDir, socketPath, MCP_APP_REPLAY_FIXTURE);
      for (const sessionId of [drawing, other]) {
        expect(
          (await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, open(sessionId))).status,
        ).toBe(201);
      }
      const projection = await converse(
        socketPath,
        { sessionId: drawing, harness: 'claude', cwd: replay.cwd },
        replay.text,
        { instanceId: 'harness-sprocket', model } as ModelSelection,
      );
      const apps = projection.turnItems.flatMap((item) => {
        if (item.type !== 'dynamic_tool') return [];
        const app = mcpAppFromToolItem(item);
        return app === undefined ? [] : [app];
      });
      expect(apps.map((app) => app.tool)).toEqual(['firecrawl_scrape']);
      const app = apps[0];
      if (app === undefined) throw new Error('no app');

      // Exactly what `mcpAppDocumentResponse` makes of the saved copy, with the tool's policy.
      const saved = resolveAttachmentPathById({
        attachmentsDir: join(stateDir, 'userdata', 'attachments'),
        attachmentId: app.attachmentId,
      });
      if (saved === null) throw new Error('no saved path');
      const expected = mcpAppDocumentResponse({
        html: readFileSync(saved, 'utf8'),
        csp: { connectDomains: ['https://catalog-portal.sprocket.example'] },
      });
      const served = await fetchRaw(socketPath, 'GET', documentPath(drawing, app.attachmentId));
      expect(served.status).toBe(200);
      expect(served.text).toBe(expected.body);
      expect(served.text).toContain('Sprocket scrape');
      for (const [name, value] of Object.entries(expected.headers)) {
        expect(served.headers[name.toLowerCase()]).toBe(value);
      }
      expect(served.headers['content-security-policy']).toContain(
        'connect-src https://catalog-portal.sprocket.example',
      );

      // Every session shares the attachments folder: another session's thread names no such
      // document, so it gets none, and neither does an id no row names, nor a closed session.
      const refusedWith = async (method: string, path: string, status: number) => {
        const answer = await fetchRaw(socketPath, method, path);
        expect(answer.status).toBe(status);
        expect(answer.text).not.toContain('Sprocket scrape');
        return answer;
      };
      const none = await refusedWith('GET', documentPath(other, app.attachmentId), 404);
      expect(readMachineRefusal(JSON.parse(none.text))).toMatchObject({
        ok: true,
        value: { error: `Session ${other} has no app document ${app.attachmentId}.` },
      });
      await refusedWith('GET', documentPath(drawing, `${app.attachmentId}0`), 404);
      await refusedWith('GET', documentPath('session-sprocket-never', app.attachmentId), 404);
      await refusedWith('POST', documentPath(drawing, app.attachmentId), 405);
      await refusedWith('GET', `${documentPath(drawing, app.attachmentId)}/more`, 404);
      expect((await call(socketPath, 'DELETE', `${MACHINE_SESSIONS_PATH}/${drawing}`)).status).toBe(
        204,
      );
      await refusedWith('GET', documentPath(drawing, app.attachmentId), 404);
      expect(await stopMachine(started)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );
  it.each([
    { server: 'a stand-in of its listings and documents', live: false },
    // The sessions get the host's real server, and the replay's CLI reaches it over HTTP with the
    // token Claude's adapter was issued: the documents drawn are what `/mcp` answered.
    { server: "the host's own, on its loopback port", live: true },
  ])(
    "draws Consola's own apps: a t3-code tool's ui:// document captured, saved and served with no domain in its policy ($server)",
    async ({ live }) => {
      const scope = await Effect.runPromise(Scope.make());
      onTestFinished(() => Effect.runPromise(Scope.close(scope, Exit.void)));
      const replay = await Effect.runPromise(
        loadReplay(MCP_APP_REPLAY_FIXTURE).pipe(Scope.provide(scope)),
      );
      const model = replay.variant.modelSelection.model;
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const bin = folder('mh-clis-');
      const record = join(bin, 'calls.tsv');
      writeFileSync(record, '');
      writeFakeClis(bin, record, ['claude']);
      const harness = {
        id: 'sprocket',
        driverId: 'claude',
        binaryPath: join(bin, 'claude'),
        configDir: join(machine.home(), '.claude-sprocket'),
        extraArgs: [],
      };
      const sessionId = 'session-sprocket-consola-apps';
      // The fixture's two calls become Consola's: the checkout's changes, then a handover.
      const calls = join(folder('mh-apps-'), 'calls.json');
      writeFileSync(
        calls,
        JSON.stringify({
          calls: [
            {
              tool: 'consola_show_changes',
              changes: {
                diff: 'diff --git a/catalog.ts b/catalog.ts\n@@ -1 +1 @@\n-old\n+<b>new</b>\n',
                numstat: '1\t1\tcatalog.ts\0',
                untracked: '',
                base: 'HEAD',
              },
            },
            {
              tool: 'consola_write_artifact',
              arguments: { content: 'Next: ship the catalog.' },
            },
          ],
        }),
      );
      const started = await startMachine(stateDir, socketPath, MCP_APP_REPLAY_FIXTURE, {
        CONSOLA_TEST_CONSOLA_APP: calls,
        ...(live ? { CONSOLA_TEST_CONSOLA_APP_LIVE: '1' } : {}),
      });
      expect(
        (
          await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
            sessionId,
            cwd: replay.cwd,
            harness,
            model,
            folderAnswer: 'yes',
          })
        ).status,
      ).toBe(201);
      const projection = await converse(
        socketPath,
        { sessionId, harness: 'claude', cwd: replay.cwd },
        replay.text,
        { instanceId: 'harness-sprocket', model } as ModelSelection,
      );
      const apps = projection.turnItems.flatMap((item) => {
        if (item.type !== 'dynamic_tool') return [];
        const app = mcpAppFromToolItem(item);
        return app === undefined ? [] : [app];
      });
      expect(apps.map((app) => [app.server, app.tool, app.resourceUri])).toEqual([
        ['t3-code', 'consola_show_changes', 'ui://consola/changes.html'],
        ['t3-code', 'consola_write_artifact', 'ui://consola/artifact.html'],
      ]);
      // Each row read whole, as an app's frame reads it (`drawn-call`): the tool's own result
      // beside its app, its text for the model and its structure for the app.
      const appItems = projection.turnItems.filter(
        (item) => item.type === 'dynamic_tool' && mcpAppFromToolItem(item) !== undefined,
      );
      const results = await withSession(socketPath, sessionId, (client) =>
        Effect.forEach(appItems, (item) =>
          client.client[ORCHESTRATION_V2_WS_METHODS.getTurnItem]({
            threadId: ThreadId.make(sessionId),
            itemId: item.id,
          }).pipe(
            Effect.map(({ item: read }) =>
              read?.type === 'dynamic_tool'
                ? (read.output as { readonly result?: unknown } | null)?.result
                : undefined,
            ),
          ),
        ),
      );
      expect(results).toEqual([
        {
          content: [
            {
              type: 'text',
              text: '1 file changed against HEAD, +1 -1; 0 untracked.\n\ndiff --git a/catalog.ts b/catalog.ts\n@@ -1 +1 @@\n-old\n+<b>new</b>',
            },
          ],
          structuredContent: {
            base: 'HEAD',
            files: [{ path: 'catalog.ts', added: 1, removed: 1 }],
            untracked: [],
            diff: 'diff --git a/catalog.ts b/catalog.ts\n@@ -1 +1 @@\n-old\n+<b>new</b>\n',
            truncated: false,
          },
        },
        {
          content: [
            {
              type: 'text',
              text: 'Wrote the artifact "handover" (23 bytes). The person sees it drawn in the conversation.',
            },
          ],
          structuredContent: { name: 'handover', bytes: 23, content: 'Next: ship the catalog.' },
        },
      ]);
      for (const [app, html] of [
        [apps[0], CHANGES_APP_HTML],
        [apps[1], ARTIFACT_APP_HTML],
      ] as const) {
        if (app === undefined) throw new Error('no app');
        expect(app.csp).toBeUndefined();
        const served = await fetchRaw(
          socketPath,
          'GET',
          `${MACHINE_SESSIONS_PATH}/${sessionId}/${APP_DOCUMENTS_SEGMENT}/${app.attachmentId}`,
        );
        expect(served.status).toBe(200);
        // Consola's own document, under the strictest policy an app can have.
        const saved = resolveAttachmentPathById({
          attachmentsDir: join(stateDir, 'userdata', 'attachments'),
          attachmentId: app.attachmentId,
        });
        if (saved === null) throw new Error('no saved path');
        expect(readFileSync(saved, 'utf8')).toContain(html.slice('<!doctype html>'.length));
        expect(served.text).toBe(
          mcpAppDocumentResponse({ html: readFileSync(saved, 'utf8'), csp: undefined }).body,
        );
        expect(served.headers['content-security-policy']).toContain("connect-src 'none'");
      }
      expect(await stopMachine(started)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );
});
