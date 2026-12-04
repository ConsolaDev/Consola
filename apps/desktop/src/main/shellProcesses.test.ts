import { describe, expect, it, vi } from 'vitest';
import {
  descendantsOf,
  parseCommands,
  parseProcessTable,
  processName,
  PS_PROGRAM,
  readShellProcesses,
  samePids,
} from './shellProcesses';

// `ps -A -o pid=,ppid=,comm=` on macOS: right-aligned numbers, then the
// executable's path, which can hold spaces.
const TABLE = [
  '    1     0 /sbin/launchd',
  '  500     1 /Applications/Consola.app/Contents/MacOS/Consola',
  '  900   500 -zsh',
  '  901   900 /bin/sleep',
  '  905   900 /Users/sprocket/.nvm/versions/node/v26.13.1/bin/node',
  '  906   905 /Applications/Visual Studio Code.app/Contents/MacOS/Electron',
  '  903   900 git',
  '  950   500 -zsh',
  '  951   950 /bin/sleep',
  'not a row',
  '',
].join('\n');

describe('parseProcessTable', () => {
  it('reads each row’s pid, parent and name, a name with spaces included', () => {
    const rows = parseProcessTable(TABLE);
    expect(rows).toHaveLength(9);
    expect(rows[0]).toEqual({ pid: 1, ppid: 0, name: '/sbin/launchd' });
    expect(rows.find((row) => row.pid === 906)?.name).toBe(
      '/Applications/Visual Studio Code.app/Contents/MacOS/Electron',
    );
  });
});

describe('descendantsOf', () => {
  it('walks every descendant, a parent before its children and siblings by pid', () => {
    const found = descendantsOf(parseProcessTable(TABLE), 900).map((row) => row.pid);
    expect(found).toEqual([901, 903, 905, 906]);
  });

  it('finds nothing under an idle shell, or one not in the table', () => {
    const idle = parseProcessTable('  900   500 -zsh\n  500     1 Consola\n');
    expect(descendantsOf(idle, 900)).toEqual([]);
    expect(descendantsOf(parseProcessTable(TABLE), 4242)).toEqual([]);
  });

  it('walks a pid seen twice once, and never loops', () => {
    const rows = [
      { pid: 2, ppid: 1, name: 'a' },
      { pid: 2, ppid: 1, name: 'a' },
      { pid: 3, ppid: 2, name: 'b' },
      { pid: 2, ppid: 3, name: 'a' },
      { pid: 4, ppid: 4, name: 'self' },
    ];
    expect(descendantsOf(rows, 1).map((row) => row.pid)).toEqual([2, 3]);
  });
});

describe('parseCommands', () => {
  it('reads each pid’s whole command line', () => {
    const commands = parseCommands('  901 sleep 600\n  905 node ./server.js --port 5173\n');
    expect(commands.get(901)).toBe('sleep 600');
    expect(commands.get(905)).toBe('node ./server.js --port 5173');
  });
});

describe('processName', () => {
  it('is the executable’s file name, without a login shell’s dash', () => {
    expect(processName('/bin/sleep')).toBe('sleep');
    expect(processName('-zsh')).toBe('zsh');
    expect(processName('git')).toBe('git');
    expect(processName('-')).toBe('-');
  });
});

describe('readShellProcesses', () => {
  it.runIf(process.platform !== 'win32')(
    'reads the tree with an argument list, then the descendants’ command lines',
    async () => {
      const ps = vi.fn(async (args: readonly string[]) =>
        args.includes('-A')
          ? TABLE
          : '  901 sleep 600\n  903 git fetch\n  905 node server.js\n  906 Electron --type=gpu\n',
      );
      expect(await readShellProcesses(900, ps)).toEqual([
        { pid: 901, name: 'sleep', command: 'sleep 600' },
        { pid: 903, name: 'git', command: 'git fetch' },
        { pid: 905, name: 'node', command: 'node server.js' },
        { pid: 906, name: 'Electron', command: 'Electron --type=gpu' },
      ]);
      expect(ps).toHaveBeenNthCalledWith(1, ['-A', '-o', 'pid=,ppid=,comm=']);
      expect(ps).toHaveBeenNthCalledWith(2, [
        '-ww',
        '-o',
        'pid=,command=',
        '-p',
        '901,903,905,906',
      ]);
    },
  );

  it.runIf(process.platform !== 'win32')('asks nothing more of an idle shell', async () => {
    const ps = vi.fn(async () => '  900   500 -zsh\n');
    expect(await readShellProcesses(900, ps)).toEqual([]);
    expect(ps).toHaveBeenCalledTimes(1);
  });

  it.runIf(process.platform !== 'win32')(
    'leaves out a process that ended between the two reads',
    async () => {
      const ps = vi.fn(async (args: readonly string[]) =>
        args.includes('-A') ? TABLE : '  903 git fetch\n',
      );
      expect((await readShellProcesses(900, ps)).map((each) => each.pid)).toEqual([903]);
    },
  );

  it.runIf(process.platform !== 'win32')(
    'runs ps by its path, whatever the PATH names',
    async () => {
      expect(PS_PROGRAM).toBe('/bin/ps');
      const path = process.env.PATH;
      process.env.PATH = '/nowhere';
      try {
        // The test's own process has no children worth naming; ps must run all the same.
        await expect(readShellProcesses(process.pid)).resolves.toEqual(expect.any(Array));
      } finally {
        process.env.PATH = path;
      }
    },
  );

  it.runIf(process.platform !== 'win32')('reads a real shell’s child', async () => {
    const { spawn } = await import('node:child_process');
    const shell = spawn('/bin/sh', ['-c', 'sleep 30 & wait'], { stdio: 'ignore' });
    let sleeper: number | undefined;
    try {
      await vi.waitFor(
        async () => {
          const found = await readShellProcesses(shell.pid!);
          sleeper = found.find((each) => each.name === 'sleep')?.pid;
          expect(found.find((each) => each.name === 'sleep')?.command).toBe('sleep 30');
        },
        { timeout: 5000, interval: 100 },
      );
    } finally {
      shell.kill('SIGKILL');
      if (sleeper !== undefined) process.kill(sleeper, 'SIGKILL');
    }
  });
});

describe('samePids', () => {
  const listed = (...pids: number[]) => pids.map((pid) => ({ pid, name: 'x', command: 'x' }));

  it('is the same set of pids, in any order', () => {
    expect(samePids(listed(), [])).toBe(true);
    expect(samePids(listed(1, 2), [2, 1])).toBe(true);
    expect(samePids(listed(1, 2), [1])).toBe(false);
    expect(samePids(listed(1), [1, 2])).toBe(false);
    expect(samePids(listed(1, 3), [1, 2])).toBe(false);
  });
});
