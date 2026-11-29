// @effect-diagnostics nodeBuiltinImport:off - It builds the machine host's bundle and runs it with node.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { createRequire, isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test';
import { isolateMachine } from '../testing/machine.ts';

/**
 * The machine host as the desktop app will run it: the files `scripts/bundle-machine.ts` writes,
 * run from a folder of their own with the packages the installer carries beside them (42.34),
 * on a machine of the test's own (fake CLIs first on the PATH).
 */
isolateMachine();

const PACKAGE = join(import.meta.dirname, '..', '..');
const DIST = join(PACKAGE, 'dist', 'machine');
const BUNDLE = join(DIST, 'consola-machine-host.mjs');
const HISTORY_WORKER = join(DIST, 'claude-history-worker.mjs');
const METAFILE = join(DIST, 'consola-machine-host.meta.json');
const SDK = '@anthropic-ai/claude-agent-sdk';
/** What the bundle loads from beside it, which the installer carries. */
const RUN_TIME_PACKAGES = [SDK, '@ff-labs/fff-node', 'ffi-rs'];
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

/** Where `name` is installed for the workspace package at `from`, as a real path. */
const installedFor = (from: string, name: string): string =>
  dirname(realpathSync(createRequire(join(from, 'package.json')).resolve(`${name}/package.json`)));

/**
 * A folder as the installer lays the machine host out: the two files and, but `without`, the
 * packages it loads from beside it, each the workspace's own, in `node_modules`.
 */
const appFolder = (without: readonly string[] = []): string => {
  const app = folder('mh-app-');
  copyFileSync(BUNDLE, join(app, 'consola-machine-host.mjs'));
  copyFileSync(HISTORY_WORKER, join(app, 'claude-history-worker.mjs'));
  const fff = installedFor(join(PACKAGE, '..', 'orchestration'), '@ff-labs/fff-node');
  const installed: Record<string, string> = {
    // The SDK exports no `package.json`: its folder is the harness's link to it.
    [SDK]: realpathSync(join(PACKAGE, '..', 'harness-claude', 'node_modules', SDK)),
    '@ff-labs/fff-node': fff,
    'ffi-rs': installedFor(fff, 'ffi-rs'),
  };
  for (const name of RUN_TIME_PACKAGES.filter((candidate) => !without.includes(candidate))) {
    const target = installed[name] ?? '';
    mkdirSync(dirname(join(app, 'node_modules', name)), { recursive: true });
    symlinkSync(target, join(app, 'node_modules', name));
  }
  return app;
};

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

describe('the machine host bundle', () => {
  it('is the machine host and the history worker, holding neither the session program nor the runner, and no closed-source SDK', () => {
    const metafile = JSON.parse(readFileSync(METAFILE, 'utf8')) as Metafile;
    const inputs = Object.keys(metafile.inputs);
    expect(inputs.some((input) => input.endsWith('src/machine/main.ts'))).toBe(true);
    for (const refused of [
      'src/session/',
      'src/bin.ts',
      'packages/runner/',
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

  it(
    'starts from a folder holding it and the packages beside it, listens on its socket and stops on SIGTERM',
    async () => {
      const app = appFolder();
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
      expect(lstatSync(socketPath).mode & 0o777).toBe(0o600);
      const listed = await new Promise<string>((resolve, reject) => {
        const req = request({ socketPath, path: '/machine/sessions' }, (response) => {
          let body = '';
          response.on('data', (chunk: Buffer) => {
            body += chunk.toString();
          });
          response.on('end', () => resolve(body));
        });
        req.once('error', reject);
        req.end();
      });
      expect(JSON.parse(listed)).toEqual({ sessions: [] });
      child.kill('SIGTERM');
      expect((await end).code).toBe(0);
      expect(existsSync(socketPath)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not start without the Claude Agent SDK beside it',
    async () => {
      const app = appFolder([SDK]);
      const child = run(app, offlineState(), join(folder('mh-'), 's', 'host.sock'));
      const { code, stderr } = await exited(child);
      expect(code).not.toBe(0);
      expect(stderr).toContain(SDK);
    },
    TEST_TIMEOUT_MS,
  );
});
