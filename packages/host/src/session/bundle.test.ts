// @effect-diagnostics nodeBuiltinImport:off - It builds the host's bundle and runs it with node, and runs the sandbox's start script with sh.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { createRequire, isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Queue from 'effect/Queue';
import { REDACTED, readSessionLine } from '@consola/runner-protocol';
import { afterEach, beforeAll, describe, expect, it } from 'vite-plus/test';
import { lookAt, ownUid } from '../adapters/socketPath.ts';
import { decideSocketFolder } from '../core/socketPath.ts';
import { printedRecord } from '../testing/conversationRecord.ts';
import { isolateMachine } from '../testing/machine.ts';

/**
 * The host as the `consola-session` sandbox template runs it: the ESM files `scripts/bundle.ts`
 * writes (the host, and t3's Claude history worker beside it), the template's definition, and its
 * start script (`sandbox-template/`), which clones the session's repository and runs the host.
 * Each test runs on a machine of its own (`./testing/machine.ts`): a temporary home and fake CLIs
 * first on the PATH.
 */
const machine = isolateMachine();

const PACKAGE = join(import.meta.dirname, '..', '..');
const BUNDLE_SCRIPT = join(PACKAGE, 'scripts', 'bundle.ts');
/** The session host's bundle: the files `scripts/bundle.ts` writes, as the template holds them. */
const DIST = join(PACKAGE, 'dist', 'session');
const BUNDLE = join(DIST, 'consola-host.mjs');
const HISTORY_WORKER = join(DIST, 'claude-history-worker.mjs');
const METAFILE = join(DIST, 'consola-host.meta.json');
/** What the bundle requires at run time from beside it, which the template installs there. */
const RUN_TIME_PACKAGES = ['@ff-labs/fff-node', 'ffi-rs'];
const TEMPLATE = join(PACKAGE, 'sandbox-template');
const START_SCRIPT = join(TEMPLATE, 'consola-session-start');
const FINISH_SCRIPT = join(TEMPLATE, 'consola-session-finish');
const FOLLOW_SCRIPT = join(TEMPLATE, 'consola-session-follow');
const GH_WRAPPER = join(TEMPLATE, 'gh');

/** Building the bundle and starting it (t3 loading, its drivers hydrating) take seconds. */
const BUILD_TIMEOUT_MS = 240_000;
const LINE_TIMEOUT = Duration.seconds(60);
const TEST_TIMEOUT_MS = 150_000;

/** Folders a test made, removed after it. */
const made: string[] = [];
const folder = (prefix: string): string => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};

/** Hosts still running when a test ends are killed. */
const running = new Set<ChildProcess>();

/** Loopback stub servers a test started, closed after it. */
const servers = new Set<Server>();

afterEach(async () => {
  for (const child of running) child.kill('SIGKILL');
  running.clear();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  servers.clear();
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Exited = { readonly code: number | null; readonly signal: NodeJS.Signals | null };

/** A bundle a test started: its stdout lines as they arrive, its stderr, and how it ended. */
type Started = {
  readonly printed: readonly string[];
  readonly next: () => Promise<string>;
  readonly stderr: () => string;
  readonly exited: Promise<Exited>;
  readonly signal: (signal: NodeJS.Signals) => void;
};

/**
 * The test machine's environment less `NODE_PATH`, which pnpm sets for the scripts it runs (the
 * test runner among them): with it, a bundle would find packages in the workspace's store that
 * no sandbox has.
 */
const sandboxedEnv = (): NodeJS.ProcessEnv => {
  const { NODE_PATH: _workspaceStore, ...env } = process.env;
  return env;
};

/** Starts `node <script> <args>` with the test machine's environment. */
const startNode = (script: string, args: readonly string[]): Started => {
  // The machine's PATH holds only fake CLIs and /usr/bin:/bin, so node is named by its path.
  const child = spawn(process.execPath, [script, ...args], {
    env: sandboxedEnv(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running.add(child);
  const printed: string[] = [];
  const lines = Effect.runSync(Queue.unbounded<string, Cause.Done>());
  let buffered = '';
  let stderr = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffered += chunk;
    for (let newline = buffered.indexOf('\n'); newline !== -1; newline = buffered.indexOf('\n')) {
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      printed.push(line);
      Queue.offerUnsafe(lines, line);
    }
  });
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  const exited = new Promise<Exited>((resolve) => {
    child.on('exit', (code, signal) => {
      running.delete(child);
      Queue.endUnsafe(lines);
      resolve({ code, signal });
    });
  });
  const tail = () => `stderr:\n${stderr.slice(-4000)}`;
  const next = () =>
    Effect.runPromise(
      Queue.take(lines).pipe(
        Effect.catch(() => Effect.die(new Error(`the host ended first; ${tail()}`))),
        Effect.timeoutOrElse({
          duration: LINE_TIMEOUT,
          orElse: () => Effect.die(new Error(`no line from the host in time; ${tail()}`)),
        }),
      ),
    );
  return {
    printed,
    next,
    stderr: () => stderr,
    exited,
    signal: (signal) => child.kill(signal),
  };
};

/** Every line is one the runner reads as one of the host's (a `HostLine`). */
const expectOnlyHostLines = (printed: readonly string[]) => {
  for (const each of printed) {
    expect(readSessionLine(each), each).toMatchObject({ kind: 'host' });
  }
};

/** What esbuild says of the bundle (`scripts/bundle.ts` writes it beside the file). */
type Metafile = {
  readonly inputs: Readonly<Record<string, unknown>>;
  readonly outputs: Readonly<
    Record<
      string,
      {
        readonly imports: ReadonlyArray<{
          readonly path: string;
          readonly kind: string;
          readonly external?: boolean;
        }>;
        /** The entry it was built from, for an entry's own file. */
        readonly entryPoint?: string;
      }
    >
  >;
};

/**
 * `ws` requires its optional native helpers inside a `try`, and runs without them: the only
 * modules but Node's own the bundle names, and never installed.
 */
const OPTIONAL_REQUIRES = ['bufferutil', 'utf-8-validate'];

/**
 * Every module a bundled file requires by name as it runs, which esbuild leaves as calls in it
 * and its metafile does not list in full: `__require("…")` (a CommonJS `require` of a module it
 * did not bundle), and a call of each function made with `createRequire`, as t3 loads a package
 * from beside the running file (`requireForFff("@ff-labs/fff-node")`). A call written inside a
 * string (ajv's generated code) is not one.
 */
const runTimeRequiresOf = (text: string): string[] => {
  const escaped = (name: string) => name.replaceAll('$', String.raw`\$`);
  const makers = new Set(['createRequire']);
  for (const [, alias] of text.matchAll(/\bcreateRequire\s+as\s+([\w$]+)/g)) {
    if (alias !== undefined) makers.add(alias);
  }
  const made = new RegExp(
    `(?:^|[^\\w$.])([\\w$]+)\\s*=\\s*(?:/\\*\\s*@__PURE__\\s*\\*/\\s*)?(?:[\\w$]+\\.)?(?:${[...makers].map(escaped).join('|')})\\(`,
    'g',
  );
  const requirers = new Set(['__require']);
  for (const [, name] of text.matchAll(made)) if (name !== undefined) requirers.add(name);
  const targets = new Set<string>();
  for (const name of requirers) {
    const call = new RegExp(
      `(?:^|[^\\w$.'"\`])${escaped(name)}\\(\\s*(["'\`])([^"'\`]+)\\1\\s*\\)`,
      'g',
    );
    for (const [, , target] of text.matchAll(call)) if (target !== undefined) targets.add(target);
  }
  return [...targets].sort();
};

/** Where `name` is installed for the package in `from`, as a real path. */
const installedFor = (from: string, name: string): string =>
  dirname(realpathSync(createRequire(join(from, 'package.json')).resolve(`${name}/package.json`)));

/** The orchestration, which depends on fff-node: the bundle's copy of it is the orchestration's. */
const ORCHESTRATION = join(PACKAGE, '..', 'orchestration');

/**
 * A folder as the template's `/opt/consola`: the two files, and, unless `bare`, the packages the
 * bundle requires at run time, each the workspace's own (patched as pnpm installs it), in
 * `node_modules`. Nothing else of the workspace is reachable from it.
 */
const optFolder = ({ bare = false }: { readonly bare?: boolean } = {}): string => {
  const opt = folder('consola-host-opt-');
  copyFileSync(BUNDLE, join(opt, 'consola-host.mjs'));
  copyFileSync(HISTORY_WORKER, join(opt, 'claude-history-worker.mjs'));
  if (bare) return opt;
  const fff = installedFor(ORCHESTRATION, '@ff-labs/fff-node');
  const installed: Record<string, string> = {
    '@ff-labs/fff-node': fff,
    'ffi-rs': installedFor(fff, 'ffi-rs'),
  };
  for (const name of RUN_TIME_PACKAGES) {
    const target = installed[name];
    if (target === undefined) throw new Error(`${name} is not installed for t3`);
    mkdirSync(dirname(join(opt, 'node_modules', name)), { recursive: true });
    symlinkSync(target, join(opt, 'node_modules', name));
  }
  return opt;
};

/** t3's settings in a state folder of the test's, update checks off: the host asks no one online. */
const offlineStateDir = (): string => {
  const stateDir = folder('consola-host-bundle-state-');
  mkdirSync(join(stateDir, 'userdata'));
  writeFileSync(
    join(stateDir, 'userdata', 'settings.json'),
    JSON.stringify({ enableProviderUpdateChecks: false }),
  );
  return stateDir;
};

describe('the host bundle', () => {
  beforeAll(() => {
    const built = spawnSync(process.execPath, [BUNDLE_SCRIPT], {
      cwd: PACKAGE,
      encoding: 'utf8',
      timeout: BUILD_TIMEOUT_MS,
    });
    expect(built.status, `${built.stdout}\n${built.stderr}`).toBe(0);
  }, BUILD_TIMEOUT_MS);

  it("is the host and t3's history worker, each one ESM file that imports nothing but Node, with no Cursor SDK, no keyring and none of the runner's code", () => {
    const meta = JSON.parse(readFileSync(METAFILE, 'utf8')) as Metafile;
    expect(Object.keys(meta.outputs).sort()).toEqual([
      'dist/session/claude-history-worker.mjs',
      'dist/session/consola-host.mjs',
    ]);
    for (const [output, { imports }] of Object.entries(meta.outputs)) {
      expect(readFileSync(join(PACKAGE, output), 'utf8')).not.toContain('@cursor/sdk');
      expect(imports.length, output).toBeGreaterThan(0);
      for (const { path, kind, external } of imports) {
        expect(external, path).toBe(true);
        const allowed =
          isBuiltin(path) || (kind === 'require-call' && OPTIONAL_REQUIRES.includes(path));
        expect(allowed, `${output}: ${kind} ${path}`).toBe(true);
      }
    }
    // No harness the host does not register (Cursor's, and with it its SDK, Antigravity's, Grok's,
    // Kiro's, FX's, Muse's): the orchestration names none, and the host's driver list holds the
    // others. Claude's SDK is in it.
    const inputs = Object.keys(meta.inputs);
    expect(
      inputs.filter((input) =>
        /@cursor\/sdk|harness-(cursor|antigravity|grok|kiro|fx|muse)\//.test(input),
      ),
    ).toEqual([]);
    expect(inputs.some((input) => input.includes('@anthropic-ai/claude-agent-sdk/'))).toBe(true);
    // Its JavaScript, never its native Claude Code executables (`claude-agent-sdk-<platform>…`,
    // whatever platforms the SDK names next): the template runs its own `claude`.
    expect(inputs.filter((input) => input.includes('@anthropic-ai/claude-agent-sdk-'))).toEqual([]);
    // No keyring: t3 dropped the Antigravity usage reader that needed `@napi-rs/keyring` before
    // the last copy, and no Antigravity code is bundled (above).
    expect(inputs.filter((input) => input.includes('@napi-rs/keyring'))).toEqual([]);
    // None of the runner's code: the runner is a package of its own (`@consola/runner`), and
    // neither its sandboxes' interface nor E2B's SDK, which only it uses, is in the sandbox.
    expect(
      inputs.filter((input) =>
        /(^|\/)(runner|sandbox)\/(src|dist)\/|@consola\/(runner|sandbox)\/|\/node_modules\/e2b\//.test(
          input,
        ),
      ),
    ).toEqual([]);
    expect(inputs.some((input) => /(^|\/)runner-protocol\/dist\//.test(input))).toBe(true);
  });

  it("is the session host, from its own entry: of the host's code, the shared core and the session program, and no other program's", () => {
    const meta = JSON.parse(readFileSync(METAFILE, 'utf8')) as Metafile;
    expect(meta.outputs['dist/session/consola-host.mjs']?.entryPoint).toBe('src/session/main.ts');
    // The host's own files, as the metafile names them (from the package's folder).
    const own = Object.keys(meta.inputs).filter((input) => input.startsWith('src/'));
    // The session program: its entry, its wiring and its rings (the pass, the lines on stdout,
    // the idle exit, agent runs with their follow-ups)...
    expect(own).toEqual(
      expect.arrayContaining([
        'src/session/main.ts',
        'src/session/bin.ts',
        'src/session/core/pass.ts',
        'src/session/core/idle.ts',
        'src/session/adapters/sessionServer.ts',
        'src/session/adapters/stdoutEvents.ts',
        'src/session/adapters/followUpHttp.ts',
        'src/session/runtime/agentRun.ts',
      ]),
    );
    // ...over the shared core...
    expect(own).toEqual(
      expect.arrayContaining([
        'src/core/commandPolicy.ts',
        'src/runtime/threadRuntime.ts',
        'src/adapters/rpcServer.ts',
        // Consola's MCP server (`/mcp`) and its app tools, which every session serves.
        'src/core/consolaApps.ts',
        'src/runtime/consolaMcp.ts',
        'src/adapters/mcpHttp.ts',
      ]),
    );
    // ...and nothing else: no machine program (`src/machine/`, which has its own entry and
    // bundle), no test kit (`src/testing/`) and no test. The build refuses one too.
    expect(
      own.filter(
        (input) =>
          !/^src\/(core|runtime|adapters|session)\//.test(input) || /\.test\.ts$/.test(input),
      ),
    ).toEqual([]);
  });

  it("requires as it runs only Node's modules, the packages the template installs beside it and ws's optional helpers", () => {
    const requiredBy = (file: string) =>
      runTimeRequiresOf(readFileSync(file, 'utf8')).filter((name) => !isBuiltin(name));
    expect(requiredBy(BUNDLE)).toEqual([...RUN_TIME_PACKAGES, ...OPTIONAL_REQUIRES].sort());
    expect(requiredBy(HISTORY_WORKER)).toEqual([]);
    // The template installs the run-time packages, and leaves out ws's helpers.
    for (const name of OPTIONAL_REQUIRES) {
      expect(readFileSync(join(TEMPLATE, 'Dockerfile'), 'utf8')).not.toContain(name);
    }
  });

  it('reads what a bundle requires as it runs, however esbuild names the function', () => {
    expect(
      runTimeRequiresOf(
        [
          'import { createRequire as __consolaCreateRequire } from "node:module";',
          'import { createRequire as sX } from "node:module";',
          'const require = __consolaCreateRequire(import.meta.url);',
          'var a = __require("bufferutil");',
          'requireForFff = NodeModule4.createRequire(import.meta.url);',
          '({ FileFinder } = requireForFff("@ff-labs/fff-node"));',
          'var iX = sX(import.meta.url);',
          "iX('ffi-rs');",
          'Uj.code = \'require("ajv/dist/runtime/uri").default\';',
          'other("not-a-require");',
        ].join('\n'),
      ),
    ).toEqual(['@ff-labs/fff-node', 'bufferutil', 'ffi-rs']);
  });

  it.each(['claude', 'codex'])(
    'runs a %s session from a folder of its own to ready and dev-pass against fake CLIs, and exits 0 on SIGTERM',
    async (harness) => {
      const opt = optFolder();
      const cwd = folder('consola-host-bundle-acme-');
      const host = startNode(join(opt, 'consola-host.mjs'), [
        'session',
        '--dev',
        '--harness',
        harness,
        '--cwd',
        cwd,
        '--port',
        '0',
        '--state-dir',
        offlineStateDir(),
      ]);
      const ready = JSON.parse(await host.next());
      expect(ready).toEqual({ type: 'ready', port: expect.any(Number) });
      const devPass = JSON.parse(await host.next());
      expect(devPass).toEqual({
        type: 'dev-pass',
        pass: expect.any(String),
        expiresInSeconds: 43_200,
      });
      expect(host.stderr()).toContain(`consola-host: warning: turns in ${cwd} `);

      host.signal('SIGTERM');
      expect(await host.exited).toEqual({ code: 0, signal: null });
      const record = printedRecord(host.printed);
      expect(
        host.printed
          .filter((each) => !each.startsWith('{"type":"record-'))
          .map((each) => JSON.parse(each).type),
      ).toEqual(['ready', 'dev-pass']);
      expectOnlyHostLines(host.printed);
      // The session's record too, done as SIGTERM stops it.
      expect(record.inOrder).toBe(true);
      expect(record.head?.threadId).toBe('dev-session');
      expect(record.done).toEqual({ copy: 'whole', events: record.events.length, appDocuments: 0 });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'does not start without the packages it requires beside it, which the template installs',
    async () => {
      const host = startNode(join(optFolder({ bare: true }), 'consola-host.mjs'), [
        'session',
        '--dev',
        '--harness',
        'claude',
        '--cwd',
        folder('consola-host-bundle-acme-'),
        '--port',
        '0',
      ]);
      expect(await host.exited).toEqual({ code: 1, signal: null });
      expect(host.printed).toEqual([]);
      expect(host.stderr()).toContain("Cannot find module '@ff-labs/fff-node'");
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "runs t3's history worker from the same folder, reading a Claude conversation",
    () => {
      const opt = optFolder();
      const sessionId = '7d3c3b5e-0000-4000-8000-00000000ac3e';
      const projects = join(machine.home(), '.claude', 'projects', 'sprocket');
      mkdirSync(projects, { recursive: true });
      writeFileSync(
        join(projects, `${sessionId}.jsonl`),
        `${JSON.stringify({
          type: 'user',
          uuid: 'message-sprocket-1',
          sessionId,
          parentUuid: null,
          cwd: '/workspace/repo',
          timestamp: '2026-11-23T10:00:00Z',
          message: { role: 'user', content: 'Tidy the Sprocket catalog' },
        })}\n`,
      );
      const ran = spawnSync(
        process.execPath,
        [join(opt, 'claude-history-worker.mjs'), 'getSessionMessages', sessionId, '{}'],
        { encoding: 'utf8', env: sandboxedEnv() },
      );
      expect(ran.status, ran.stderr).toBe(0);
      expect(JSON.parse(ran.stdout)).toEqual([
        expect.objectContaining({
          type: 'user',
          uuid: 'message-sprocket-1',
          message: { role: 'user', content: 'Tidy the Sprocket catalog' },
        }),
      ]);
    },
    TEST_TIMEOUT_MS,
  );
});

describe('the consola-session template', () => {
  const dockerfile = () => readFileSync(join(TEMPLATE, 'Dockerfile'), 'utf8');

  it('is one stage of the instructions E2B builds', () => {
    const instructions = dockerfile()
      .split('\n')
      .filter((line) => /^[A-Z]+\s/.test(line))
      .map((line) => line.split(/\s/)[0]);
    expect(instructions.filter((name) => name === 'FROM')).toHaveLength(1);
    const built = [
      'FROM',
      'RUN',
      'COPY',
      'ADD',
      'WORKDIR',
      'USER',
      'ENV',
      'ARG',
      'CMD',
      'ENTRYPOINT',
    ];
    for (const name of instructions) expect(built, name).toContain(name);
  });

  it("pins Node 26.13.1, GitHub's CLI, both agent CLIs and t3's run-time packages, and its README names each", () => {
    const readme = readFileSync(join(TEMPLATE, 'README.md'), 'utf8');
    const pins: ReadonlyArray<readonly [string, RegExp]> = [
      ['Node', /node-v(\d+\.\d+\.\d+)-linux-x64\.tar\.xz/],
      ['GitHub CLI', /gh_(\d+\.\d+\.\d+)_linux_amd64\.tar\.gz/],
      ['Claude Code', /@anthropic-ai\/claude-code@(\d+\.\d+\.\d+)\s/],
      ['Codex', /@openai\/codex@(\d+\.\d+\.\d+)\s/],
      ['@ff-labs/fff-node', /@ff-labs\/fff-node@(\d+\.\d+\.\d+)\s/],
      ['@ff-labs/fff-bin-linux-x64-gnu', /@ff-labs\/fff-bin-linux-x64-gnu@(\d+\.\d+\.\d+)\s/],
      ['ffi-rs', /\sffi-rs@(\d+\.\d+\.\d+)\s/],
      ['@yuuang/ffi-rs-linux-x64-gnu', /@yuuang\/ffi-rs-linux-x64-gnu@(\d+\.\d+\.\d+)\s/],
    ];
    const versions = Object.fromEntries(
      pins.map(([name, pattern]) => [name, pattern.exec(dockerfile())?.[1] ?? null]),
    );
    expect(versions.Node).toBe('26.13.1');
    for (const [name, version] of Object.entries(versions)) {
      expect(version, name).not.toBeNull();
      expect(readme, name).toContain(`${version}`);
    }
    // E2B keeps an ARG as a variable of every command the sandbox runs.
    expect(dockerfile()).not.toMatch(/^ARG\s/m);
  });

  it('installs beside the bundle the run-time packages the workspace runs it with, fff-node patched as pnpm patches it', () => {
    const fff = installedFor(ORCHESTRATION, '@ff-labs/fff-node');
    const installed: Record<string, string> = {
      '@ff-labs/fff-node': fff,
      'ffi-rs': installedFor(fff, 'ffi-rs'),
    };
    for (const name of RUN_TIME_PACKAGES) {
      const { version } = JSON.parse(
        readFileSync(join(installed[name] ?? '', 'package.json'), 'utf8'),
      ) as { readonly version: string };
      expect(dockerfile(), name).toMatch(
        new RegExp(`\\s${name}@${version.replaceAll('.', String.raw`\.`)}\\s`),
      );
    }
    // The patch pnpm applies to that version, which the Dockerfile applies too.
    const workspace = readFileSync(join(PACKAGE, '..', '..', 'pnpm-workspace.yaml'), 'utf8');
    const { version } = JSON.parse(readFileSync(join(fff, 'package.json'), 'utf8')) as {
      readonly version: string;
    };
    expect(workspace).toContain(
      `'@ff-labs/fff-node@${version}': patches/@ff-labs__fff-node@${version}.patch`,
    );
    expect(dockerfile()).toContain('git apply /tmp/fff-node.patch');
    expect(dockerfile()).toMatch(
      /COPY consola-host\.mjs claude-history-worker\.mjs \/opt\/consola\//,
    );
  });

  it("unpacks Node whole, so the licence notices in it, npm's own packages' among them, stay", () => {
    const node = /^RUN curl [^\n]*node-v[^\n]*(?:\n [^\n]*)*/m.exec(dockerfile())?.[0] ?? '';
    expect(node).toContain('tar -xJf /tmp/node.tar.xz');
    expect(node).not.toContain('--exclude');
  });

  it("removes the base image's own Node before unpacking Node 26 where it was", () => {
    // e2bdev/base has Node 20 with npm 10 in /usr/local: unpacked over it, npm 10's files stay
    // among npm 11's and npm fails to start.
    const text = dockerfile();
    const removal = /^RUN rm -rf \/usr\/local\/lib\/node_modules[^\n]*(?:\n [^\n]*)*/m.exec(text);
    expect(removal?.[0]).toMatch(/\/usr\/local\/bin\/npm\b/);
    expect(removal?.[0]).toMatch(/\/usr\/local\/bin\/corepack\b/);
    expect(removal?.index ?? Number.POSITIVE_INFINITY).toBeLessThan(
      text.indexOf('tar -xJf /tmp/node.tar.xz'),
    );
  });

  it("allows Claude Code's postinstall, which puts its native build in place of a placeholder, and no other", () => {
    const install = /^RUN npm install --global[^\n]*(?:\n [^\n]*)*/m.exec(dockerfile())?.[0] ?? '';
    expect(install).toContain('@anthropic-ai/claude-code@');
    expect([...install.matchAll(/--allow-scripts=(\S+)/g)].map((match) => match[1])).toEqual([
      '@anthropic-ai/claude-code',
    ]);
  });

  it('pins a Claude Code no older than the one the bundled Agent SDK names, nor than any model t3 offers needs', () => {
    const claudeCode = /@anthropic-ai\/claude-code@(\d+\.\d+\.\d+)\s/.exec(dockerfile())?.[1];
    const claude = join(PACKAGE, 'node_modules', '@consola', 'harness-claude');
    const sdk = JSON.parse(
      readFileSync(
        join(
          dirname(
            realpathSync(
              createRequire(join(claude, 'package.json')).resolve('@anthropic-ai/claude-agent-sdk'),
            ),
          ),
          'package.json',
        ),
        'utf8',
      ),
    ) as { readonly claudeCodeVersion: string };
    const minimums: string[] = [];
    const visit = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      const { claudeCode } = value as { readonly claudeCode?: { readonly minVersion?: unknown } };
      if (typeof claudeCode?.minVersion === 'string') minimums.push(claudeCode.minVersion);
      for (const each of Object.values(value)) visit(each);
    };
    // The model manifest every harness reads its models from (harness-core's).
    const manifest = join(
      PACKAGE,
      'node_modules',
      '@consola',
      'harness-core',
      'src',
      'server',
      'model-manifest.json',
    );
    visit(JSON.parse(readFileSync(manifest, 'utf8')));
    expect(minimums.length).toBeGreaterThan(0);
    const parts = (version: string) => version.split('.').map(Number);
    const atLeast = (version: string, floor: string) => {
      const [a, b] = [parts(version), parts(floor)];
      for (let index = 0; index < 3; index += 1) {
        if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) > (b[index] ?? 0);
      }
      return true;
    };
    expect(claudeCode).toBeDefined();
    for (const floor of [sdk.claudeCodeVersion, ...minimums]) {
      expect(atLeast(claudeCode ?? '0.0.0', floor), `${claudeCode} against ${floor}`).toBe(true);
    }
    // The README says why it is not the SDK's own.
    const readme = readFileSync(join(TEMPLATE, 'README.md'), 'utf8');
    expect(readme).toContain(sdk.claudeCodeVersion);
  });

  it("writes no t3 settings, whose launch arguments would override the host's approval mode", () => {
    for (const file of [dockerfile(), readFileSync(START_SCRIPT, 'utf8')]) {
      expect(file).not.toMatch(/settings\.json|userdata|--state-dir/);
    }
  });
});

describe('consola-session-start', () => {
  const SESSION_ID = 'session-sprocket-7';
  const REPOSITORY = 'sprocket/catalog-portal';
  const RELAY_URL = 'https://relay.sprocket.test';
  /** 64-char base64url relay token as issued by the cloud API. */
  const RELAY_TOKEN = 'aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9dE1fG3hI5jK7lM9nO1pQ-_';
  /** Token with `/` and `+` so its URL-encoded form differs from its raw form. */
  const ENCODABLE_RELAY_TOKEN = 'consola_Sprocket/Relay+0123456789';
  const PASS_PUBLIC_KEY = generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'pem' })
    .toString();

  /** The real git, found on the machine's own folders (the fakes hold none). */
  const realGit = (): string => {
    const found = spawnSync('/bin/sh', ['-c', 'command -v git'], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin' },
    });
    return found.stdout.trim();
  };

  const writeScript = (dir: string, name: string, lines: readonly string[]) => {
    const file = join(dir, name);
    writeFileSync(file, ['#!/bin/sh', ...lines, ''].join('\n'));
    chmodSync(file, 0o755);
  };

  /**
   * A machine for the script: a folder of stand-ins first on the PATH (each recording its
   * arguments, one per line, to `<name>.args`), a dedicated HOME, and the workspace the script
   * clones into.
   */
  const scriptMachine = () => {
    const root = folder('consola-session-start-');
    const bin = join(root, 'bin');
    const home = join(root, 'home');
    const workspace = join(root, 'workspace');
    mkdirSync(bin);
    mkdirSync(home);
    mkdirSync(workspace);
    const record = (name: string) =>
      `for arg in "$@"; do printf '%s\\n' "$arg"; done > '${join(root, `${name}.args`)}'`;
    const argsOf = (name: string): string[] | null => {
      const file = join(root, `${name}.args`);
      return existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(0, -1) : null;
    };
    return { root, bin, home, workspace, record, argsOf };
  };

  const scriptEnv = (
    scripted: ReturnType<typeof scriptMachine>,
    env: Readonly<Record<string, string | undefined>> = {},
  ): NodeJS.ProcessEnv => {
    const variables: NodeJS.ProcessEnv = {
      HOME: scripted.home,
      PATH: `${scripted.bin}:${process.env.PATH ?? ''}`,
      GIT_CONFIG_NOSYSTEM: '1',
      CONSOLA_WORKSPACE: scripted.workspace,
      CONSOLA_SESSION_ID: SESSION_ID,
      CONSOLA_HARNESS: 'claude',
      CONSOLA_REPOSITORY: REPOSITORY,
      CONSOLA_PASS_PUBLIC_KEY: PASS_PUBLIC_KEY,
      CONSOLA_SESSION_IDLE_MINUTES: '10',
      CONSOLA_RELAY_URL: RELAY_URL,
      CONSOLA_RELAY_TOKEN: RELAY_TOKEN,
      ANTHROPIC_BASE_URL: `${RELAY_URL}/model/claude`,
      ANTHROPIC_AUTH_TOKEN: RELAY_TOKEN,
    };
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete variables[name];
      else variables[name] = value;
    }
    return variables;
  };

  /** Runs the script with `sh`, with a sandbox's variables (and `env` over them). */
  const runScript = (
    scripted: ReturnType<typeof scriptMachine>,
    env: Readonly<Record<string, string | undefined>> = {},
  ) => spawnSync('/bin/sh', [START_SCRIPT], { encoding: 'utf8', env: scriptEnv(scripted, env) });

  type ScriptResult = {
    readonly status: number | null;
    readonly stdout: string;
    readonly stderr: string;
    readonly pid: number | undefined;
  };

  /** Runs the script asynchronously so an in-process loopback HTTP relay stub can answer git. */
  const runScriptAsync = (
    scripted: ReturnType<typeof scriptMachine>,
    env: Readonly<Record<string, string | undefined>> = {},
  ): Promise<ScriptResult> =>
    new Promise((resolve, reject) => {
      const child = spawn('/bin/sh', [START_SCRIPT], {
        env: scriptEnv(scripted, env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      running.add(child);
      let stdout = '';
      let stderr = '';
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        stdout += chunk;
      });
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        stderr += chunk;
      });
      child.on('error', (error) => {
        running.delete(child);
        reject(error);
      });
      child.on('exit', (code) => {
        running.delete(child);
        resolve({ status: code, stdout, stderr, pid: child.pid });
      });
    });

  /** A git that clones as git would (an empty repository at the target) and is git otherwise. */
  const writeCloningGit = (scripted: ReturnType<typeof scriptMachine>) =>
    writeScript(scripted.bin, 'git', [
      'for arg in "$@"; do last="$arg"; done',
      'for arg in "$@"; do',
      '  if [ "$arg" = clone ]; then',
      `    ${scripted.record('git')}`,
      `    exec '${realGit()}' init -q "$last"`,
      '  fi',
      'done',
      `exec '${realGit()}' "$@"`,
    ]);

  /** A node that records how it was started, standing in for the host. */
  const writeRecordingNode = (scripted: ReturnType<typeof scriptMachine>) =>
    writeScript(scripted.bin, 'node', [scripted.record('node'), 'exit 0']);

  /** A node that delegates `-e` (for `say_failed`) to the real node and records host execs. */
  const writeRelayNode = (scripted: ReturnType<typeof scriptMachine>) =>
    writeScript(scripted.bin, 'node', [
      'if [ "$1" = -e ]; then',
      `  exec '${process.execPath}' "$@"`,
      'fi',
      scripted.record('node'),
      'exit 0',
    ]);

  const hostArgs = (scripted: ReturnType<typeof scriptMachine>, harness: string) => [
    '/opt/consola/consola-host.mjs',
    'session',
    '--session-id',
    SESSION_ID,
    '--harness',
    harness,
    '--cwd',
    join(scripted.workspace, 'repo'),
    '--bind',
    '0.0.0.0',
    '--port',
    '7420',
    '--pass-public-key',
    join(scripted.workspace, '.consola', 'pass-public-key.pem'),
    '--idle-minutes',
    '10',
    '--follow-socket',
    join(scripted.workspace, '.consola', 'host.sock'),
  ];

  const gitConfig = (repo: string, key: string): string =>
    spawnSync(realGit(), ['-C', repo, 'config', '--local', '--get', key], {
      encoding: 'utf8',
    }).stdout.trim();

  const PULL_REF = 'refs/pull/12/head';

  /**
   * A repository standing in for GitHub's, beside the workspace: `main`, and a pull request's
   * commit that only `refs/pull/12/head` names (so a clone does not have it).
   */
  const originWithPullRequest = (scripted: ReturnType<typeof scriptMachine>) => {
    const origin = join(scripted.root, 'origin');
    mkdirSync(origin);
    const git = (...args: string[]) =>
      spawnSync(
        realGit(),
        ['-c', 'user.name=Sprocket', '-c', 'user.email=sprocket@example.invalid', ...args],
        {
          cwd: origin,
          encoding: 'utf8',
          env: { PATH: '/usr/bin:/bin', HOME: machine.home(), GIT_CONFIG_NOSYSTEM: '1' },
        },
      );
    git('init', '-q', '-b', 'main');
    git('config', 'uploadpack.allowAnySHA1InWant', 'true');
    git('commit', '-q', '--allow-empty', '-m', 'main');
    const mainSha = git('rev-parse', 'HEAD').stdout.trim();
    git('checkout', '-q', '-b', 'pull-request');
    git('commit', '-q', '--allow-empty', '-m', 'the pull request');
    const sha = git('rev-parse', 'HEAD').stdout.trim();
    git('update-ref', PULL_REF, sha);
    git('checkout', '-q', 'main');
    git('branch', '-q', '-D', 'pull-request');
    return { origin, mainSha, sha };
  };

  type GitRelayRequest = {
    readonly method: string;
    readonly url: string;
    readonly authorization: string | undefined;
  };

  /**
   * A local loopback HTTP Smart Git server standing in for Consola's relay at `/git/<repo>.git/...`,
   * backed by real `git upload-pack --stateless-rpc` against `origin` and requiring
   * `Authorization: Bearer <expectedToken>`.
   */
  const startGitRelayStub = async (
    origin: string,
    expectedRepository: string,
    expectedToken: string,
  ): Promise<{
    readonly relayUrl: string;
    readonly requests: readonly GitRelayRequest[];
  }> => {
    const requests: GitRelayRequest[] = [];
    const prefix = `/git/${expectedRepository}.git/`;
    const server = createServer((req, res) => {
      const method = req.method ?? 'GET';
      const url = req.url ?? '/';
      const authorization = req.headers.authorization;
      requests.push({ method, url, authorization });

      if (authorization !== `Bearer ${expectedToken}`) {
        res.writeHead(401, { 'content-type': 'text/plain' });
        res.end('unauthorized');
        return;
      }

      const parsed = new URL(url, 'http://127.0.0.1');
      const gitProtocol = req.headers['git-protocol'];
      const gitEnv: NodeJS.ProcessEnv = {
        PATH: '/usr/bin:/bin',
        HOME: machine.home(),
        GIT_CONFIG_NOSYSTEM: '1',
      };
      if (typeof gitProtocol === 'string' && gitProtocol !== '') {
        gitEnv.GIT_PROTOCOL = gitProtocol;
      }

      if (
        method === 'GET' &&
        parsed.pathname === `${prefix}info/refs` &&
        parsed.searchParams.get('service') === 'git-upload-pack'
      ) {
        const advertised = spawnSync(
          realGit(),
          ['upload-pack', '--stateless-rpc', '--advertise-refs', origin],
          { env: gitEnv },
        );
        if (advertised.status !== 0) {
          res.writeHead(500, { 'content-type': 'text/plain' });
          res.end(advertised.stderr.toString('utf8'));
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/x-git-upload-pack-advertisement',
          'cache-control': 'no-cache',
        });
        res.end(
          Buffer.concat([Buffer.from('001e# service=git-upload-pack\n0000'), advertised.stdout]),
        );
        return;
      }

      if (method === 'POST' && parsed.pathname === `${prefix}git-upload-pack`) {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const raw = Buffer.concat(chunks);
          const body = req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw;
          const packed = spawnSync(realGit(), ['upload-pack', '--stateless-rpc', origin], {
            env: gitEnv,
            input: body,
          });
          if (packed.status !== 0) {
            res.writeHead(500, { 'content-type': 'text/plain' });
            res.end(packed.stderr.toString('utf8'));
            return;
          }
          res.writeHead(200, {
            'content-type': 'application/x-git-upload-pack-result',
            'cache-control': 'no-cache',
          });
          res.end(packed.stdout);
        });
        return;
      }

      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end(`unexpected route: ${method} ${url}`);
    });

    servers.add(server);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('git relay stub failed to bind a TCP port');
    }
    return {
      relayUrl: `http://127.0.0.1:${address.port}`,
      requests,
    };
  };

  /** The agent run's file, where the runner writes it (under the test's workspace). */
  const writeAgentRunFile = (scripted: ReturnType<typeof scriptMachine>): string => {
    mkdirSync(join(scripted.workspace, '.consola'), { recursive: true });
    const file = join(scripted.workspace, '.consola', 'agent-run.json');
    writeFileSync(file, '{}\n');
    return file;
  };

  it('contains no legacy raw-key or token-file code', () => {
    const startScript = readFileSync(START_SCRIPT, 'utf8');
    const ghWrapper = readFileSync(GH_WRAPPER, 'utf8');
    for (const legacy of [
      'GIT_TOKEN',
      'CONSOLA_GIT_TOKEN_FILE',
      'CONSOLA_GH_TOKEN_FILE',
      'credential.https://github.com.helper',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'codex login',
    ]) {
      expect(startScript, legacy).not.toContain(legacy);
      expect(ghWrapper, legacy).not.toContain(legacy);
    }
  });

  it.each([
    'CONSOLA_SESSION_ID',
    'CONSOLA_HARNESS',
    'CONSOLA_PASS_PUBLIC_KEY',
    'CONSOLA_RELAY_URL',
    'CONSOLA_RELAY_TOKEN',
  ])(
    'fails clearly on stderr and runs nothing when required variable %s is missing or empty',
    (missing) => {
      for (const value of [undefined, '']) {
        const scripted = scriptMachine();
        writeCloningGit(scripted);
        writeRecordingNode(scripted);

        const ran = runScript(scripted, { [missing]: value });
        expect(ran.status).toBe(1);
        expect(ran.stdout).toBe('');
        expect(ran.stderr).toContain(`consola-session-start: ${missing} is not set.`);
        expect(scripted.argsOf('git')).toBeNull();
        expect(scripted.argsOf('node')).toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses malformed CONSOLA_RELAY_URL and CONSOLA_RELAY_TOKEN values without leaking the token',
    () => {
      for (const badUrl of [
        'ftp://relay.sprocket.test',
        'relay.sprocket.test',
        'https://',
        'http:///',
        'https://relay.sprocket.test evil',
        'https://relay.sprocket.test\n[core]',
        'https://relay.sprocket.test\r',
        'https://relay.sprocket.test"evil',
        "https://relay.sprocket.test'evil",
        String.raw`https://relay.sprocket.test\evil`,
        'https://relay.sprocket.test[evil',
        'https://relay.sprocket.test]evil',
        'https://relay.sprocket.test#frag',
        'https://relay.sprocket.test;semi',
      ]) {
        const scripted = scriptMachine();
        writeCloningGit(scripted);
        writeRecordingNode(scripted);
        const ran = runScript(scripted, { CONSOLA_RELAY_URL: badUrl });
        expect(ran.status, JSON.stringify(badUrl)).toBe(1);
        expect(ran.stdout).toBe('');
        expect(ran.stderr).toMatch(/consola-session-start: CONSOLA_RELAY_URL /);
        expect(scripted.argsOf('git')).toBeNull();
        expect(scripted.argsOf('node')).toBeNull();
      }

      for (const badToken of [
        'token with space',
        'token\n[core]',
        'token\r',
        'token\tvalue',
        'token"quote',
        "token'quote",
        String.raw`token\slash`,
        'token[bracket',
        'token]bracket',
        'token#hash',
        'token;semi',
        'token\x01ctrl',
      ]) {
        const scripted = scriptMachine();
        writeCloningGit(scripted);
        writeRecordingNode(scripted);
        const ran = runScript(scripted, { CONSOLA_RELAY_TOKEN: badToken });
        expect(ran.status, JSON.stringify(badToken)).toBe(1);
        expect(ran.stdout).toBe('');
        expect(ran.stderr).toContain('CONSOLA_RELAY_TOKEN contains invalid characters.');
        expect(ran.stderr).not.toContain(badToken);
        expect(scripted.argsOf('git')).toBeNull();
        expect(scripted.argsOf('node')).toBeNull();
      }
    },
    TEST_TIMEOUT_MS,
  );

  it.each(['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'])(
    'for a Claude session, requires %s and never requires ANTHROPIC_API_KEY',
    (missing) => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);

      const ran = runScript(scripted, {
        CONSOLA_HARNESS: 'claude',
        [missing]: undefined,
      });
      expect(ran.status).toBe(1);
      expect(ran.stdout).toBe('');
      expect(ran.stderr).toContain(`consola-session-start: ${missing} is not set.`);
      expect(scripted.argsOf('git')).toBeNull();
      expect(scripted.argsOf('node')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'clones through the relay via ~/.gitconfig (0600), keeps $repo/.git/config token-free, writes the key and runs the host',
    async () => {
      const scripted = scriptMachine();
      const { origin, mainSha } = originWithPullRequest(scripted);
      const { relayUrl, requests } = await startGitRelayStub(origin, REPOSITORY, RELAY_TOKEN);
      writeRecordingNode(scripted);
      writeScript(scripted.bin, 'codex', [scripted.record('codex'), 'exit 0']);

      const ran = await runScriptAsync(scripted, {
        CONSOLA_RELAY_URL: `${relayUrl}/`,
        ANTHROPIC_BASE_URL: `${relayUrl}/model/claude`,
        CONSOLA_SESSION_IDLE_MINUTES: undefined,
      });
      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout).toBe('');
      expect(scripted.argsOf('node')).toEqual(hostArgs(scripted, 'claude'));
      expect(readFileSync(join(scripted.workspace, '.consola', 'host.pid'), 'utf8')).toBe(
        `${ran.pid}\n`,
      );
      // A Claude session writes no Codex config and never invokes codex.
      expect(scripted.argsOf('codex')).toBeNull();
      expect(existsSync(join(scripted.home, '.codex'))).toBe(false);
      expect(
        readFileSync(join(scripted.workspace, '.consola', 'pass-public-key.pem'), 'utf8'),
      ).toBe(`${PASS_PUBLIC_KEY.trimEnd()}\n`);

      // Real git cloned through the loopback relay stub with the bearer token.
      expect(requests.length).toBeGreaterThanOrEqual(2);
      expect(requests.some((r) => r.method === 'GET' && r.url.includes('/info/refs'))).toBe(true);
      expect(requests.some((r) => r.method === 'POST' && r.url.endsWith('/git-upload-pack'))).toBe(
        true,
      );
      for (const req of requests) {
        expect(req.url.startsWith(`/git/${REPOSITORY}.git/`), req.url).toBe(true);
        expect(req.authorization).toBe(`Bearer ${RELAY_TOKEN}`);
      }

      const gitconfigPath = join(scripted.home, '.gitconfig');
      expect(statSync(gitconfigPath).mode & 0o777).toBe(0o600);
      expect(readFileSync(gitconfigPath, 'utf8')).toBe(
        [
          `[url "${relayUrl}/git/"]`,
          '    insteadOf = https://github.com/',
          '    insteadOf = http://github.com/',
          '    insteadOf = git@github.com:',
          `[http "${relayUrl}/git/"]`,
          `    extraHeader = Authorization: Bearer ${RELAY_TOKEN}`,
          '',
        ].join('\n'),
      );

      const repo = join(scripted.workspace, 'repo');
      expect(
        spawnSync(realGit(), ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim(),
      ).toBe(mainSha);
      expect(gitConfig(repo, 'user.name')).toBe('Consola session');
      expect(gitConfig(repo, 'user.email')).toBe('session@consola.invalid');
      const repoConfig = readFileSync(join(repo, '.git', 'config'), 'utf8');
      expect(repoConfig).not.toContain(RELAY_TOKEN);
      expect(repoConfig).not.toContain('extraHeader');
      expect(repoConfig).not.toContain('credential');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'on a failed clone prints one clone-failed line without CONSOLA_RELAY_TOKEN (raw or URL-encoded), and exits 1',
    () => {
      const scripted = scriptMachine();
      writeScript(scripted.bin, 'git', [
        scripted.record('git'),
        `echo "fatal: unable to access '${RELAY_URL}/git/${REPOSITORY}.git/': header Bearer ${ENCODABLE_RELAY_TOKEN} returned 403" >&2`,
        `echo "remote: invalid credentials ${encodeURIComponent(ENCODABLE_RELAY_TOKEN)}" >&2`,
        'exit 128',
      ]);
      symlinkSync(process.execPath, join(scripted.bin, 'node'));

      const ran = runScript(scripted, {
        CONSOLA_RELAY_TOKEN: ENCODABLE_RELAY_TOKEN,
        ANTHROPIC_AUTH_TOKEN: ENCODABLE_RELAY_TOKEN,
      });
      expect(ran.status, ran.stderr).toBe(1);
      const lines = ran.stdout.split('\n').filter((line) => line !== '');
      expect(lines).toHaveLength(1);
      const read = readSessionLine(lines[0] ?? '');
      expect(read).toEqual({ kind: 'clone-failed', message: expect.any(String) });
      const message = read.kind === 'clone-failed' ? read.message : '';
      expect(message).toContain(REPOSITORY);
      expect(message).toContain('403');
      expect(message).toContain(REDACTED);
      for (const output of [ran.stdout, ran.stderr]) {
        expect(output).not.toContain(ENCODABLE_RELAY_TOKEN);
        expect(output).not.toContain(encodeURIComponent(ENCODABLE_RELAY_TOKEN));
      }
      // The token was never on git's command line, and the address is the whole URL.
      const gitArgs = scripted.argsOf('git') ?? [];
      expect(gitArgs.join('\n')).not.toContain(ENCODABLE_RELAY_TOKEN);
      expect(gitArgs.slice(-2)).toEqual([
        `https://github.com/${REPOSITORY}.git`,
        join(scripted.workspace, 'repo'),
      ]);
      // Nothing ran after the clone.
      expect(existsSync(join(scripted.workspace, '.consola'))).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it.each([
    ['one the runner made', true],
    ['none yet', false],
  ])(
    "makes the follow socket's folder private for the host, with %s",
    (_case, existing) => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      const consola = join(scripted.workspace, '.consola');
      if (existing) {
        // The runner makes the folder for agent-run.json, under umask 022.
        mkdirSync(consola, { mode: 0o755 });
        chmodSync(consola, 0o755);
      }
      const ran = runScript(scripted);
      expect(ran.status, ran.stderr).toBe(0);
      expect(statSync(consola).mode & 0o777).toBe(0o700);
      // The host's own rule takes it, so it would not refuse to listen there.
      expect(decideSocketFolder(consola, lookAt(consola), ownUid() ?? 0)).toEqual({
        folder: 'use',
      });
    },
    TEST_TIMEOUT_MS,
  );

  it.each([
    ['unset', undefined],
    ['empty', ''],
  ])(
    'with CONSOLA_REPOSITORY %s, writes no ~/.gitconfig, clones nothing, makes the folder empty, and runs the host there',
    (_case, repository) => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      writeScript(scripted.bin, 'codex', [scripted.record('codex'), 'exit 0']);

      const ran = runScript(scripted, { CONSOLA_REPOSITORY: repository });
      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout).toBe('');
      // git never ran and no ~/.gitconfig was written.
      expect(scripted.argsOf('git')).toBeNull();
      expect(existsSync(join(scripted.home, '.gitconfig'))).toBe(false);
      const repo = join(scripted.workspace, 'repo');
      expect(readdirSync(repo)).toEqual([]);
      expect(scripted.argsOf('node')).toEqual(hostArgs(scripted, 'claude'));
      expect(
        readFileSync(join(scripted.workspace, '.consola', 'pass-public-key.pem'), 'utf8'),
      ).toBe(`${PASS_PUBLIC_KEY.trimEnd()}\n`);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'with no repository, still passes an agent run to the host without writing ~/.gitconfig',
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      const runFile = join(scripted.workspace, '.consola', 'agent-run.json');
      mkdirSync(join(scripted.workspace, '.consola'));
      writeFileSync(runFile, '{}\n');

      const ran = runScript(scripted, {
        CONSOLA_REPOSITORY: undefined,
        CONSOLA_AGENT_RUN: runFile,
      });
      expect(ran.status, ran.stderr).toBe(0);
      expect(scripted.argsOf('git')).toBeNull();
      expect(existsSync(join(scripted.home, '.gitconfig'))).toBe(false);
      expect(scripted.argsOf('node')).toEqual([
        ...hostArgs(scripted, 'claude'),
        '--agent-run',
        runFile,
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'with no repository, refuses a commit to check out and starts no host',
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);

      const ran = runScript(scripted, {
        CONSOLA_REPOSITORY: undefined,
        CONSOLA_CHECKOUT_REF: 'refs/pull/12/head',
        CONSOLA_CHECKOUT_SHA: 'a'.repeat(40),
      });
      expect(ran.status).toBe(1);
      expect(ran.stdout).toBe('');
      expect(ran.stderr).toMatch(/consola-session-start: CONSOLA_CHECKOUT_REF needs a repository/);
      expect(scripted.argsOf('git')).toBeNull();
      expect(scripted.argsOf('node')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'for a Codex session, writes ~/.codex/config.toml (0600) pointing at the relay without calling codex login or requiring OPENAI_API_KEY',
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      writeScript(scripted.bin, 'codex', [scripted.record('codex'), 'exit 1']);

      const ran = runScript(scripted, {
        CONSOLA_HARNESS: 'codex',
        CONSOLA_RELAY_URL: `${RELAY_URL}///`,
        ANTHROPIC_BASE_URL: undefined,
        ANTHROPIC_AUTH_TOKEN: undefined,
      });
      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout).toBe('');
      expect(scripted.argsOf('codex')).toBeNull();
      expect(scripted.argsOf('node')).toEqual(hostArgs(scripted, 'codex'));

      const codexDir = join(scripted.home, '.codex');
      const codexConfig = join(codexDir, 'config.toml');
      expect(statSync(codexDir).mode & 0o777).toBe(0o700);
      expect(statSync(codexConfig).mode & 0o777).toBe(0o600);
      expect(readFileSync(codexConfig, 'utf8')).toBe(
        [
          'model_provider = "consola_relay"',
          '',
          '[model_providers.consola_relay]',
          'name = "Consola Relay"',
          `base_url = "${RELAY_URL}/model/codex/v1"`,
          `model_catalog_url = "${RELAY_URL}/model/codex/v1/models"`,
          'wire_api = "responses"',
          'env_key = "CONSOLA_RELAY_TOKEN"',
          'requires_openai_auth = false',
          'supports_websockets = false',
          '',
        ].join('\n'),
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "checks an agent run's pull request out at its commit through the relay, detached, then runs the host with the run",
    async () => {
      const scripted = scriptMachine();
      const { origin, sha } = originWithPullRequest(scripted);
      const { relayUrl, requests } = await startGitRelayStub(origin, REPOSITORY, RELAY_TOKEN);
      writeRecordingNode(scripted);
      const agentRun = writeAgentRunFile(scripted);

      const ran = await runScriptAsync(scripted, {
        CONSOLA_RELAY_URL: relayUrl,
        ANTHROPIC_BASE_URL: `${relayUrl}/model/claude`,
        CONSOLA_AGENT_RUN: agentRun,
        CONSOLA_CHECKOUT_REF: PULL_REF,
        CONSOLA_CHECKOUT_SHA: sha,
      });
      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout).toBe('');
      expect(scripted.argsOf('node')).toEqual([
        ...hostArgs(scripted, 'claude'),
        '--agent-run',
        agentRun,
      ]);
      // Clone and fetch both hit the loopback relay with Authorization: Bearer <RELAY_TOKEN>.
      const infoRefCalls = requests.filter(
        (r) => r.method === 'GET' && r.url.includes('/info/refs'),
      );
      expect(infoRefCalls.length).toBeGreaterThanOrEqual(2);
      for (const req of requests) {
        expect(req.url.startsWith(`/git/${REPOSITORY}.git/`), req.url).toBe(true);
        expect(req.authorization).toBe(`Bearer ${RELAY_TOKEN}`);
      }
      const repo = join(scripted.workspace, 'repo');
      const inRepo = (...args: string[]) =>
        spawnSync(realGit(), ['-C', repo, ...args], { encoding: 'utf8' });
      expect(inRepo('rev-parse', 'HEAD').stdout.trim()).toBe(sha);
      // Detached: HEAD names no branch.
      expect(inRepo('symbolic-ref', '-q', 'HEAD').status).not.toBe(0);
      // Repo config never holds the relay token.
      expect(readFileSync(join(repo, '.git', 'config'), 'utf8')).not.toContain(RELAY_TOKEN);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'on a commit the ref does not have prints one clone-failed line naming the ref and the commit, and runs no host',
    async () => {
      const scripted = scriptMachine();
      const { origin } = originWithPullRequest(scripted);
      const { relayUrl } = await startGitRelayStub(origin, REPOSITORY, RELAY_TOKEN);
      writeRelayNode(scripted);
      const missing = 'c'.repeat(40);

      const ran = await runScriptAsync(scripted, {
        CONSOLA_RELAY_URL: relayUrl,
        ANTHROPIC_BASE_URL: `${relayUrl}/model/claude`,
        CONSOLA_AGENT_RUN: writeAgentRunFile(scripted),
        CONSOLA_CHECKOUT_REF: PULL_REF,
        CONSOLA_CHECKOUT_SHA: missing,
      });
      expect(ran.status).toBe(1);
      const lines = ran.stdout.split('\n').filter((line) => line !== '');
      expect(lines).toHaveLength(1);
      const read = readSessionLine(lines[0] ?? '');
      expect(read).toEqual({ kind: 'clone-failed', message: expect.any(String) });
      const message = read.kind === 'clone-failed' ? read.message : '';
      expect(message).toContain(`Could not check out ${PULL_REF} at ${missing} in ${REPOSITORY}`);
      expect(scripted.argsOf('node')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'on a fetch that fails prints its words without CONSOLA_RELAY_TOKEN (raw or URL-encoded), and runs no host',
    () => {
      const scripted = scriptMachine();
      writeScript(scripted.bin, 'git', [
        'for arg in "$@"; do last="$arg"; done',
        'for arg in "$@"; do',
        `  [ "$arg" = clone ] && exec '${realGit()}' init -q "$last"`,
        '  if [ "$arg" = fetch ]; then',
        `    echo "fatal: unable to access '${RELAY_URL}/git/${REPOSITORY}.git/': Bearer ${ENCODABLE_RELAY_TOKEN} 403" >&2`,
        `    echo "remote: rejected ${encodeURIComponent(ENCODABLE_RELAY_TOKEN)}" >&2`,
        '    exit 128',
        '  fi',
        'done',
        `exec '${realGit()}' "$@"`,
      ]);
      writeRelayNode(scripted);

      const ran = runScript(scripted, {
        CONSOLA_RELAY_TOKEN: ENCODABLE_RELAY_TOKEN,
        ANTHROPIC_AUTH_TOKEN: ENCODABLE_RELAY_TOKEN,
        CONSOLA_AGENT_RUN: writeAgentRunFile(scripted),
        CONSOLA_CHECKOUT_REF: PULL_REF,
        CONSOLA_CHECKOUT_SHA: 'd'.repeat(40),
      });
      expect(ran.status).toBe(1);
      const lines = ran.stdout.split('\n').filter((line) => line !== '');
      expect(lines).toHaveLength(1);
      const read = readSessionLine(lines[0] ?? '');
      const message = read.kind === 'clone-failed' ? read.message : '';
      expect(message).toContain(`Could not check out ${PULL_REF}`);
      expect(message).toContain('403');
      expect(message).toContain(REDACTED);
      for (const output of [ran.stdout, ran.stderr]) {
        expect(output).not.toContain(ENCODABLE_RELAY_TOKEN);
        expect(output).not.toContain(encodeURIComponent(ENCODABLE_RELAY_TOKEN));
      }
      expect(scripted.argsOf('node')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to start a host for an agent run whose file is not there',
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);

      const ran = runScript(scripted, {
        CONSOLA_AGENT_RUN: join(scripted.workspace, '.consola', 'agent-run.json'),
      });
      expect(ran.status).toBe(1);
      expect(ran.stdout).toBe('');
      expect(ran.stderr).toMatch(/consola-session-start: CONSOLA_AGENT_RUN names .* not a file/);
      expect(scripted.argsOf('node')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );
});

describe('consola-session-finish', () => {
  /** Runs the finish script with `sh` over `workspace`. */
  const runFinish = (workspace: string) =>
    spawnSync('/bin/sh', [FINISH_SCRIPT], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', CONSOLA_WORKSPACE: workspace },
    });

  const writePid = (workspace: string, pid: string) => {
    mkdirSync(join(workspace, '.consola'), { recursive: true });
    writeFileSync(join(workspace, '.consola', 'host.pid'), `${pid}\n`);
  };

  it(
    'sends the host the start script became SIGTERM, prints nothing, and exits 0',
    () =>
      Effect.gen(function* () {
        const workspace = folder('consola-session-finish-');
        // A host that stays up until it is signalled.
        const host = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
          stdio: 'ignore',
        });
        const ended = new Promise<NodeJS.Signals | null>((resolve) =>
          host.on('exit', (_code, signal) => resolve(signal)),
        );
        writePid(workspace, String(host.pid));
        const ran = runFinish(workspace);
        expect(ran.status, ran.stderr).toBe(0);
        expect(ran.stdout).toBe('');
        expect(yield* Effect.promise(() => ended)).toBe('SIGTERM');
      }).pipe(Effect.runPromise),
    TEST_TIMEOUT_MS,
  );

  it('signals nothing and exits 1 when no host runs: no pid file, no positive whole number, no such process', () => {
    const workspace = folder('consola-session-finish-');
    expect(runFinish(workspace).status).toBe(1);
    // 0 would signal the script's own process group (this test's), and -1 every process it may.
    for (const pid of ['', 'not-a-pid', '12 34', '-1', '0', '00', '007', '+5']) {
      writePid(workspace, pid);
      expect(runFinish(workspace).status, pid).toBe(1);
    }
    // A process that has ended.
    const gone = spawnSync(process.execPath, ['-e', '']);
    writePid(workspace, String(gone.pid));
    expect(runFinish(workspace).status).toBe(1);
  });

  it('is in the template, installed beside the start script, and staged with it', () => {
    expect(readFileSync(join(TEMPLATE, 'Dockerfile'), 'utf8')).toContain(
      'COPY --chmod=0755 consola-session-finish /usr/local/bin/consola-session-finish',
    );
    expect(readFileSync(join(PACKAGE, 'scripts', 'build-template.ts'), 'utf8')).toContain(
      "'consola-session-finish'",
    );
  });
});

describe('consola-session-follow', () => {
  it('execs the host as the follower of the session socket, and nothing else', () => {
    const root = folder('consola-session-follow-');
    const bin = join(root, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'node'),
      `#!/bin/sh\nfor arg in "$@"; do printf '%s\\n' "$arg"; done\nexit 3\n`,
    );
    chmodSync(join(bin, 'node'), 0o755);
    const ran = spawnSync('/bin/sh', [FOLLOW_SCRIPT], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin`, CONSOLA_WORKSPACE: root },
    });
    // exec: the host's exit status is the script's, and its stdout the script's.
    expect(ran.status).toBe(3);
    expect(ran.stdout.split('\n').slice(0, -1)).toEqual([
      '/opt/consola/consola-host.mjs',
      'follow',
      '--socket',
      join(root, '.consola', 'host.sock'),
    ]);
    const defaulted = spawnSync('/bin/sh', [FOLLOW_SCRIPT], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin` },
    });
    expect(defaulted.stdout).toContain('/workspace/.consola/host.sock');
  });

  it('is in the template, installed beside the start script, and staged with it', () => {
    expect(readFileSync(join(TEMPLATE, 'Dockerfile'), 'utf8')).toContain(
      'COPY --chmod=0755 consola-session-follow /usr/local/bin/consola-session-follow',
    );
    expect(readFileSync(join(PACKAGE, 'scripts', 'build-template.ts'), 'utf8')).toContain(
      "'consola-session-follow'",
    );
  });
});

describe('the gh wrapper', () => {
  const RELAY_TOKEN = 'aB3dE5fG7hI9jK1lM3nO5pQ7rS9tU1vW3xY5zA7bC9dE1fG3hI5jK7lM9nO1pQ-_';
  const REPOSITORY = 'sprocket/catalog-portal';

  type GhCaptured = {
    readonly args: readonly string[];
    readonly env: Readonly<Record<string, string | null>>;
  };

  /** A wrapper laid over a real gh stand-in, as the template lays them (/usr/local/bin over /usr/local/lib/gh). */
  const installed = () => {
    const root = folder('consola-gh-wrapper-');
    const wrapperDir = join(root, 'bin');
    const realDir = join(root, 'lib', 'gh');
    mkdirSync(wrapperDir);
    mkdirSync(realDir, { recursive: true });
    const capturedFile = join(root, 'captured.json');
    // The stand-in writes exact argv and env as JSON to a file so spaces, empty args, and
    // unset vs empty env vars are observed verbatim without leaking tokens on stdout.
    writeFileSync(
      join(realDir, 'gh'),
      [
        '#!/bin/sh',
        `exec '${process.execPath}' -e '`,
        'const fs = require("node:fs");',
        'const keys = [',
        '  "GH_HOST",',
        '  "GH_ENTERPRISE_TOKEN",',
        '  "GH_REPO",',
        '  "GH_TOKEN",',
        '  "GITHUB_TOKEN",',
        '  "_consola_relay_host",',
        '  "_consola_count",',
        '  "_consola_expect_repo",',
        '  "_consola_arg",',
        '];',
        'const env = Object.fromEntries(keys.map((k) => [k, Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : null]));',
        `fs.writeFileSync(${JSON.stringify(capturedFile)}, JSON.stringify({ args: process.argv.slice(1), env }));`,
        '\' -- "$@"',
        '',
      ].join('\n'),
    );
    chmodSync(join(realDir, 'gh'), 0o755);
    const wrapper = join(wrapperDir, 'gh');
    writeFileSync(
      wrapper,
      readFileSync(GH_WRAPPER, 'utf8').replaceAll('/usr/local/lib/gh/gh', join(realDir, 'gh')),
    );
    chmodSync(wrapper, 0o755);
    const run = (env: Readonly<Record<string, string>>, args: readonly string[]) => {
      rmSync(capturedFile, { force: true });
      const ran = spawnSync('/bin/sh', [wrapper, ...args], {
        encoding: 'utf8',
        env: { PATH: `${wrapperDir}:/usr/bin:/bin`, ...env },
      });
      const captured = existsSync(capturedFile)
        ? (JSON.parse(readFileSync(capturedFile, 'utf8')) as GhCaptured)
        : null;
      return { ran, captured };
    };
    return { root, run };
  };

  it('sets GH_HOST, GH_ENTERPRISE_TOKEN and GH_REPO, unsets GH_TOKEN/GITHUB_TOKEN, and rewrites github.com targets', () => {
    const { run } = installed();
    const { ran, captured } = run(
      {
        CONSOLA_RELAY_URL: 'https://relay.sprocket.test/',
        CONSOLA_RELAY_TOKEN: RELAY_TOKEN,
        CONSOLA_REPOSITORY: REPOSITORY,
        GH_TOKEN: 'ghs_should_be_removed',
        GITHUB_TOKEN: 'ghp_should_also_be_removed',
      },
      [
        'pr',
        'view',
        'https://github.com/sprocket/catalog-portal/pull/5',
        'http://github.com/sprocket/catalog-portal/issues/2',
        '-R',
        'github.com/sprocket/catalog-portal',
        '--repo',
        'github.com/sprocket/catalog-portal',
        '--repo=github.com/sprocket/catalog-portal',
        '-Rgithub.com/sprocket/catalog-portal',
        '--title',
        'Fix a bug with * spaces and "quotes"',
        '--body',
        'see https://github.com/sprocket/catalog-portal/pull/5',
        '',
        'https://example.com/keep-me',
        '-R',
        'sprocket/catalog-portal',
      ],
    );
    expect(ran.status, ran.stderr).toBe(0);
    expect(ran.stdout).toBe('');
    expect(captured?.env).toEqual({
      GH_HOST: 'relay.sprocket.test',
      GH_ENTERPRISE_TOKEN: RELAY_TOKEN,
      GH_REPO: REPOSITORY,
      GH_TOKEN: null,
      GITHUB_TOKEN: null,
      _consola_relay_host: null,
      _consola_count: null,
      _consola_expect_repo: null,
      _consola_arg: null,
    });
    expect(captured?.args).toEqual([
      'pr',
      'view',
      'https://relay.sprocket.test/sprocket/catalog-portal/pull/5',
      'https://relay.sprocket.test/sprocket/catalog-portal/issues/2',
      '-R',
      'relay.sprocket.test/sprocket/catalog-portal',
      '--repo',
      'relay.sprocket.test/sprocket/catalog-portal',
      '--repo=relay.sprocket.test/sprocket/catalog-portal',
      '-Rrelay.sprocket.test/sprocket/catalog-portal',
      '--title',
      'Fix a bug with * spaces and "quotes"',
      '--body',
      'see https://github.com/sprocket/catalog-portal/pull/5',
      '',
      'https://example.com/keep-me',
      '-R',
      'sprocket/catalog-portal',
    ]);
    // Relay token is never an argument and never printed.
    expect(captured?.args.some((arg) => arg.includes(RELAY_TOKEN))).toBe(false);
    expect(ran.stdout).not.toContain(RELAY_TOKEN);
    expect(ran.stderr).not.toContain(RELAY_TOKEN);
  });

  it('derives host:port from http:// URLs, preserves an explicit GH_REPO, handles zero args, and unsets temporary variables', () => {
    const { run } = installed();
    const baseEnv = {
      CONSOLA_RELAY_URL: 'http://127.0.0.1:3300/ignored/path',
      CONSOLA_RELAY_TOKEN: RELAY_TOKEN,
      CONSOLA_REPOSITORY: REPOSITORY,
    };

    const explicit = run(
      {
        ...baseEnv,
        GH_REPO: 'sprocket/other-repo',
        _consola_relay_host: 'caller-val',
        _consola_arg: 'caller-arg',
      },
      [],
    );
    expect(explicit.ran.status, explicit.ran.stderr).toBe(0);
    expect(explicit.captured?.args).toEqual([]);
    expect(explicit.captured?.env).toEqual({
      GH_HOST: '127.0.0.1:3300',
      GH_ENTERPRISE_TOKEN: RELAY_TOKEN,
      GH_REPO: 'sprocket/other-repo',
      GH_TOKEN: null,
      GITHUB_TOKEN: null,
      _consola_relay_host: null,
      _consola_count: null,
      _consola_expect_repo: null,
      _consola_arg: null,
    });

    // An empty GH_REPO falls back to CONSOLA_REPOSITORY.
    const emptyRepo = run({ ...baseEnv, GH_REPO: '' }, ['pr', 'list']);
    expect(emptyRepo.ran.status, emptyRepo.ran.stderr).toBe(0);
    expect(emptyRepo.captured?.env.GH_REPO).toBe(REPOSITORY);
  });

  it('still unsets GH_TOKEN and GITHUB_TOKEN in a repo-less relay sandbox without setting GH_HOST or rewriting args', () => {
    const { run } = installed();
    const { ran, captured } = run(
      {
        CONSOLA_RELAY_URL: 'https://relay.sprocket.test',
        CONSOLA_RELAY_TOKEN: RELAY_TOKEN,
        GH_TOKEN: 'ghs_must_not_leak',
        GITHUB_TOKEN: 'ghp_must_not_leak',
      },
      ['pr', 'view', 'https://github.com/sprocket/catalog-portal/pull/5'],
    );
    expect(ran.status, ran.stderr).toBe(0);
    expect(captured?.env.GH_TOKEN).toBeNull();
    expect(captured?.env.GITHUB_TOKEN).toBeNull();
    expect(captured?.env.GH_HOST).toBeNull();
    expect(captured?.env.GH_ENTERPRISE_TOKEN).toBeNull();
    expect(captured?.env.GH_REPO).toBeNull();
    expect(captured?.args).toEqual([
      'pr',
      'view',
      'https://github.com/sprocket/catalog-portal/pull/5',
    ]);
  });

  it('leaves gh unchanged when CONSOLA_RELAY_URL is unset and never reads CONSOLA_GH_TOKEN_FILE', () => {
    const { root, run } = installed();
    const legacyFile = join(root, 'gh-token');
    writeFileSync(legacyFile, 'ghs_legacy_ignored\n');

    const { ran, captured } = run({ CONSOLA_GH_TOKEN_FILE: legacyFile }, [
      'auth',
      'status',
      'https://github.com/sprocket/catalog-portal/pull/1',
    ]);
    expect(ran.status, ran.stderr).toBe(0);
    expect(captured?.env.GH_TOKEN).toBeNull();
    expect(captured?.env.GH_HOST).toBeNull();
    expect(captured?.env.GH_ENTERPRISE_TOKEN).toBeNull();
    expect(captured?.args).toEqual([
      'auth',
      'status',
      'https://github.com/sprocket/catalog-portal/pull/1',
    ]);
  });

  it('execs the real gh by the path the template installs it at, never itself', () => {
    const wrapper = readFileSync(GH_WRAPPER, 'utf8');
    expect(wrapper).toContain('exec /usr/local/lib/gh/gh "$@"');
    const dockerfile = readFileSync(join(TEMPLATE, 'Dockerfile'), 'utf8');
    expect(dockerfile).toContain('/usr/local/lib/gh/gh');
    expect(dockerfile).toContain('COPY --chmod=0755 gh /usr/local/bin/gh');
    expect(readFileSync(join(PACKAGE, 'scripts', 'build-template.ts'), 'utf8')).toContain("'gh'");
  });
});
