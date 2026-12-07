import { execFile } from 'node:child_process';
import * as path from 'node:path';
import { commandOf } from '../shared/shell';
import type { ShellProcess } from '../shared/shell';

/**
 * What runs in a session's shell besides the shell itself: every descendant
 * of its process, in the foreground or the background (`sleep 600 &`), read
 * from `ps` when a terminal's tab is about to close. node-pty's foreground
 * process would miss a background job, and shell integration would mean
 * changing the person's shell, so the process tree is the one answer that
 * sees both without touching the shell.
 *
 * `ps` runs by its path (`PS_PROGRAM`), never found on the PATH, with an
 * argument list, never through a shell, twice: once for every process's
 * parent and name, which finds the descendants, and, only when there are
 * some, once for their command lines. Each free-text column comes last in
 * its call, so a name or a command with spaces in it parses.
 */

/** Where `ps` is, on macOS and Linux alike: the PATH could name any program. */
export const PS_PROGRAM = '/bin/ps';

/** Runs `ps` with these arguments and answers what it printed. */
export type RunPs = (args: readonly string[]) => Promise<string>;

/** One row of `ps -A -o pid=,ppid=,comm=`. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  /** The executable's name, or its path on macOS. */
  name: string;
}

/** Every row of `ps -A -o pid=,ppid=,comm=`'s output; lines that are not one are skipped. */
export function parseProcessTable(output: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    if (match) rows.push({ pid: Number(match[1]), ppid: Number(match[2]), name: match[3] });
  }
  return rows;
}

/** Each process's command line, by pid, from `ps -o pid=,command=`'s output. */
export function parseCommands(output: string): Map<number, string> {
  const commands = new Map<number, string>();
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (match) commands.set(Number(match[1]), match[2]);
  }
  return commands;
}

/**
 * Every descendant of `root`, a parent before its children and siblings by
 * pid, so a list shows a command above what it started. A pid seen twice,
 * which a table read while processes come and go can hold, is walked once.
 */
export function descendantsOf(rows: readonly ProcessRow[], root: number): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  for (const row of rows) {
    if (row.pid === row.ppid) continue;
    children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  }
  for (const list of children.values()) list.sort((a, b) => a.pid - b.pid);
  const found: ProcessRow[] = [];
  const seen = new Set<number>([root]);
  const walk = (parent: number) => {
    for (const child of children.get(parent) ?? []) {
      if (seen.has(child.pid)) continue;
      seen.add(child.pid);
      found.push(child);
      walk(child.pid);
    }
  };
  walk(root);
  return found;
}

/** What a process is called in a list: its executable's file name, without a login shell's `-`. */
export function processName(name: string): string {
  const base = path.basename(name.trim());
  return base.startsWith('-') && base.length > 1 ? base.slice(1) : base;
}

/**
 * The processes running in the shell whose pid is `shellPid`, besides the
 * shell itself, as a list shows them: name, pid and command line. One that
 * ends between the two reads is left out, since it is no longer running.
 * Windows has no `ps`, and its shells are never asked about.
 */
export async function readShellProcesses(
  shellPid: number,
  ps: RunPs = runPs,
): Promise<ShellProcess[]> {
  if (process.platform === 'win32') return [];
  const found = descendantsOf(
    parseProcessTable(await ps(['-A', '-o', 'pid=,ppid=,comm='])),
    shellPid,
  );
  if (found.length === 0) return [];
  const commands = parseCommands(
    await ps(['-ww', '-o', 'pid=,command=', '-p', found.map((row) => row.pid).join(',')]),
  );
  return found.flatMap((row) => {
    const command = commands.get(row.pid);
    return command === undefined ? [] : [{ pid: row.pid, name: processName(row.name), command }];
  });
}

/**
 * Whether everything in `processes` runs one of `shown`, the commands the
 * person was shown (`commandOf`). What runs is compared, never pids: a
 * process that ended since does not count, and neither does a new pid
 * running a command that was shown, so a loop's `sleep 1` replaced by the
 * next `sleep 1` is still what the person saw. Only a command they were
 * not shown makes a difference.
 */
export function runsOnlyShown(
  processes: readonly ShellProcess[],
  shown: readonly string[],
): boolean {
  const commands = new Set(shown);
  return processes.every((each) => commands.has(commandOf(each)));
}

/**
 * `ps` itself. It exits 1 when none of the pids it was asked about is
 * running any more, which is an empty answer, not a failure.
 */
const runPs: RunPs = (args) =>
  new Promise((resolve, reject) => {
    execFile(
      PS_PROGRAM,
      [...args],
      { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 5000 },
      (error, stdout) => {
        if (!error || (error.code === 1 && !error.killed)) resolve(stdout);
        else reject(error);
      },
    );
  });
