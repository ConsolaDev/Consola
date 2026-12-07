import { describe, expect, it } from 'vitest';
import { commandOf, isShownCommands, SHOWN_COMMAND_MAX_LENGTH, SHOWN_COMMANDS_MAX } from './shell';

describe('commandOf', () => {
  it('is the process’s command line, not its pid', () => {
    expect(commandOf({ pid: 901, name: 'sleep', command: 'sleep 1' })).toBe('sleep 1');
    expect(commandOf({ pid: 902, name: 'sleep', command: 'sleep 1' })).toBe('sleep 1');
  });

  it('falls back to the name when the command line is blank', () => {
    expect(commandOf({ pid: 903, name: 'sleep', command: '' })).toBe('sleep');
    expect(commandOf({ pid: 904, name: 'sleep', command: '   ' })).toBe('sleep');
  });

  it('cuts a long command line to what a close may send', () => {
    const long = `node ${'x'.repeat(SHOWN_COMMAND_MAX_LENGTH * 2)}`;
    const command = commandOf({ pid: 905, name: 'node', command: long });
    expect(command).toHaveLength(SHOWN_COMMAND_MAX_LENGTH);
    expect(long.startsWith(command)).toBe(true);
    expect(isShownCommands([command])).toBe(true);
  });
});

describe('isShownCommands', () => {
  it('takes a list of commands, an empty one included', () => {
    expect(isShownCommands([])).toBe(true);
    expect(isShownCommands(['sleep 600', 'sleep 1'])).toBe(true);
    expect(
      isShownCommands(Array.from({ length: SHOWN_COMMANDS_MAX }, (_, n) => `sleep ${n}`)),
    ).toBe(true);
  });

  it('refuses anything else', () => {
    expect(isShownCommands(null)).toBe(false);
    expect(isShownCommands('sleep 1')).toBe(false);
    expect(isShownCommands({ length: 0 })).toBe(false);
    expect(isShownCommands([901, 902])).toBe(false);
    expect(isShownCommands(['sleep 1', null])).toBe(false);
    expect(isShownCommands(['x'.repeat(SHOWN_COMMAND_MAX_LENGTH + 1)])).toBe(false);
    expect(
      isShownCommands(Array.from({ length: SHOWN_COMMANDS_MAX + 1 }, (_, n) => `sleep ${n}`)),
    ).toBe(false);
    // A hole is no command.
    const sparse: string[] = ['sleep 1'];
    sparse.length = 3;
    expect(isShownCommands(sparse)).toBe(false);
  });
});
