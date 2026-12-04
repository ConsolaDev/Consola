import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebContents } from 'electron';
const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node-pty', () => ({ spawn }));
vi.mock('./LoginEnvironment', () => ({
  getLoginEnv: () => ({ SHELL: '/bin/zsh', PATH: '/usr/bin' }),
}));
import { ShellManager } from './ShellManager';
import { commandOf } from '../shared/shell';
import type { ShellProcess } from '../shared/shell';

let nextPid = 4000;
function fakePty() {
  let data: (text: string) => void = () => {};
  let exit: (event: { exitCode: number }) => void = () => {};
  const child = {
    onData: vi.fn((callback) => {
      data = callback;
      return { dispose: vi.fn() };
    }),
    onExit: vi.fn((callback) => {
      exit = callback;
      return { dispose: vi.fn() };
    }),
    pid: nextPid++,
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
  };
  spawn.mockReturnValueOnce(child);
  return { child, feed: (text: string) => data(text), exit: () => exit({ exitCode: 0 }) };
}
const owner = () => ({ send: vi.fn(), isDestroyed: () => false }) as unknown as WebContents;
const options = { instanceId: 'session-a', terminalId: '1', cols: 80, rows: 24 };
beforeEach(() => spawn.mockReset());

describe('session shells', () => {
  it('spawns once, preserves shell state on reattach, and replays background output with its sequence', async () => {
    const manager = new ShellManager();
    const pty = fakePty();
    const first = owner();
    try {
      await manager.attach(options, '/checkout/a', first);
      manager.input(options.instanceId, '1', 'export TEST=kept\r', first);
      pty.feed('background output\r\n');
      const second = owner();
      const snapshot = await manager.attach(options, '/different/path', second);
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawn).toHaveBeenCalledWith(
        '/bin/zsh',
        ['-il'],
        expect.objectContaining({ cwd: '/checkout/a' }),
      );
      expect(snapshot.replay).toContain('background output');
      expect(snapshot.sequence).toBe(1);
      expect(snapshot.cwd).toBe('/checkout/a');
      expect(pty.child.write).toHaveBeenCalledWith('export TEST=kept\r');
      manager.input(options.instanceId, '1', 'wrong owner', first);
      expect(pty.child.write).toHaveBeenCalledTimes(1);
      manager.resize(options.instanceId, '1', 100, 30, second);
      expect(pty.child.resize).toHaveBeenCalledWith(100, 30);
    } finally {
      manager.destroyAll();
    }
  });

  it('isolates sessions and kills only the removed shell', async () => {
    const manager = new ShellManager();
    const a = fakePty();
    const b = fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    await manager.attach({ ...options, instanceId: 'b' }, '/b', view);
    manager.destroy(options.instanceId);
    expect(a.child.kill).toHaveBeenCalledTimes(1);
    expect(b.child.kill).not.toHaveBeenCalled();
    manager.input('b', '1', 'pwd\r', view);
    expect(b.child.write).toHaveBeenCalledWith('pwd\r');
    manager.destroyAll();
    expect(b.child.kill).toHaveBeenCalledTimes(1);
  });

  it('keeps exited output until explicit restart and does not restart a running shell', async () => {
    const manager = new ShellManager();
    const a = fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    await manager.restart(options, '/a', view);
    expect(spawn).toHaveBeenCalledTimes(1);
    a.feed('goodbye');
    a.exit();
    const snapshot = await manager.attach(options, '/a', view);
    expect(snapshot.exited).toBe(true);
    expect(snapshot.replay).toContain('goodbye');
    fakePty();
    expect((await manager.restart(options, '/a', view)).exited).toBe(false);
    expect(spawn).toHaveBeenCalledTimes(2);
    manager.destroyAll();
  });

  it('allows retry after spawn failure and rejects invalid dimensions', async () => {
    const manager = new ShellManager();
    spawn.mockImplementationOnce(() => {
      throw new Error('missing shell');
    });
    await expect(manager.attach(options, '/a', owner())).rejects.toThrow('missing shell');
    fakePty();
    await manager.attach(options, '/a', owner());
    await expect(manager.attach({ ...options, cols: -1 }, '/a', owner())).rejects.toThrow(
      'dimensions',
    );
    manager.destroyAll();
  });
});

/** A process list as `readShellProcesses` answers it, by pid, each a `sleep 600`. */
const running = (...pids: number[]): ShellProcess[] =>
  pids.map((pid) => ({ pid, name: 'sleep', command: 'sleep 600' }));

describe('a session with several shells', () => {
  it('keeps one shell per terminal, each with its own input, output and size', async () => {
    const manager = new ShellManager();
    const one = fakePty();
    const two = fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    await manager.attach({ ...options, terminalId: '2' }, '/a', view);
    expect(spawn).toHaveBeenCalledTimes(2);
    manager.input(options.instanceId, '2', 'ls\r', view);
    expect(two.child.write).toHaveBeenCalledWith('ls\r');
    expect(one.child.write).not.toHaveBeenCalled();
    manager.resize(options.instanceId, '1', 90, 20, view);
    expect(one.child.resize).toHaveBeenCalledWith(90, 20);
    expect(two.child.resize).not.toHaveBeenCalled();
    two.feed('only two\r\n');
    await vi.waitFor(() =>
      expect(view.send).toHaveBeenCalledWith('shell:data', {
        instanceId: options.instanceId,
        terminalId: '2',
        data: 'only two\r\n',
        sequence: 1,
      }),
    );
    expect(manager.pids(options.instanceId)).toEqual([one.child.pid, two.child.pid]);
    manager.destroyAll();
  });

  it('destroying the session ends every shell it has, and no other session’s', async () => {
    const manager = new ShellManager();
    const one = fakePty();
    const two = fakePty();
    const other = fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    await manager.attach({ ...options, terminalId: '2' }, '/a', view);
    await manager.attach({ ...options, instanceId: 'session-b' }, '/b', view);
    manager.destroy(options.instanceId);
    expect(one.child.kill).toHaveBeenCalledTimes(1);
    expect(two.child.kill).toHaveBeenCalledTimes(1);
    expect(other.child.kill).not.toHaveBeenCalled();
    expect(manager.pids(options.instanceId)).toEqual([]);
    manager.destroyAll();
  });

  it('lists what runs in one shell, and nothing for a shell never started or exited', async () => {
    const read = vi.fn(async (_pid: number) => running(7001, 7002));
    const manager = new ShellManager(read);
    const one = fakePty();
    const view = owner();
    expect(await manager.processes(options.instanceId, '1', view, false)).toEqual([]);
    await manager.attach(options, '/a', view);
    expect(await manager.processes(options.instanceId, '1', view, false)).toEqual(
      running(7001, 7002),
    );
    expect(read).toHaveBeenCalledWith(one.child.pid);
    one.exit();
    expect(await manager.processes(options.instanceId, '1', view, false)).toEqual([]);
    manager.destroyAll();
  });

  it('closes a shell while what runs in it is what the person saw, and only that shell', async () => {
    const read = vi.fn(async (_pid: number) => running(7001));
    const manager = new ShellManager(read);
    const one = fakePty();
    const two = fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    await manager.attach({ ...options, terminalId: '2' }, '/a', view);
    expect(await manager.close(options.instanceId, '1', ['sleep 600'], view, false)).toEqual({
      closed: true,
    });
    expect(one.child.kill).toHaveBeenCalledTimes(1);
    expect(two.child.kill).not.toHaveBeenCalled();
    expect(manager.pids(options.instanceId)).toEqual([two.child.pid]);
    manager.destroyAll();
  });

  it('refuses a close when a command the person was not shown runs, and says what runs now', async () => {
    const read = vi.fn(async (_pid: number) => [
      ...running(7001),
      { pid: 7003, name: 'node', command: 'node server.js' },
    ]);
    const manager = new ShellManager(read);
    const one = fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    // Nothing ran when the person was shown nothing; something started since.
    expect(await manager.close(options.instanceId, '1', [], view, false)).toEqual({
      closed: false,
      processes: await read(0),
    });
    // The person saw the sleep, not the server.
    expect((await manager.close(options.instanceId, '1', ['sleep 600'], view, false)).closed).toBe(
      false,
    );
    expect(one.child.kill).not.toHaveBeenCalled();
    // Both, in another order, close it.
    expect(
      await manager.close(options.instanceId, '1', ['node server.js', 'sleep 600'], view, false),
    ).toEqual({ closed: true });
    expect(one.child.kill).toHaveBeenCalledTimes(1);
  });

  it('closes a shell whose processes churn under commands the person saw', async () => {
    // `sleep 600 & while true; do date; sleep 1; done`: every second a new
    // `sleep 1`, with a new pid, and a `date` that has ended by the next read.
    const sleep600 = { pid: 7001, name: 'sleep', command: 'sleep 600' };
    const sleep1 = (pid: number): ShellProcess => ({ pid, name: 'sleep', command: 'sleep 1' });
    const read = vi.fn(async (_pid: number) => [sleep600, sleep1(7002)]);
    const manager = new ShellManager(read);
    const one = fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    const shown = await manager.processes(options.instanceId, '1', view, false);
    read.mockResolvedValueOnce([sleep600, sleep1(7005)]);
    expect(await manager.close(options.instanceId, '1', shown.map(commandOf), view, false)).toEqual(
      { closed: true },
    );
    expect(one.child.kill).toHaveBeenCalledTimes(1);

    // What ended since does not count either: the sleep 600 alone is less
    // than the person saw.
    const two = fakePty();
    await manager.attach({ ...options, terminalId: '2' }, '/a', view);
    read.mockResolvedValueOnce([sleep600]);
    expect(
      await manager.close(options.instanceId, '2', ['sleep 600', 'sleep 1'], view, false),
    ).toEqual({
      closed: true,
    });
    expect(two.child.kill).toHaveBeenCalledTimes(1);
  });

  it('closes whatever runs when the person asked not to be asked', async () => {
    const read = vi.fn(async (_pid: number) => running(7001));
    const manager = new ShellManager(read);
    const one = fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    expect(await manager.close(options.instanceId, '1', null, view, false)).toEqual({
      closed: true,
    });
    expect(read).not.toHaveBeenCalled();
    expect(one.child.kill).toHaveBeenCalledTimes(1);
  });

  it('ends nothing when what runs cannot be read, and says so in words', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const read = vi.fn(async (_pid: number): Promise<ShellProcess[]> => {
      throw new Error('Command failed: /bin/ps -A -o pid=,ppid=,comm=');
    });
    const manager = new ShellManager(read);
    const one = fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    await expect(
      manager.close(options.instanceId, '1', ['sleep 600'], view, false),
    ).rejects.toThrow('Consola could not see what is running in the terminal.');
    expect(one.child.kill).not.toHaveBeenCalled();
    expect(manager.pids(options.instanceId)).toEqual([one.child.pid]);
    manager.destroyAll();
  });

  it('closes a shell that is not there, or has exited, without reading anything', async () => {
    const read = vi.fn(async (_pid: number) => running(7001));
    const manager = new ShellManager(read);
    const view = owner();
    expect(await manager.close(options.instanceId, '9', [], view, false)).toEqual({ closed: true });
    const one = fakePty();
    await manager.attach(options, '/a', view);
    one.exit();
    expect(await manager.close(options.instanceId, '1', [], view, false)).toEqual({ closed: true });
    expect(read).not.toHaveBeenCalled();
    expect(manager.pids(options.instanceId)).toEqual([]);
  });

  it('takes a list or a close only from the owner, or a window that holds the session', async () => {
    const read = vi.fn(async (_pid: number) => running());
    const manager = new ShellManager(read);
    const one = fakePty();
    const view = owner();
    const stranger = owner();
    await manager.attach(options, '/a', view);
    await expect(manager.processes(options.instanceId, '1', stranger, false)).rejects.toThrow(
      'does not show that session',
    );
    await expect(manager.close(options.instanceId, '1', [], stranger, false)).rejects.toThrow(
      'does not show that session',
    );
    expect(one.child.kill).not.toHaveBeenCalled();
    // A window the workspace moved to, which has not shown the tab yet.
    expect(await manager.close(options.instanceId, '1', [], stranger, true)).toEqual({
      closed: true,
    });
    expect(one.child.kill).toHaveBeenCalledTimes(1);
  });

  it('a new shell under a closed terminal’s id starts afresh', async () => {
    const manager = new ShellManager(async () => running());
    fakePty();
    const view = owner();
    await manager.attach(options, '/a', view);
    await manager.close(options.instanceId, '1', [], view, false);
    const fresh = fakePty();
    fresh.feed('');
    const snapshot = await manager.attach(options, '/a', view);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(snapshot.sequence).toBe(0);
    manager.destroyAll();
  });
});
