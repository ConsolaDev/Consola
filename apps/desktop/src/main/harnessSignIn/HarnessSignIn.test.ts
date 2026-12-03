import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HarnessSignInState } from '../../shared/harnessSignIn';
import { signInStateForRun } from '../../shared/harnessSignIn';
import type { HarnessConfig, HarnessDriver } from '../drivers/HarnessDriver';
import {
  HarnessSignIn,
  NO_SIGN_IN,
  SIGN_IN_FAILED,
  SIGN_IN_KILL_MS,
  SIGN_IN_TIMED_OUT,
  SIGN_IN_TIMEOUT_MS,
} from './HarnessSignIn';
import type { HarnessSignInDeps, SignInProcess } from './HarnessSignIn';
import { endSignIn, spawnSignIn } from './signInProcess';

const CONFIG: HarnessConfig = { configDir: '/Users/sprocket/.claude-personal', extraArgs: [] };

function driver(overrides: Partial<HarnessDriver> = {}): HarnessDriver {
  return {
    id: 'claude',
    configDirEnvVar: 'CLAUDE_CONFIG_DIR',
    resolveBinary: () => 'claude',
    profileDir: () => '/Users/sprocket/.claude',
    buildSessionArgs: () => [],
    toolPolicyProblem: () => null,
    composeEnv: (config, base) => ({ ...base, CLAUDE_CONFIG_DIR: config.configDir }),
    probeHealth: async () => ({
      available: true,
      resolvedBinary: 'claude',
      account: { emailAddress: 'alice@sprocket.test' },
    }),
    signInCommand: () => ({ binary: 'claude', args: ['auth', 'login'] }),
    ...overrides,
  };
}

/** A command that ends when the test says so. */
class FakeProcess extends EventEmitter {
  public readonly stdout = new EventEmitter();
  public readonly stderr = new EventEmitter();
}

function setUp(overrides: Partial<HarnessSignInDeps> = {}) {
  const spawned: FakeProcess[] = [];
  const spawn = vi.fn((): SignInProcess => {
    const child = new FakeProcess();
    spawned.push(child);
    return child;
  });
  const end = vi.fn();
  const forgetCapabilities = vi.fn();
  const signIn = new HarnessSignIn({
    spawn,
    end,
    loginEnv: () => ({ PATH: '/usr/bin' }),
    homedir: () => '/Users/sprocket',
    forgetCapabilities,
    ...overrides,
  });
  const states: HarnessSignInState[] = [];
  signIn.onChange((_key, state) => states.push(state));
  return { signIn, spawn, spawned, end, forgetCapabilities, states };
}

const settled = async (signIn: HarnessSignIn, of: HarnessDriver, config = CONFIG) => {
  await vi.waitFor(() => expect(signIn.state(of, config).phase).not.toBe('waiting'), {
    timeout: 8_000,
  });
  return signIn.state(of, config);
};

describe('HarnessSignIn', () => {
  it("runs the driver's command from home, over the login environment with the harness's own", () => {
    const { signIn, spawn } = setUp();
    expect(signIn.state(driver(), CONFIG)).toEqual({ phase: 'signed_out' });
    expect(signIn.start(driver(), CONFIG, 'run-1')).toBeNull();
    expect(spawn).toHaveBeenCalledWith('claude', ['auth', 'login'], {
      cwd: '/Users/sprocket',
      env: { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/Users/sprocket/.claude-personal' },
    });
    expect(signIn.state(driver(), CONFIG)).toEqual({ phase: 'waiting', runIds: ['run-1'] });
  });

  it('says who it is signed in as, and asks the harness afresh for what it offers', async () => {
    const { signIn, spawned, forgetCapabilities, states } = setUp();
    const claude = driver();
    signIn.start(claude, CONFIG, 'run-1');
    spawned[0].emit('close', 0);
    expect(await settled(signIn, claude)).toEqual({
      phase: 'signed_in',
      runIds: ['run-1'],
      account: 'alice@sprocket.test',
    });
    expect(forgetCapabilities).toHaveBeenCalledWith(claude, CONFIG);
    expect(states.map((state) => state.phase)).toEqual(['waiting', 'signed_in']);
  });

  it('is signed in with no name when the CLI names nobody, or cannot be asked', async () => {
    for (const probeHealth of [
      async () => ({ available: true, resolvedBinary: 'claude' }),
      () => Promise.reject(new Error('mid-upgrade')),
    ]) {
      const { signIn, spawned } = setUp();
      const claude = driver({ probeHealth });
      signIn.start(claude, CONFIG, 'run-1');
      spawned[0].emit('close', 0);
      expect(await settled(signIn, claude)).toEqual({ phase: 'signed_in', runIds: ['run-1'] });
    }
  });

  it('says why it failed in one line with no link in it', async () => {
    const { signIn, spawned, states } = setUp();
    const claude = driver();
    signIn.start(claude, CONFIG, 'run-1');
    spawned[0].stdout.emit('data', 'visit: https://claude.ai/oauth/authorize?state=SECRET\n');
    spawned[0].stderr.emit('data', Buffer.from('Login failed: access denied\n'));
    spawned[0].emit('close', 1);
    expect(await settled(signIn, claude)).toEqual({
      phase: 'failed',
      runIds: ['run-1'],
      words: `${SIGN_IN_FAILED} Login failed: access denied`,
    });
    expect(JSON.stringify(states)).not.toContain('SECRET');
  });

  it('runs one at a time for a harness: a second press joins it, under another record too', () => {
    const { signIn, spawn } = setUp();
    signIn.start(driver(), CONFIG, 'run-1');
    signIn.start(driver(), { ...CONFIG }, 'run-2');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(signIn.state(driver(), CONFIG)).toEqual({
      phase: 'waiting',
      runIds: ['run-1', 'run-2'],
    });
    // Another profile is another sign-in.
    signIn.start(driver(), { ...CONFIG, configDir: '/Users/sprocket/.claude-work' }, 'run-3');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('is signed out again at once when the person cancels, and can start again', async () => {
    const { signIn, spawned, end } = setUp();
    const claude = driver();
    signIn.start(claude, CONFIG, 'run-1');
    signIn.cancel(claude, CONFIG);
    expect(end).toHaveBeenCalledWith(spawned[0], 'SIGTERM');
    expect(signIn.state(claude, CONFIG)).toEqual({ phase: 'signed_out' });

    signIn.start(claude, CONFIG, 'run-1');
    // The first one ending late says nothing about the second.
    spawned[0].emit('close', null);
    expect(signIn.state(claude, CONFIG)).toEqual({ phase: 'waiting', runIds: ['run-1'] });
    spawned[1].emit('close', 0);
    expect((await settled(signIn, claude)).phase).toBe('signed_in');
  });

  it('signals nothing once the command is over', async () => {
    const { signIn, spawned, end } = setUp();
    const claude = driver();
    signIn.start(claude, CONFIG, 'run-1');
    spawned[0].emit('close', 0);
    // Still asking who it is signed in as.
    signIn.cancel(claude, CONFIG);
    signIn.stopAll();
    expect(end).not.toHaveBeenCalled();
    expect((await settled(signIn, claude)).phase).toBe('signed_in');
  });

  it('gives the person ten minutes, then ends it, and kills one that stays', async () => {
    vi.useFakeTimers();
    try {
      const { signIn, spawned, end } = setUp();
      const claude = driver();
      signIn.start(claude, CONFIG, 'run-1');
      await vi.advanceTimersByTimeAsync(SIGN_IN_TIMEOUT_MS);
      expect(end).toHaveBeenLastCalledWith(spawned[0], 'SIGTERM');
      await vi.advanceTimersByTimeAsync(SIGN_IN_KILL_MS);
      expect(end).toHaveBeenLastCalledWith(spawned[0], 'SIGKILL');
      spawned[0].emit('close', null);
      expect(signIn.state(claude, CONFIG)).toEqual({
        phase: 'failed',
        runIds: ['run-1'],
        words: SIGN_IN_TIMED_OUT,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends what runs as Consola quits', () => {
    const { signIn, spawned, end } = setUp();
    signIn.start(driver(), CONFIG, 'run-1');
    signIn.stopAll();
    expect(end).toHaveBeenCalledExactlyOnceWith(spawned[0], 'SIGTERM');
  });

  it("says a command that is not there in the driver's own words", async () => {
    const missing = driver({
      probeHealth: async () => ({
        available: false,
        resolvedBinary: 'claude',
        error: 'Not found — `claude` is not installed or not on PATH.',
      }),
    });
    const late = setUp();
    late.signIn.start(missing, CONFIG, 'run-1');
    late.spawned[0].emit('error', new Error('spawn claude ENOENT'));
    late.spawned[0].emit('close', -2);
    const atOnce = setUp();
    const refused = driver({
      ...missing,
      signInCommand: () => {
        throw new Error('refused the ambient claude CLI');
      },
    });
    atOnce.signIn.start(refused, CONFIG, 'run-1');
    const words = 'Not found — `claude` is not installed or not on PATH.';
    const failed = { phase: 'failed', runIds: ['run-1'], words };
    expect(await settled(late.signIn, missing)).toEqual(failed);
    await vi.waitFor(() => expect(atOnce.signIn.state(refused, CONFIG)).toEqual(failed));
    expect(atOnce.spawn).not.toHaveBeenCalled();
  });

  it('refuses a CLI with no sign-in of its own', () => {
    const { signIn, spawn } = setUp();
    expect(signIn.start(driver({ signInCommand: undefined }), CONFIG, 'run-1')).toBe(NO_SIGN_IN);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('belongs to the runs it was asked for: a later failure reads as signed out', async () => {
    const { signIn, spawned } = setUp();
    const claude = driver();
    signIn.start(claude, CONFIG, 'run-1');
    spawned[0].emit('close', 0);
    const state = await settled(signIn, claude);
    expect(signInStateForRun(state, 'run-1').phase).toBe('signed_in');
    expect(signInStateForRun(state, 'run-2').phase).toBe('signed_out');
    expect(signInStateForRun(state, null).phase).toBe('signed_out');

    signIn.start(claude, CONFIG, 'run-2');
    expect(signIn.state(claude, CONFIG)).toEqual({ phase: 'waiting', runIds: ['run-2'] });
  });
});

describe('a real command', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-sign-in-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** A stub CLI: a script this test wrote, run by the test's own Node. */
  function stub(source: string): HarnessDriver {
    const script = path.join(dir, 'stub.cjs');
    fs.writeFileSync(script, source);
    return driver({ signInCommand: () => ({ binary: process.execPath, args: [script] }) });
  }
  const real = () =>
    setUp({
      spawn: spawnSignIn,
      end: endSignIn,
      loginEnv: () => ({ PATH: process.env.PATH }),
      homedir: () => dir,
    });

  it('runs from home with its stdin open, and ends as the person finishes', async () => {
    const { signIn } = real();
    const seen = path.join(dir, 'seen.json');
    const claude = stub(`
      let ended = false;
      process.stdin.on('end', () => { ended = true; }).resume();
      setTimeout(() => {
        require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({
          cwd: require('node:fs').realpathSync(process.cwd()),
          profile: process.env.CLAUDE_CONFIG_DIR,
          ended,
        }));
        process.exit(0);
      }, 200);
    `);
    signIn.start(claude, CONFIG, 'run-1');
    expect((await settled(signIn, claude)).phase).toBe('signed_in');
    expect(JSON.parse(fs.readFileSync(seen, 'utf8'))).toEqual({
      cwd: fs.realpathSync(dir),
      profile: CONFIG.configDir,
      ended: false,
    });
  });

  it('fails in its words', async () => {
    const { signIn } = real();
    const claude = stub(
      "console.log('visit: https://claude.ai/x?state=SECRET'); console.error('Login failed: no'); process.exit(1);",
    );
    signIn.start(claude, CONFIG, 'run-1');
    expect(await settled(signIn, claude)).toMatchObject({
      phase: 'failed',
      words: `${SIGN_IN_FAILED} Login failed: no`,
    });
  });

  it.skipIf(process.platform === 'win32')('ends with everything it started', async () => {
    const { signIn } = real();
    const pids = path.join(dir, 'pids');
    const claude = stub(`
      const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)']);
      require('node:fs').writeFileSync(${JSON.stringify(pids)}, process.pid + ' ' + child.pid);
      setInterval(() => {}, 1000);
    `);
    signIn.start(claude, CONFIG, 'run-1');
    await vi.waitFor(() => expect(fs.readFileSync(pids, 'utf8')).toMatch(/^\d+ \d+$/), {
      timeout: 8_000,
    });
    signIn.cancel(claude, CONFIG);
    const gone = (pid: number) => {
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    };
    const both = fs.readFileSync(pids, 'utf8').split(' ').map(Number);
    await vi.waitFor(() => expect(both.every(gone)).toBe(true), { timeout: 8_000 });
  });
});
