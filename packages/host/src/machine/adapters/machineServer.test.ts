// @effect-diagnostics nodeBuiltinImport:off - It starts the machine host with node and talks to it over its Unix socket.
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORCHESTRATION_V2_WS_METHODS, ThreadId } from '@consola/conversation';
import type { ModelSelection, OrchestrationV2ThreadProjection } from '@consola/conversation';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import { afterEach, describe, expect, it, onTestFinished } from 'vite-plus/test';
import type { SessionSpec } from '../../core/sessionSpec.ts';
import { isolateMachine, readCalls, writeFakeClis } from '../../testing/machine.ts';
import { loadReplay, sendMessage, statuses } from '../../testing/replay.ts';
import { connectMachineSession } from '../../testing/t3Client.ts';
import type { T3Client } from '../../testing/t3Client.ts';
import { MACHINE_SESSIONS_PATH } from '../core/requests.ts';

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
const startMachine = (stateDir: string, socketPath: string, fixture = 'simple') =>
  new Promise<Started>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [REPLAY_MACHINE, fixture, 'full-access', '--state-dir', stateDir, '--socket', socketPath],
      { env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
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
    child.once('exit', (code) => reject(new Error(`exited ${code}: ${stderr}`)));
  });

const stopMachine = ({ child }: Started) =>
  new Promise<number | null>((resolve) => {
    child.removeAllListeners('exit');
    child.once('exit', (code) => resolve(code));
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

/** The thread's projection, as the first item of a fresh subscription carries it. */
const projectionOf = (client: T3Client, sessionId: string) =>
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
  use: (client: T3Client) => Effect.Effect<A, E>,
) =>
  Effect.runPromise(
    Effect.scoped(
      connectMachineSession(socketPath, sessionId).pipe(
        Effect.flatMap(use),
        Effect.timeout(Duration.seconds(90)),
      ),
    ),
  );

/** Sends the fixture's message on the session's instance and waits for its run to complete. */
const converse = (
  socketPath: string,
  spec: SessionSpec,
  text: string,
  modelSelection: ModelSelection,
) =>
  withSession(socketPath, spec.sessionId, (client) =>
    Effect.gen(function* () {
      yield* client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
        sendMessage(spec, text, modelSelection),
      );
      for (;;) {
        const projection = yield* projectionOf(client, spec.sessionId);
        if (statuses(projection).includes('completed')) return projection;
        yield* Effect.sleep(Duration.millis(100));
      }
    }),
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
        open: { sessionId: `session-sprocket-${harness.id}`, cwd: replay.cwd, harness, model },
        modelSelection: { instanceId: `harness-${harness.id}`, model } as ModelSelection,
      })) satisfies ReadonlyArray<{ spec: SessionSpec }>;

      const first = await startMachine(stateDir, socketPath);
      expect(lstatSync(socketPath).mode & 0o777).toBe(0o600);
      for (const session of sessions) {
        const opened = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, session.open);
        expect(opened).toMatchObject({ status: 201, json: { sessionId: session.spec.sessionId } });
      }
      // Opening an open session again answers it as it is.
      const again = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, sessions[0]?.open);
      expect(again.status).toBe(201);
      const listed = await call(socketPath, 'GET', MACHINE_SESSIONS_PATH);
      expect(listed.json).toEqual({
        sessions: sessions.map((session) => ({
          sessionId: session.spec.sessionId,
          harnessId: session.open.harness.id,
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
        sessions: [{ sessionId: sessions[1]?.spec.sessionId, harnessId: 'work', cwd: replay.cwd }],
      });
      expect(await stopMachine(second)).toBe(0);

      // Each record's own binary ran with that record's config folder, and no other's; nothing ran
      // the `claude` on the PATH. What did run from the PATH is Codex's installation service,
      // which runs `codex --version` as the production composition is built (`isolateMachine`
      // checks every such call saw no config folder).
      for (const harness of harnesses) {
        const calls = readCalls(records.get(harness.id) ?? '');
        expect(calls.length).toBeGreaterThan(0);
        for (const cli of calls) {
          expect(cli).toMatchObject({ home: machine.home(), claudeConfigDir: harness.configDir });
        }
      }
      expect(machine.calls().filter((call) => call.cli !== 'codex')).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses a harness it does not run, and a body that is not an open request',
    async () => {
      const stateDir = offlineState();
      const socketPath = join(folder('mh-'), 's', 'host.sock');
      const started = await startMachine(stateDir, socketPath);
      const antigravity = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
        sessionId: 'session-sprocket-agy',
        cwd: stateDir,
        harness: { id: 'agy', driverId: 'antigravity', extraArgs: [] },
      });
      expect(antigravity.status).toBe(409);
      expect(JSON.stringify(antigravity.json)).toMatch(/does not run/);
      const bad = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, { sessionId: 'x' });
      expect(bad.status).toBe(400);
      expect((await call(socketPath, 'GET', '/.well-known/t3/environment')).status).toBe(404);
      expect(await stopMachine(started)).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );
});
