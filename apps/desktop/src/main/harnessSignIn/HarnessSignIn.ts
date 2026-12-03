import type { HarnessSignInState } from '../../shared/harnessSignIn';
import { SIGNED_OUT } from '../../shared/harnessSignIn';
import { oneLine } from '../../shared/oneLine';
import type { HarnessProbeResult } from '../../shared/types';
import { signature } from '../HarnessCapabilitiesCache';
import type { HarnessConfig, HarnessDriver } from '../drivers';
import { SignInOutput } from './signInWords';

/**
 * Signs a harness in by running its CLI's own sign-in (`signInCommand`),
 * which opens the person's browser itself and ends when they are done.
 * Consola holds no credential: the CLI keeps it, in the profile the harness
 * points at, and all main learns is how the command ended.
 *
 * - **One at a time per harness**, by what it launches as (`signature`): a
 *   second press, from another conversation or another window, joins the one
 *   that runs.
 * - **It belongs to the failures it was asked for** (`runIds`): the state
 *   names the failed runs, and a run that fails signed out later reads as
 *   signed out again, so "signed in" never sticks.
 * - **It ends.** The person's Cancel, ten minutes, or Consola quitting ends
 *   the command's whole process group. Its stdin is a pipe nobody writes: a
 *   CLI that asks for a pasted code waits for the browser instead.
 * - **What it prints stays here.** Only its end is kept, and only to say why
 *   it failed, in one line with every address taken out (`signInWords.ts`).
 */

/** How long the person has to finish in the browser. */
export const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

/** How long an ended sign-in has to stop before it is killed. */
export const SIGN_IN_KILL_MS = 3_000;

export const SIGN_IN_TIMED_OUT = 'Sign-in was not finished within 10 minutes.';
export const SIGN_IN_FAILED = 'Sign-in did not finish.';
export const NO_SIGN_IN = 'Consola cannot start a sign-in for this agent.';

/** The running command, as this class uses it: a child process, or a test's stand-in. */
export interface SignInProcess {
  readonly stdout: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown };
  readonly stderr: { on(event: 'data', listener: (chunk: Buffer | string) => void): unknown };
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: (code: number | null) => void): unknown;
}

export interface HarnessSignInDeps {
  /** Starts the command in its own process group, its stdin a pipe. Throws when it cannot. */
  spawn(
    binary: string,
    args: readonly string[],
    options: { cwd: string; env: NodeJS.ProcessEnv },
  ): SignInProcess;
  /** Ends the command's whole process group. */
  end(child: SignInProcess, signal: 'SIGTERM' | 'SIGKILL'): void;
  /** The login environment every launch starts from. */
  loginEnv(): NodeJS.ProcessEnv;
  homedir(): string;
  /** The harness's capabilities name the account it was signed in as: ask again. */
  forgetCapabilities(driver: HarnessDriver, config: HarnessConfig): void;
  log?: (line: string) => void;
}

interface Running {
  child: SignInProcess;
  runIds: Set<string>;
  timers: Array<ReturnType<typeof setTimeout>>;
  /** Why it was ended, when main ended it. */
  endedAs: 'cancelled' | 'timed_out' | null;
  /** The command is over: its process group is nobody's to signal any more. */
  over: boolean;
}

export class HarnessSignIn {
  private readonly running = new Map<string, Running>();
  /** Where each harness stands; absent reads as signed out. */
  private readonly states = new Map<string, HarnessSignInState>();
  private readonly listeners = new Set<(key: string, state: HarnessSignInState) => void>();

  constructor(private readonly deps: HarnessSignInDeps) {}

  public state(driver: HarnessDriver, config: HarnessConfig): HarnessSignInState {
    return this.states.get(signature(driver.id, config)) ?? SIGNED_OUT;
  }

  /** Hears each change, by the harness's launch signature. Answers the way to stop. */
  public onChange(listener: (key: string, state: HarnessSignInState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Starts the sign-in for a failed run, or joins the one that runs. Null, or why not, in words. */
  public start(driver: HarnessDriver, config: HarnessConfig, runId: string): string | null {
    if (!driver.signInCommand) return NO_SIGN_IN;
    const key = signature(driver.id, config);
    const under = this.running.get(key);
    if (under && under.endedAs === null) {
      under.runIds.add(runId);
      this.set(key, { phase: 'waiting', runIds: [...under.runIds] });
      return null;
    }
    const runIds = new Set([runId]);
    let child: SignInProcess;
    try {
      const { binary, args } = driver.signInCommand(config);
      child = this.deps.spawn(binary, args, {
        cwd: this.deps.homedir(),
        env: driver.composeEnv(config, this.deps.loginEnv()),
      });
    } catch (error) {
      void this.couldNotStart(driver, config, key, runIds, error);
      return null;
    }
    const running: Running = { child, runIds, timers: [], endedAs: null, over: false };
    this.running.set(key, running);
    this.set(key, { phase: 'waiting', runIds: [...runIds] });

    const output = new SignInOutput();
    const keep = (chunk: Buffer | string) => output.add(chunk.toString());
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const cap = setTimeout(() => this.end(running, 'timed_out'), SIGN_IN_TIMEOUT_MS);
    cap.unref?.();
    running.timers.push(cap);

    // A spawn that fails says `error`, and may or may not say `close` after it.
    const finish = (settle: () => void) => {
      if (running.over) return;
      running.over = true;
      for (const timer of running.timers) clearTimeout(timer);
      settle();
    };
    child.on('error', (error) =>
      finish(() => void this.couldNotStart(driver, config, key, running.runIds, error, running)),
    );
    child.on('close', (code) =>
      finish(() => void this.ended(driver, config, key, running, code, output)),
    );
    return null;
  }

  /** The person gives up: signed out again, at once, while the command ends behind it. */
  public cancel(driver: HarnessDriver, config: HarnessConfig): void {
    const key = signature(driver.id, config);
    const running = this.running.get(key);
    if (!running || running.over || running.endedAs !== null) return;
    this.end(running, 'cancelled');
    this.set(key, SIGNED_OUT);
  }

  /** Consola quits: no sign-in outlives it. */
  public stopAll(): void {
    for (const running of this.running.values()) {
      if (running.over) continue;
      for (const timer of running.timers) clearTimeout(timer);
      running.endedAs ??= 'cancelled';
      this.deps.end(running.child, 'SIGTERM');
    }
  }

  private end(running: Running, as: 'cancelled' | 'timed_out'): void {
    if (running.endedAs !== null) return;
    running.endedAs = as;
    this.deps.end(running.child, 'SIGTERM');
    const kill = setTimeout(() => this.deps.end(running.child, 'SIGKILL'), SIGN_IN_KILL_MS);
    kill.unref?.();
    running.timers.push(kill);
  }

  private async ended(
    driver: HarnessDriver,
    config: HarnessConfig,
    key: string,
    running: Running,
    code: number | null,
    output: SignInOutput,
  ): Promise<void> {
    if (running.endedAs === 'cancelled') {
      this.settle(key, running, SIGNED_OUT);
      return;
    }
    if (running.endedAs === 'timed_out') {
      this.settle(key, running, this.failed(running.runIds, SIGN_IN_TIMED_OUT));
      return;
    }
    if (code !== 0) {
      const words = output.lastWords();
      this.settle(
        key,
        running,
        this.failed(running.runIds, words ? `${SIGN_IN_FAILED} ${words}` : SIGN_IN_FAILED),
      );
      return;
    }
    this.deps.forgetCapabilities(driver, config);
    const account = (await this.probe(driver, config))?.account?.emailAddress;
    this.settle(key, running, {
      phase: 'signed_in',
      runIds: [...running.runIds],
      ...(account ? { account } : {}),
    });
  }

  /** The command never ran: the driver's own probe says why in words, as Settings does. */
  private async couldNotStart(
    driver: HarnessDriver,
    config: HarnessConfig,
    key: string,
    runIds: ReadonlySet<string>,
    error: unknown,
    running?: Running,
  ): Promise<void> {
    const said = (await this.probe(driver, config))?.error;
    const words = said ?? (error instanceof Error ? error.message : String(error));
    const state = this.failed(runIds, oneLine(words) || SIGN_IN_FAILED);
    if (running) this.settle(key, running, state);
    else if (!this.running.has(key)) this.set(key, state);
  }

  private async probe(
    driver: HarnessDriver,
    config: HarnessConfig,
  ): Promise<HarnessProbeResult | undefined> {
    try {
      return await driver.probeHealth(config);
    } catch (error) {
      this.deps.log?.(
        `Could not probe ${driver.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  private failed(runIds: ReadonlySet<string>, words: string): HarnessSignInState {
    return { phase: 'failed', runIds: [...runIds], words };
  }

  /** The sign-in is over. One the person already replaced (cancelled, then pressed again) says nothing. */
  private settle(key: string, running: Running, state: HarnessSignInState): void {
    if (this.running.get(key) !== running) return;
    this.running.delete(key);
    this.set(key, state);
  }

  private set(key: string, state: HarnessSignInState): void {
    const before = this.states.get(key) ?? SIGNED_OUT;
    if (before.phase === 'signed_out' && state.phase === 'signed_out') return;
    if (state.phase === 'signed_out') this.states.delete(key);
    else this.states.set(key, state);
    for (const listener of [...this.listeners]) listener(key, state);
  }
}
