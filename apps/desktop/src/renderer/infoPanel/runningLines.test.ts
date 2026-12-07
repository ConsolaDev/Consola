import type { RunningServer } from '@consola/conversation/running';
import type { RunningCommand } from '@consola/conversation/runningCommands';
import { describe, expect, it } from 'vitest';
import {
  commandName,
  listedCommands,
  runningCount,
  runningGroups,
  serverName,
} from './runningLines';

describe('what the Background section calls what runs', () => {
  it('is what the agent says a command does', () => {
    expect(commandName({ description: 'Start the dev server', command: 'pnpm dev' })).toBe(
      'Start the dev server',
    );
  });

  it('is the first line of a command it says nothing about', () => {
    expect(commandName({ description: null, command: '\n  sleep 60\necho done' })).toBe('sleep 60');
    expect(commandName({ description: null, command: null })).toBe('Command');
  });

  it('is the address of a server', () => {
    expect(serverName({ port: 5173 })).toBe('localhost:5173');
  });

  it('counts what runs, and says nothing of none', () => {
    expect(runningCount(3)).toBe('3');
    expect(runningCount(0)).toBeUndefined();
  });
});

describe('what the Background section draws together', () => {
  const command = (itemId: string, threadId = 'thread') =>
    ({ name: itemId, output: { threadId, itemId } }) as unknown as {
      name: string;
      output: RunningCommand['output'];
    };
  const server = (port: number, itemId: string | null, threadId = 'thread') =>
    ({
      port,
      command: itemId === null ? null : { threadId, itemId, taskId: `task-${itemId}` },
    }) as unknown as { port: number; command: RunningServer['command'] };
  const drawn = (
    commands: ReadonlyArray<ReturnType<typeof command>>,
    servers: ReadonlyArray<ReturnType<typeof server>>,
  ) => {
    const { groups, alone } = runningGroups(commands, servers);
    return {
      groups: groups.map((each) => [each.command.name, each.servers.map(({ port }) => port)]),
      alone: alone.map(({ port }) => port),
    };
  };

  it('is each command with the servers it runs, in their order, then the rest', () => {
    expect(
      drawn(
        [command('dev'), command('test')],
        [server(3000, null), server(5173, 'dev'), server(5174, 'dev')],
      ),
    ).toEqual({
      groups: [
        ['dev', [5173, 5174]],
        ['test', []],
      ],
      alone: [3000],
    });
  });

  it('leaves a server on its own when its command is not listed here', () => {
    expect(
      drawn([command('dev')], [server(4000, 'of-a-side-chat'), server(4001, 'dev', 'side-chat')]),
    ).toEqual({ groups: [['dev', []]], alone: [4000, 4001] });
  });
});

describe('the commands the Background section lists', () => {
  const command = (
    name: string,
    { background = false, kind = 'command', threadId = 'thread' } = {},
  ): Pick<RunningCommand, 'background' | 'kind' | 'output'> & { name: string } => ({
    name,
    background,
    kind: kind as RunningCommand['kind'],
    output: { threadId, itemId: name } as unknown as RunningCommand['output'],
  });
  const server = (itemId: string, threadId = 'thread') =>
    ({
      command: { threadId, itemId, taskId: `task-${itemId}` },
    }) as unknown as Pick<RunningServer, 'command'>;
  const listed = (
    commands: ReadonlyArray<ReturnType<typeof command>>,
    servers: ReadonlyArray<Pick<RunningServer, 'command'>> = [],
  ) => listedCommands(commands, servers).map(({ name }) => name);

  it('are the ones the agent left running and its monitors, in their order', () => {
    expect(
      listed([
        command('ls'),
        command('pnpm dev', { background: true }),
        command('git status'),
        command('tail -f log', { kind: 'monitor' }),
      ]),
    ).toEqual(['pnpm dev', 'tail -f log']);
  });

  it('take in one a turn waits on while a listed server is its own', () => {
    expect(listed([command('ls'), command('pnpm dev')], [server('pnpm dev')])).toEqual([
      'pnpm dev',
    ]);
  });

  it('take in no command for a server of the same item in another thread', () => {
    expect(listed([command('pnpm dev')], [server('pnpm dev', 'side-chat')])).toEqual([]);
    expect(listed([command('pnpm dev')], [server('pnpm vite')])).toEqual([]);
  });
});
