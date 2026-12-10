// @effect-diagnostics nodeBuiltinImport:off - It builds the machine host's bundle and runs it with node.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORCHESTRATION_V2_WS_METHODS, ThreadId } from '@consola/conversation';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Stream from 'effect/Stream';
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test';
import {
  CLAUDE_CODE_EXECUTABLES,
  currentTarget,
  MACHINE_RUN_TIME_PACKAGES,
  stageMachineHost,
} from '../../scripts/stage-machine.ts';
import { isolateMachine } from '../testing/machine.ts';
import { sendMessage, statuses } from '../testing/replay.ts';
import { connectMachineSession } from '../testing/hostClient.ts';
import type { HostClient } from '../testing/hostClient.ts';
import { MACHINE_SESSIONS_PATH } from './core/requests.ts';

/**
 * The machine host as the desktop app will run it: the files `scripts/bundle-machine.ts` writes,
 * laid out with the packages they load as the installer carries them (`scripts/stage-machine.ts`,
 * 42.34), on a machine of the test's own (fake CLIs first on the PATH).
 */
const machine = isolateMachine();

const PACKAGE = join(import.meta.dirname, '..', '..');
const DIST = join(PACKAGE, 'dist', 'machine');
const METAFILE = join(DIST, 'consola-machine-host.meta.json');
const SDK = '@anthropic-ai/claude-agent-sdk';
/** `ws`'s optional helpers, required inside a `try`, which nothing carries. */
const OPTIONAL_REQUIRES = ['bufferutil', 'utf-8-validate'];
const BUILD_TIMEOUT_MS = 240_000;
const TEST_TIMEOUT_MS = 150_000;

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const folder = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

beforeAll(() => {
  const built = spawnSync(process.execPath, [join(PACKAGE, 'scripts', 'bundle-machine.ts')], {
    encoding: 'utf8',
  });
  if (built.status !== 0) throw new Error(`bundle-machine failed: ${built.stderr}`);
}, BUILD_TIMEOUT_MS);

type Metafile = {
  readonly inputs: Record<string, unknown>;
  readonly outputs: Record<
    string,
    { readonly imports: ReadonlyArray<{ readonly path: string; readonly external?: boolean }> }
  >;
};

/** The machine host as the installer carries it, for this machine, but `without` packages. */
const appFolder = (without: readonly string[] = []): string => {
  const app = join(folder('mh-app-'), 'machine-host');
  stageMachineHost({ out: app, target: currentTarget() });
  for (const name of without) rmSync(join(app, 'node_modules', name), { recursive: true });
  return app;
};

/** Every path under `dir`, relative to it, with whether each is a link. */
const tree = (dir: string, prefix = ''): Array<{ path: string; link: boolean }> =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    const relative = prefix === '' ? name : `${prefix}/${name}`;
    const stat = lstatSync(path);
    return [
      { path: relative, link: stat.isSymbolicLink() },
      ...(stat.isDirectory() ? tree(path, relative) : []),
    ];
  });

const offlineState = (): string => {
  const stateDir = folder('mh-state-');
  mkdirSync(join(stateDir, 'userdata'));
  writeFileSync(
    join(stateDir, 'userdata', 'settings.json'),
    JSON.stringify({ enableProviderUpdateChecks: false }),
  );
  return stateDir;
};

/** The test's environment less `NODE_PATH`, with which a bundle finds the workspace's store. */
const installedEnv = (): NodeJS.ProcessEnv => {
  const { NODE_PATH: _workspaceStore, ...env } = process.env;
  return env;
};

const run = (app: string, stateDir: string, socketPath: string): ChildProcess =>
  spawn(
    process.execPath,
    [join(app, 'consola-machine-host.mjs'), '--state-dir', stateDir, '--socket', socketPath],
    { cwd: app, env: installedEnv(), stdio: ['ignore', 'pipe', 'pipe'] },
  );

const exited = (child: ChildProcess) =>
  new Promise<{ readonly code: number | null; readonly stderr: string }>((resolve) => {
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once('exit', (code) => resolve({ code, stderr }));
  });

/** Starts the machine host from `app` and waits for its ready line. */
const started = async (app: string) => {
  const socketPath = join(folder('mh-'), 's', 'host.sock');
  const child = run(app, offlineState(), socketPath);
  const end = exited(child);
  const ready = await new Promise<string>((resolve, reject) => {
    let stdout = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.includes('\n')) resolve(stdout.split('\n')[0] ?? '');
    });
    void end.then(({ code, stderr }) => reject(new Error(`exited ${code}: ${stderr}`)));
  });
  expect(JSON.parse(ready)).toEqual({ type: 'ready', socket: socketPath });
  return { child, end, socketPath };
};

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

/**
 * Opens a Claude session on a harness record that pins nothing (so its CLI is the `claude` on the
 * PATH), sends it a message and answers the error its failed run ends with. The folder is a fresh
 * one no CLI trusts, so the person's answer for it decides the instance (CON-234): yes, unless
 * `folderAnswer` says no.
 */
const failedTurn = async (socketPath: string, folderAnswer: 'yes' | 'no' = 'yes') => {
  const sessionId = 'session-sprocket-claude';
  const cwd = folder('mh-cwd-');
  const opened = await call(socketPath, 'POST', MACHINE_SESSIONS_PATH, {
    sessionId,
    cwd,
    harness: { id: 'claude', driverId: 'claude', extraArgs: [] },
    folderAnswer,
  });
  expect(opened).toMatchObject({
    status: 201,
    json: { instanceId: folderAnswer === 'yes' ? 'harness-claude' : 'nofolder-claude' },
  });
  return Effect.runPromise(
    Effect.scoped(
      connectMachineSession(socketPath, sessionId).pipe(
        Effect.flatMap((client) =>
          Effect.gen(function* () {
            const first = yield* projectionOf(client, sessionId);
            yield* client.client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
              sendMessage(
                { sessionId, harness: 'claude', cwd },
                'Say hello to Sprocket.',
                first.thread.modelSelection,
              ),
            );
            for (;;) {
              const projection = yield* projectionOf(client, sessionId);
              const error = projection.turnItems.find((item) => item.type === 'error');
              if (statuses(projection).includes('failed') && error?.type === 'error') {
                return error.failure.message;
              }
              yield* Effect.sleep(Duration.millis(100));
            }
          }),
        ),
        Effect.timeout(Duration.seconds(60)),
      ),
    ),
  );
};

describe('the machine host bundle', () => {
  it('is the machine host and the history worker, holding neither the session program nor the runner, and no closed-source SDK', () => {
    const metafile = JSON.parse(readFileSync(METAFILE, 'utf8')) as Metafile;
    const inputs = Object.keys(metafile.inputs);
    expect(inputs.some((input) => input.endsWith('src/machine/main.ts'))).toBe(true);
    for (const refused of [
      'src/session/',
      'apps/runner/',
      'packages/sandbox/',
      'e2b',
      'claude-agent-sdk',
      'harness-cursor',
      '@cursor/sdk',
      'harness-antigravity',
    ]) {
      expect(inputs.filter((input) => input.includes(refused))).toEqual([]);
    }
    const external = new Set(
      Object.values(metafile.outputs)
        .flatMap((output) => output.imports)
        .filter((entry) => entry.external === true && !isBuiltin(entry.path))
        .map((entry) => entry.path),
    );
    // Only what the installer carries beside it, and `ws`'s optional helpers.
    expect([...external].sort()).toEqual(
      [SDK, ...OPTIONAL_REQUIRES].filter((name) => external.has(name)).sort(),
    );
    expect(external.has(SDK)).toBe(true);
  });

  it('is staged as the installer carries it: real files, the SDK beside it, and none of its own Claude Code executables', () => {
    const app = appFolder();
    const paths = tree(app);
    expect(paths.filter(({ link }) => link)).toEqual([]);
    expect(paths.filter(({ path }) => path.endsWith('.meta.json'))).toEqual([]);
    // Every package in `node_modules`, scoped ones by their whole name.
    const packages = paths
      .map(({ path }) => path.split('/'))
      .filter(
        ([top, first, ...rest]) =>
          top === 'node_modules' && rest.length === (first?.startsWith('@') ? 1 : 0),
      )
      .map((parts) => parts.slice(1).join('/'));
    for (const name of MACHINE_RUN_TIME_PACKAGES) expect(packages).toContain(name);
    expect(packages.filter((name) => CLAUDE_CODE_EXECUTABLES.test(name))).toEqual([]);
    expect(existsSync(join(app, 'node_modules', SDK, 'sdk.mjs'))).toBe(true);
    const manifest = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(Object.keys(manifest.dependencies).sort()).toEqual(
      [...MACHINE_RUN_TIME_PACKAGES].sort(),
    );
  });

  it(
    'starts from a folder holding it and the packages beside it, listens on its socket and stops on SIGTERM',
    async () => {
      const { child, end, socketPath } = await started(appFolder());
      expect(lstatSync(socketPath).mode & 0o777).toBe(0o600);
      const listed = await call(socketPath, 'GET', MACHINE_SESSIONS_PATH);
      expect(listed.json).toEqual({ sessions: [] });
      child.kill('SIGTERM');
      expect((await end).code).toBe(0);
      expect(existsSync(socketPath)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'starts without loading the Claude Agent SDK, and cannot run a Claude turn without it beside it',
    async () => {
      const { child, end, socketPath } = await started(appFolder([SDK]));
      const message = await failedTurn(socketPath);
      expect(message).toContain('could not start this turn');
      expect(
        machine.calls().filter((cli) => cli.cli === 'claude' && cli.args.includes('stream-json')),
      ).toEqual([]);
      child.kill('SIGTERM');
      const { code, stderr } = await end;
      expect(code).toBe(0);
      expect(stderr).toContain(SDK);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "runs a Claude turn through the SDK it carries, on the person's own claude",
    async () => {
      const { child, end, socketPath } = await started(appFolder());
      const message = await failedTurn(socketPath);
      // The fake `claude` on the PATH ran, as the SDK runs it, and exited 1 as fakes do.
      expect(message).toMatch(/^Claude Code process exited with code 1 before it started\./);
      const sdkRuns = machine
        .calls()
        .filter((cli) => cli.cli === 'claude' && cli.args.includes('stream-json'));
      expect(sdkRuns.length).toBeGreaterThan(0);
      child.kill('SIGTERM');
      expect((await end).code).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "hands a no's Claude turn the user's setting source alone, through the SDK it carries",
    async () => {
      const { child, end, socketPath } = await started(appFolder());
      expect(await failedTurn(socketPath, 'no')).toMatch(
        /^Claude Code process exited with code 1 before it started\./,
      );
      // On `nofolder-claude` the production composition hands the CLI `--setting-sources=user`,
      // and no other sources, on every run the SDK starts.
      const sources = machine
        .calls()
        .filter((cli) => cli.cli === 'claude' && cli.args.includes('stream-json'))
        .map((cli) => cli.args.split(' ').filter((arg) => arg.startsWith('--setting-sources')));
      expect(sources.length).toBeGreaterThan(0);
      for (const named of sources) expect(named).toEqual(['--setting-sources=user']);
      child.kill('SIGTERM');
      expect((await end).code).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'says in words that Claude Code is not installed when the Mac has no claude',
    async () => {
      machine.withoutCli('claude');
      const { child, end, socketPath } = await started(appFolder());
      expect(await failedTurn(socketPath)).toBe(
        "Claude Code is not installed on the PATH (no `claude` there). Install Claude Code, or set this harness's binary path to your `claude`, then send the message again.",
      );
      expect(machine.calls().filter((cli) => cli.cli === 'claude')).toEqual([]);
      child.kill('SIGTERM');
      expect((await end).code).toBe(0);
    },
    TEST_TIMEOUT_MS,
  );
});
