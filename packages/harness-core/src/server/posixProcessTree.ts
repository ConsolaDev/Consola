// @effect-diagnostics nodeBuiltinImport:off - reads /proc synchronously: its callers run outside Effect, in a spawn's callback among them.
/**
 * A POSIX process tree as the kernel reports it: who a process is (pid with its start time, so a
 * reused pid never passes for the process it replaced), its children, and a signal to one of
 * them. Linux only, from /proc. The ACP adapter's session runtime records and ends the tree an
 * agent CLI leaves (`@consola/harness-acp`), and the lifted server's
 * `process/providerProcesses.ts`, which Claude's adapter and the adapters' shared infrastructure
 * read, records the CLI processes they spawn with it: two users, so it lives here, not in either.
 * Moved out of t3's `provider-acp` (`server/AcpSessionRuntime.ts`, where its types' names began
 * with `Acp`).
 */
import * as NodeFS from 'node:fs';
import * as Schema from 'effect/Schema';

export interface PosixProcessIdentity {
  readonly executable: string | undefined;
  readonly pgid: number;
  readonly pid: number;
  readonly ppid: number;
  readonly sid: number;
  readonly state?: string;
  readonly startTime: string;
}

export interface PosixProcessTreeController {
  readonly childPidsOf: (pid: number) => readonly number[];
  readonly childrenOf: (pid: number) => readonly PosixProcessIdentity[];
  readonly identity: (pid: number) => PosixProcessIdentity | undefined;
  readonly snapshot: () => readonly PosixProcessIdentity[];
  readonly signalProcess: (pid: number, signal: NodeJS.Signals) => void;
}

/** What `makePosixProcessTreeController` throws on a platform it cannot read. */
export class PosixProcessTreeUnsupportedError extends Schema.TaggedError<PosixProcessTreeUnsupportedError>()(
  'PosixProcessTreeUnsupportedError',
  { platform: Schema.String },
) {
  override get message(): string {
    return `Reading a process tree is unsupported on ${this.platform}`;
  }
}

function readLinuxProcessIdentity(pid: number): PosixProcessIdentity | undefined {
  try {
    const stat = NodeFS.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const commandEnd = stat.lastIndexOf(')');
    if (commandEnd < 0) return undefined;
    const fields = stat
      .slice(commandEnd + 2)
      .trim()
      .split(/\s+/);
    // After comm: state, ppid, pgrp, session, … starttime (field 22 / index 19).
    const state = fields[0];
    const ppid = Number(fields[1]);
    const pgid = Number(fields[2]);
    const sid = Number(fields[3]);
    const startTime = fields[19];
    if (
      state === undefined ||
      !Number.isSafeInteger(ppid) ||
      !Number.isSafeInteger(pgid) ||
      !Number.isSafeInteger(sid) ||
      startTime === undefined
    ) {
      return undefined;
    }
    let executable: string | undefined;
    try {
      executable = NodeFS.readlinkSync(`/proc/${pid}/exe`);
    } catch {
      executable = undefined;
    }
    return { executable, pgid, pid, ppid, sid, startTime, state };
  } catch {
    return undefined;
  }
}

/** Linux zombies keep pid/starttime until reaped; they are not live survivors. */
export function posixProcessIsZombie(process: PosixProcessIdentity): boolean {
  return process.state === 'Z';
}

function readLinuxChildPids(pid: number): readonly number[] {
  const childPids = new Set<number>();
  // oxlint-disable-next-line no-useless-assignment -- TypeScript wants a value before the try that sets it
  let taskIds: readonly string[] = [];
  try {
    taskIds = NodeFS.readdirSync(`/proc/${pid}/task`).filter((entry) =>
      /^[1-9][0-9]*$/.test(entry),
    );
  } catch {
    return [];
  }
  for (const taskId of taskIds) {
    try {
      for (const childPid of NodeFS.readFileSync(`/proc/${pid}/task/${taskId}/children`, 'utf8')
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map(Number)) {
        childPids.add(childPid);
      }
    } catch {}
  }
  return [...childPids];
}

function makeLinuxProcessTreeController(): PosixProcessTreeController {
  return {
    childPidsOf: readLinuxChildPids,
    childrenOf: (pid) =>
      readLinuxChildPids(pid).flatMap((childPid) => {
        const identity = readLinuxProcessIdentity(childPid);
        return identity === undefined ? [] : [identity];
      }),
    identity: readLinuxProcessIdentity,
    snapshot: () =>
      // By name only: withFileTypes lstats entries, which throws when a process exits mid-scan.
      NodeFS.readdirSync('/proc').flatMap((entry) => {
        if (!/^[1-9][0-9]*$/.test(entry)) return [];
        const identity = readLinuxProcessIdentity(Number(entry));
        return identity === undefined ? [] : [identity];
      }),
    signalProcess: (pid, signal) => process.kill(pid, signal),
  };
}

/** The process tree of this machine, or `PosixProcessTreeUnsupportedError` off Linux. */
export function makePosixProcessTreeController(
  platform: NodeJS.Platform,
): PosixProcessTreeController {
  if (platform === 'linux') return makeLinuxProcessTreeController();
  throw new PosixProcessTreeUnsupportedError({ platform });
}
