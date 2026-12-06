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
import { createRequire, isBuiltin } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

afterEach(() => {
  for (const child of running) child.kill('SIGKILL');
  running.clear();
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
  /** Not a real token; its `/` and `+` make its URL-encoded form differ from it. */
  const GIT_TOKEN = 'ghs_Sprocket/Token+0123456789';
  const ANTHROPIC_KEY = 'sk-ant-sprocket-session-0123456789';
  const OPENAI_KEY = 'sk-openai-sprocket-session-0123456789';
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
   * arguments, one per line, to `<name>.args`), and the workspace the script clones into.
   */
  const scriptMachine = () => {
    const root = folder('consola-session-start-');
    const bin = join(root, 'bin');
    const workspace = join(root, 'workspace');
    mkdirSync(bin);
    mkdirSync(workspace);
    const record = (name: string) =>
      `for arg in "$@"; do printf '%s\\n' "$arg"; done > '${join(root, `${name}.args`)}'`;
    const argsOf = (name: string): string[] | null => {
      const file = join(root, `${name}.args`);
      return existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(0, -1) : null;
    };
    return { root, bin, workspace, record, argsOf };
  };

  /** Runs the script with `sh`, with a sandbox's variables (and `env` over them). */
  const runScript = (
    scripted: ReturnType<typeof scriptMachine>,
    env: Readonly<Record<string, string | undefined>> = {},
  ) => {
    const variables: Record<string, string> = {
      HOME: machine.home(),
      PATH: `${scripted.bin}:${process.env.PATH ?? ''}`,
      CONSOLA_WORKSPACE: scripted.workspace,
      CONSOLA_SESSION_ID: SESSION_ID,
      CONSOLA_HARNESS: 'claude',
      CONSOLA_REPOSITORY: REPOSITORY,
      CONSOLA_PASS_PUBLIC_KEY: PASS_PUBLIC_KEY,
      CONSOLA_SESSION_IDLE_MINUTES: '10',
      GIT_TOKEN,
      ANTHROPIC_API_KEY: ANTHROPIC_KEY,
    };
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete variables[name];
      else variables[name] = value;
    }
    return spawnSync('/bin/sh', [START_SCRIPT], { encoding: 'utf8', env: variables });
  };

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
    spawnSync(realGit(), ['-C', repo, 'config', '--get', key], { encoding: 'utf8' }).stdout.trim();

  it(
    'on a failed clone prints one clone-failed line without the token, and exits 1',
    () => {
      const scripted = scriptMachine();
      // git puts a URL with credentials in its error text: the script takes the token out.
      writeScript(scripted.bin, 'git', [
        scripted.record('git'),
        `echo "fatal: unable to access 'https://x-access-token:${GIT_TOKEN}@github.com/${REPOSITORY}.git/': The requested URL returned error: 403" >&2`,
        `echo "remote: invalid credentials ${encodeURIComponent(GIT_TOKEN)}" >&2`,
        'exit 128',
      ]);
      symlinkSync(process.execPath, join(scripted.bin, 'node'));

      const ran = runScript(scripted);
      expect(ran.status, ran.stderr).toBe(1);
      const lines = ran.stdout.split('\n').filter((line) => line !== '');
      expect(lines).toHaveLength(1);
      const read = readSessionLine(lines[0] ?? '');
      expect(read).toEqual({ kind: 'clone-failed', message: expect.any(String) });
      const message = read.kind === 'clone-failed' ? read.message : '';
      expect(message).toContain(REPOSITORY);
      expect(message).toContain('The requested URL returned error: 403');
      expect(message).toContain(REDACTED);
      for (const output of [ran.stdout, ran.stderr]) {
        expect(output).not.toContain(GIT_TOKEN);
        expect(output).not.toContain(encodeURIComponent(GIT_TOKEN));
      }
      // The token was never on git's command line, and the address is the whole URL.
      const gitArgs = scripted.argsOf('git') ?? [];
      expect(gitArgs.join('\n')).not.toContain(GIT_TOKEN);
      expect(gitArgs.slice(-2)).toEqual([
        `https://github.com/${REPOSITORY}.git`,
        join(scripted.workspace, 'repo'),
      ]);
      // Nothing ran after the clone.
      expect(existsSync(join(scripted.workspace, '.consola'))).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'clones with a credential helper the repository keeps, writes the key, then runs the host',
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      writeScript(scripted.bin, 'codex', [scripted.record('codex'), 'exit 0']);

      const ran = runScript(scripted, { CONSOLA_SESSION_IDLE_MINUTES: undefined });
      expect(ran.status, ran.stderr).toBe(0);
      // Stdout is the host's; the script says nothing there.
      expect(ran.stdout).toBe('');
      expect(scripted.argsOf('node')).toEqual(hostArgs(scripted, 'claude'));
      // The host is the script's own process (exec), whose pid the finish script signals.
      expect(readFileSync(join(scripted.workspace, '.consola', 'host.pid'), 'utf8')).toBe(
        `${ran.pid}\n`,
      );
      // A Claude session signs no Codex in.
      expect(scripted.argsOf('codex')).toBeNull();
      expect(
        readFileSync(join(scripted.workspace, '.consola', 'pass-public-key.pem'), 'utf8'),
      ).toBe(`${PASS_PUBLIC_KEY.trimEnd()}\n`);

      const gitArgs = scripted.argsOf('git') ?? [];
      expect(gitArgs.join('\n')).not.toContain(GIT_TOKEN);
      expect(gitArgs.slice(-2)).toEqual([
        `https://github.com/${REPOSITORY}.git`,
        join(scripted.workspace, 'repo'),
      ]);
      const repo = join(scripted.workspace, 'repo');
      expect(gitConfig(repo, 'user.name')).toBe('Consola session');
      expect(gitConfig(repo, 'user.email')).toBe('session@consola.invalid');
      expect(readFileSync(join(repo, '.git', 'config'), 'utf8')).not.toContain(GIT_TOKEN);

      // The helper the repository keeps reads the token from the environment when git asks.
      const helper = gitConfig(repo, 'credential.https://github.com.helper');
      expect(helper.startsWith('!')).toBe(true);
      const ask = (operation: string, token: string | undefined) =>
        spawnSync('/bin/sh', ['-c', `${helper.slice(1)} "$@"`, 'helper', operation], {
          encoding: 'utf8',
          env: { PATH: '/usr/bin:/bin', ...(token === undefined ? {} : { GIT_TOKEN: token }) },
        }).stdout;
      expect(ask('get', GIT_TOKEN)).toBe(`username=x-access-token\npassword=${GIT_TOKEN}\n`);
      expect(ask('store', GIT_TOKEN)).toBe('');
      expect(ask('get', undefined)).toBe('');
    },
    TEST_TIMEOUT_MS,
  );

  /** Asks the helper a repository keeps, as git does, with `env` as its environment. */
  const askHelper = (
    repo: string,
    operation: string,
    env: Readonly<Record<string, string>>,
  ): string => {
    const helper = gitConfig(repo, 'credential.https://github.com.helper');
    return spawnSync('/bin/sh', ['-c', `${helper.slice(1)} "$@"`, 'helper', operation], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', ...env },
    }).stdout;
  };

  it(
    "answers with the token file's first line, read afresh at every call, before $GIT_TOKEN",
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      const tokenFile = join(scripted.root, 'git-token');
      const FILE_TOKEN = 'ghs_test0123456789';
      const NEXT_TOKEN = 'ghs_test9876543210';
      writeFileSync(tokenFile, `  ${FILE_TOKEN}  \nsecond line\n`);

      const ran = runScript(scripted, { CONSOLA_GIT_TOKEN_FILE: tokenFile });
      expect(ran.status, ran.stderr).toBe(0);
      const repo = join(scripted.workspace, 'repo');
      const config = readFileSync(join(repo, '.git', 'config'), 'utf8');
      expect(config.includes(FILE_TOKEN)).toBe(false);
      expect(config.includes(GIT_TOKEN)).toBe(false);
      expect((scripted.argsOf('git') ?? []).join('\n').includes(FILE_TOKEN)).toBe(false);

      const env = { CONSOLA_GIT_TOKEN_FILE: tokenFile, GIT_TOKEN };
      expect(askHelper(repo, 'get', env)).toBe(`username=x-access-token\npassword=${FILE_TOKEN}\n`);
      // The runner replaces the file; the next call reads the new token.
      writeFileSync(tokenFile, `${NEXT_TOKEN}\n`);
      expect(askHelper(repo, 'get', env)).toBe(`username=x-access-token\npassword=${NEXT_TOKEN}\n`);
      expect(askHelper(repo, 'store', env)).toBe('');
      // An empty first line, or a file that is not there, falls back to $GIT_TOKEN.
      writeFileSync(tokenFile, '  \nignored\n');
      expect(askHelper(repo, 'get', env)).toBe(`username=x-access-token\npassword=${GIT_TOKEN}\n`);
      rmSync(tokenFile);
      expect(askHelper(repo, 'get', env)).toBe(`username=x-access-token\npassword=${GIT_TOKEN}\n`);
      // With neither, nothing is answered.
      expect(askHelper(repo, 'get', { CONSOLA_GIT_TOKEN_FILE: tokenFile })).toBe('');
      expect(askHelper(repo, 'get', {})).toBe('');
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "takes the token file's token out of a failed clone's message: no output and no git argument holds it, as it is or URL-encoded",
    () => {
      const scripted = scriptMachine();
      const tokenFile = join(scripted.root, 'git-token');
      const FILE_TOKEN = 'ghs_test0123/456+789';
      writeFileSync(tokenFile, `${FILE_TOKEN}\n`);
      writeScript(scripted.bin, 'git', [
        scripted.record('git'),
        `echo "fatal: unable to access 'https://x-access-token:${FILE_TOKEN}@github.com/${REPOSITORY}.git/': 403" >&2`,
        `echo "remote: invalid credentials ${encodeURIComponent(FILE_TOKEN)}" >&2`,
        'exit 128',
      ]);
      symlinkSync(process.execPath, join(scripted.bin, 'node'));

      const ran = runScript(scripted, { CONSOLA_GIT_TOKEN_FILE: tokenFile, GIT_TOKEN: undefined });
      expect(ran.status, ran.stderr).toBe(1);
      const lines = ran.stdout.split('\n').filter((line) => line !== '');
      expect(lines).toHaveLength(1);
      const read = readSessionLine(lines[0] ?? '');
      expect(read).toEqual({ kind: 'clone-failed', message: expect.any(String) });
      const message = read.kind === 'clone-failed' ? read.message : '';
      expect(message).toContain(REDACTED);
      for (const output of [ran.stdout, ran.stderr, (scripted.argsOf('git') ?? []).join('\n')]) {
        expect(output.includes(FILE_TOKEN)).toBe(false);
        expect(output.includes(encodeURIComponent(FILE_TOKEN))).toBe(false);
      }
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
    'with CONSOLA_REPOSITORY %s, clones nothing, makes the folder empty, and runs the host there',
    (_case, repository) => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      writeScript(scripted.bin, 'codex', [scripted.record('codex'), 'exit 0']);

      // A session with no repository has no git token either (`sandboxEnvFor`).
      const ran = runScript(scripted, { CONSOLA_REPOSITORY: repository, GIT_TOKEN: undefined });
      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout).toBe('');
      // git never ran: nothing was cloned, and no repository was configured.
      expect(scripted.argsOf('git')).toBeNull();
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
    'with no repository, still passes an agent run to the host',
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      const runFile = join(scripted.workspace, '.consola', 'agent-run.json');
      mkdirSync(join(scripted.workspace, '.consola'));
      writeFileSync(runFile, '{}\n');

      const ran = runScript(scripted, {
        CONSOLA_REPOSITORY: undefined,
        GIT_TOKEN: undefined,
        CONSOLA_AGENT_RUN: runFile,
      });
      expect(ran.status, ran.stderr).toBe(0);
      expect(scripted.argsOf('git')).toBeNull();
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
        GIT_TOKEN: undefined,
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
    "signs Codex in with the session's API key on stdin before it runs the host",
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      writeScript(scripted.bin, 'codex', [
        scripted.record('codex'),
        `cat > '${join(scripted.root, 'codex.stdin')}'`,
        'echo "Successfully logged in"',
      ]);

      const ran = runScript(scripted, {
        CONSOLA_HARNESS: 'codex',
        ANTHROPIC_API_KEY: undefined,
        OPENAI_API_KEY: OPENAI_KEY,
      });
      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout).toBe('');
      expect(scripted.argsOf('codex')).toEqual(['login', '--with-api-key']);
      expect(readFileSync(join(scripted.root, 'codex.stdin'), 'utf8')).toBe(OPENAI_KEY);
      expect(scripted.argsOf('node')).toEqual(hostArgs(scripted, 'codex'));
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'stops before the host when Codex cannot sign in, saying so without the key',
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      writeScript(scripted.bin, 'codex', [
        'cat > /dev/null',
        'echo "error: bad key" >&2',
        'exit 1',
      ]);

      const ran = runScript(scripted, {
        CONSOLA_HARNESS: 'codex',
        ANTHROPIC_API_KEY: undefined,
        OPENAI_API_KEY: OPENAI_KEY,
      });
      expect(ran.status).toBe(1);
      expect(ran.stdout).toBe('');
      expect(ran.stderr).toMatch(/consola-session-start: Codex could not sign in/);
      expect(ran.stderr).not.toContain(OPENAI_KEY);
      expect(scripted.argsOf('node')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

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
    git('commit', '-q', '--allow-empty', '-m', 'main');
    git('checkout', '-q', '-b', 'pull-request');
    git('commit', '-q', '--allow-empty', '-m', 'the pull request');
    const sha = git('rev-parse', 'HEAD').stdout.trim();
    git('update-ref', PULL_REF, sha);
    git('checkout', '-q', 'main');
    git('branch', '-q', '-D', 'pull-request');
    return { origin, sha };
  };

  /** A git that clones `origin` (a folder) for GitHub's address, and is git otherwise. */
  const writeGitCloning = (scripted: ReturnType<typeof scriptMachine>, origin: string) =>
    writeScript(scripted.bin, 'git', [
      'for arg in "$@"; do last="$arg"; done',
      'for arg in "$@"; do',
      `  [ "$arg" = clone ] && exec '${realGit()}' clone -q '${origin}' "$last"`,
      'done',
      `exec '${realGit()}' "$@"`,
    ]);

  /** The agent run's file, where the runner writes it (under the test's workspace). */
  const writeAgentRunFile = (scripted: ReturnType<typeof scriptMachine>): string => {
    mkdirSync(join(scripted.workspace, '.consola'), { recursive: true });
    const file = join(scripted.workspace, '.consola', 'agent-run.json');
    writeFileSync(file, '{}\n');
    return file;
  };

  it(
    "checks an agent run's pull request out at its commit, detached, then runs the host with the run",
    () => {
      const scripted = scriptMachine();
      const { origin, sha } = originWithPullRequest(scripted);
      writeGitCloning(scripted, origin);
      writeRecordingNode(scripted);
      const agentRun = writeAgentRunFile(scripted);

      const ran = runScript(scripted, {
        CONSOLA_AGENT_RUN: agentRun,
        CONSOLA_CHECKOUT_REF: PULL_REF,
        CONSOLA_CHECKOUT_SHA: sha,
        GH_TOKEN: GIT_TOKEN,
      });
      expect(ran.status, ran.stderr).toBe(0);
      expect(ran.stdout).toBe('');
      expect(scripted.argsOf('node')).toEqual([
        ...hostArgs(scripted, 'claude'),
        '--agent-run',
        agentRun,
      ]);
      const repo = join(scripted.workspace, 'repo');
      const inRepo = (...args: string[]) =>
        spawnSync(realGit(), ['-C', repo, ...args], { encoding: 'utf8' });
      expect(inRepo('rev-parse', 'HEAD').stdout.trim()).toBe(sha);
      // Detached: HEAD names no branch.
      expect(inRepo('symbolic-ref', '-q', 'HEAD').status).not.toBe(0);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'on a commit the ref does not have prints one clone-failed line naming the ref and the commit, and runs no host',
    () => {
      const scripted = scriptMachine();
      const { origin } = originWithPullRequest(scripted);
      writeGitCloning(scripted, origin);
      // The failure's line is written by node: the real one, beside the recording stand-in.
      writeScript(scripted.bin, 'node', [
        'if [ "$1" = -e ]; then',
        `  exec '${process.execPath}' "$@"`,
        'fi',
        scripted.record('node'),
        'exit 0',
      ]);
      const missing = 'c'.repeat(40);

      const ran = runScript(scripted, {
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
    'on a fetch that fails prints its words without the token, and runs no host',
    () => {
      const scripted = scriptMachine();
      writeScript(scripted.bin, 'git', [
        'for arg in "$@"; do last="$arg"; done',
        'for arg in "$@"; do',
        `  [ "$arg" = clone ] && exec '${realGit()}' init -q "$last"`,
        '  if [ "$arg" = fetch ]; then',
        `    echo "fatal: unable to access 'https://x-access-token:${GIT_TOKEN}@github.com/${REPOSITORY}.git/': 403" >&2`,
        '    exit 128',
        '  fi',
        'done',
        `exec '${realGit()}' "$@"`,
      ]);
      writeScript(scripted.bin, 'node', [
        'if [ "$1" = -e ]; then',
        `  exec '${process.execPath}' "$@"`,
        'fi',
        scripted.record('node'),
        'exit 0',
      ]);

      const ran = runScript(scripted, {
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
      expect(message).toContain(`403`);
      expect(message).toContain(REDACTED);
      for (const output of [ran.stdout, ran.stderr]) {
        expect(output).not.toContain(GIT_TOKEN);
        expect(output).not.toContain(encodeURIComponent(GIT_TOKEN));
      }
      expect(scripted.argsOf('node')).toBeNull();
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "hands the host where the run's relay token is, never the token, when the runner names one",
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);
      const agentRun = writeAgentRunFile(scripted);
      const tokenFile = join(scripted.workspace, '.consola', 'agent-run-relay-tokens');
      const token = `SprocketRelay${'k'.repeat(51)}`;
      writeFileSync(tokenFile, token);

      const ran = runScript(scripted, {
        CONSOLA_AGENT_RUN: agentRun,
        CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE: tokenFile,
      });
      expect(ran.status, ran.stderr).toBe(0);
      expect(scripted.argsOf('node')).toEqual([
        ...hostArgs(scripted, 'claude'),
        '--agent-run',
        agentRun,
        '--agent-run-relay-tokens',
        tokenFile,
      ]);
      for (const output of [ran.stdout, ran.stderr]) expect(output).not.toContain(token);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'refuses to start a host for an agent run whose relay token file is not there',
    () => {
      const scripted = scriptMachine();
      writeCloningGit(scripted);
      writeRecordingNode(scripted);

      const ran = runScript(scripted, {
        CONSOLA_AGENT_RUN: writeAgentRunFile(scripted),
        CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE: join(scripted.workspace, '.consola', 'gone'),
      });
      expect(ran.status).toBe(1);
      expect(ran.stderr).toMatch(
        /consola-session-start: CONSOLA_AGENT_RUN_RELAY_TOKENS_FILE names .* not a file/,
      );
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
  const TOKEN = 'ghs_test0123456789';

  /** A wrapper laid over a real gh stand-in, as the template lays them (/usr/local/bin over /usr/local/lib/gh). */
  const installed = () => {
    const root = folder('consola-gh-wrapper-');
    const wrapperDir = join(root, 'bin');
    const realDir = join(root, 'lib', 'gh');
    mkdirSync(wrapperDir);
    mkdirSync(realDir, { recursive: true });
    const seen = join(root, 'seen');
    const seenToken = join(root, 'seen-token');
    // The stand-in prints its arguments and GH_TOKEN to a file, so no token reaches a test failure,
    // and the variable the wrapper reads the file into, `token`, to another.
    writeFileSync(
      join(realDir, 'gh'),
      `#!/bin/sh\nfor arg in "$@"; do printf 'arg:%s\\n' "$arg"; done > '${seen}'\nprintf 'token:%s\\n' "\${GH_TOKEN-unset}" >> '${seen}'\nprintf '%s\\n' "\${token-unset}" > '${seenToken}'\n`,
    );
    chmodSync(join(realDir, 'gh'), 0o755);
    const wrapper = join(wrapperDir, 'gh');
    writeFileSync(
      wrapper,
      readFileSync(GH_WRAPPER, 'utf8').replaceAll('/usr/local/lib/gh/gh', join(realDir, 'gh')),
    );
    chmodSync(wrapper, 0o755);
    const run = (env: Readonly<Record<string, string>>, args: readonly string[]) => {
      const ran = spawnSync('/bin/sh', [wrapper, ...args], {
        encoding: 'utf8',
        env: { PATH: `${wrapperDir}:/usr/bin:/bin`, ...env },
      });
      return {
        ran,
        seen: existsSync(seen) ? readFileSync(seen, 'utf8') : '',
        token: existsSync(seenToken) ? readFileSync(seenToken, 'utf8') : '',
      };
    };
    return { root, run };
  };

  it('exports GH_TOKEN from the first line of the file for that call, and passes the arguments on', () => {
    const { root, run } = installed();
    const file = join(root, 'gh-token');
    writeFileSync(file, `  ${TOKEN} \nsecond\n`);
    const { ran, seen } = run({ CONSOLA_GH_TOKEN_FILE: file }, ['pr', 'view', '12']);
    expect(ran.status, ran.stderr).toBe(0);
    expect(seen).toBe(`arg:pr\narg:view\narg:12\ntoken:${TOKEN}\n`);
    // Never an argument, and never on the wrapper's own output.
    expect(
      seen.split('\n').filter((line) => line.startsWith('arg:') && line.includes(TOKEN)),
    ).toEqual([]);
    expect(ran.stdout.includes(TOKEN)).toBe(false);
    // Read afresh at every call.
    writeFileSync(file, 'ghs_test9876543210\n');
    expect(run({ CONSOLA_GH_TOKEN_FILE: file }, []).seen).toBe('token:ghs_test9876543210\n');
  });

  it('leaves a GH_TOKEN that is set alone, and any file that is unreadable or empty', () => {
    const { root, run } = installed();
    const file = join(root, 'gh-token');
    writeFileSync(file, `${TOKEN}\n`);
    expect(run({ CONSOLA_GH_TOKEN_FILE: file, GH_TOKEN: 'ghs_test_env' }, []).seen).toBe(
      'token:ghs_test_env\n',
    );
    // An empty GH_TOKEN counts as unset.
    expect(run({ CONSOLA_GH_TOKEN_FILE: file, GH_TOKEN: '' }, []).seen).toBe(`token:${TOKEN}\n`);
    expect(run({}, ['auth', 'status']).seen).toBe('arg:auth\narg:status\ntoken:unset\n');
    expect(run({ CONSOLA_GH_TOKEN_FILE: join(root, 'missing') }, []).seen).toBe('token:unset\n');
    writeFileSync(file, '  \n');
    expect(run({ CONSOLA_GH_TOKEN_FILE: file }, []).seen).toBe('token:unset\n');
  });

  it('never hands the token on in a `token` the caller exported', () => {
    const { root, run } = installed();
    const file = join(root, 'gh-token');
    writeFileSync(file, `${TOKEN}\n`);
    const ran = run({ CONSOLA_GH_TOKEN_FILE: file, token: 'sprocket-caller' }, []);
    expect(ran.seen).toBe(`token:${TOKEN}\n`);
    expect(ran.token).toBe('unset\n');
    // With no file to read, the caller's own goes on as it was.
    expect(run({ token: 'sprocket-caller' }, []).token).toBe('sprocket-caller\n');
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
