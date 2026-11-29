import { tokenizeCliArgs } from '@consola/harness-core/shared/cliArgs';
import { describe, expect, it } from 'vite-plus/test';
import {
  folderSettingsOfInstance,
  harnessInstanceOf,
  launchArgsOf,
  relativeFolderPaths,
  modelSelectionOn,
  readHarnessRecord,
} from './harnessRecord.ts';
import { readOpenRequest, sessionIdOfPath } from './requests.ts';

describe('a harness record', () => {
  it('becomes an instance of its CLI with its binary, config folder and arguments', () => {
    const instance = harnessInstanceOf({
      id: 'work',
      driverId: 'claude',
      binaryPath: '/opt/sprocket/bin/claude',
      configDir: '/Users/sprocket/.claude-work',
      extraArgs: ['--add-dir', '/Users/sprocket/catalog portal'],
    });
    expect(instance).toEqual({
      harness: 'claude',
      instanceId: 'harness-work',
      folderSettings: 'cli',
      config: {
        driver: 'claudeAgent',
        displayName: 'work',
        enabled: true,
        config: {
          binaryPath: '/opt/sprocket/bin/claude',
          homePath: '/Users/sprocket/.claude-work',
          launchArgs: '--add-dir "/Users/sprocket/catalog portal"',
        },
      },
    });
    expect('instanceId' in instance && modelSelectionOn(instance, 'opus')).toEqual({
      instanceId: 'harness-work',
      model: 'opus',
    });
  });

  it('pins nothing it does not name, so the CLI resolves as the ambient environment does', () => {
    const instance = harnessInstanceOf({ id: 'claude', driverId: 'claude', extraArgs: [] });
    expect('config' in instance && instance.config.config).toEqual({
      binaryPath: '',
      homePath: '',
      launchArgs: '',
    });
    expect(harnessInstanceOf({ id: 'c', driverId: 'codex', extraArgs: [] })).toMatchObject({
      harness: 'codex',
      config: { driver: 'codex' },
    });
  });

  it('becomes, for sessions that load nothing from their folder, an instance of its own', () => {
    const record = { id: 'work', driverId: 'claude', configDir: '/c', extraArgs: ['--chrome'] };
    const instance = harnessInstanceOf(record, 'none');
    expect(instance).toMatchObject({
      harness: 'claude',
      instanceId: 'nofolder-work',
      folderSettings: 'none',
      config: {
        driver: 'claudeAgent',
        config: {
          binaryPath: '',
          homePath: '/c',
          launchArgs: '--chrome',
          // Claude Code's user settings alone: nothing of the folder's.
          settingSources: ['user'],
        },
      },
    });
    expect(folderSettingsOfInstance(record, 'harness-work')).toBe('cli');
    expect(folderSettingsOfInstance(record, 'nofolder-work')).toBe('none');
    expect(folderSettingsOfInstance(record, 'harness-other')).toBeNull();
    expect(
      folderSettingsOfInstance({ ...record, id: 'nofolder-work' }, 'nofolder-work'),
    ).toBeNull();
    // Codex keeps a folder out by its own record, so it has no such instance.
    expect(harnessInstanceOf({ id: 'c', driverId: 'codex', extraArgs: [] }, 'none')).toEqual({
      refused: "Harness c's CLI cannot run without its folder's own settings.",
    });
  });

  it('refuses, for sessions that load nothing from their folder, an argument that names a file of it', () => {
    const record = (extraArgs: string[]) => ({ id: 'work', driverId: 'claude', extraArgs });
    expect(
      harnessInstanceOf(record(['--settings', '.claude/team.json', '--chrome']), 'none'),
    ).toEqual({
      refused:
        'Harness work\'s arguments name ".claude/team.json" by a path relative to the session\'s folder, whose own settings the answer for it keeps out: give it an absolute path.',
    });
    // The same record loads them where the folder's settings load.
    expect(harnessInstanceOf(record(['--settings', '.claude/team.json']), 'cli')).toMatchObject({
      instanceId: 'harness-work',
    });
    // Absolute paths, JSON text and other flags' values are no file of the folder.
    expect(
      harnessInstanceOf(
        record([
          '--settings',
          '{"model":"opus"}',
          '--plugin-dir=/Users/sprocket/plugins',
          '--add-dir',
          '/srv/sprocket',
          '--model',
          'opus',
        ]),
        'none',
      ),
    ).toMatchObject({ instanceId: 'nofolder-work' });
  });

  it('finds every relative path a folder-reading flag names, in each of its forms', () => {
    expect(
      relativeFolderPaths([
        '--plugin-dir=plugins',
        '--add-dir',
        '/abs',
        'docs',
        '../shared',
        '--mcp-config',
        '.mcp.json',
        '{"mcpServers":{}}',
        '--model',
        'notapath',
        '--settings',
        '~/settings.json',
        '--',
        '--settings',
        'after.json',
      ]),
    ).toEqual(['plugins', 'docs', '../shared', '.mcp.json', '~/settings.json']);
  });

  it('refuses a CLI the machine host does not run', () => {
    expect(harnessInstanceOf({ id: 'agy', driverId: 'antigravity', extraArgs: [] })).toHaveProperty(
      'refused',
    );
  });

  it('keeps each extra argument whole through t3’s launch-argument text', () => {
    const args = ['--add-dir', 'a b', 'say "hi"', String.raw`back\slash`, "it's", '--flag'];
    expect(tokenizeCliArgs(launchArgsOf(args))).toEqual(args);
  });

  it('is read from JSON, or refused in words', () => {
    expect(readHarnessRecord({ id: 'w', driverId: 'claude', configDir: '/c' })).toEqual({
      id: 'w',
      driverId: 'claude',
      configDir: '/c',
      extraArgs: [],
    });
    expect(readHarnessRecord({ id: 'w/x', driverId: 'claude' })).toHaveProperty('problem');
    expect(readHarnessRecord({ id: 'w', driverId: 'claude', binaryPath: 'claude' })).toHaveProperty(
      'problem',
    );
    expect(readHarnessRecord({ id: 'w', driverId: 'claude', extraArgs: [1] })).toHaveProperty(
      'problem',
    );
  });
});

describe('the machine host’s requests', () => {
  const harness = { id: 'work', driverId: 'claude', extraArgs: [] };

  it('reads an open request, and refuses one without an id, an absolute folder or a harness', () => {
    expect(readOpenRequest({ sessionId: 's-1', cwd: '/w', harness, model: 'opus' })).toEqual({
      sessionId: 's-1',
      cwd: '/w',
      harness,
      model: 'opus',
    });
    expect(readOpenRequest({ sessionId: '../x', cwd: '/w', harness })).toHaveProperty('problem');
    expect(readOpenRequest({ sessionId: 's', cwd: 'w', harness })).toHaveProperty('problem');
    expect(readOpenRequest({ sessionId: 's', cwd: '/w' })).toHaveProperty('problem');
    expect(readOpenRequest('nope')).toHaveProperty('problem');
  });

  it("reads the person's answer for the folder, yes or no alone", () => {
    for (const folderAnswer of ['yes', 'no'] as const) {
      expect(readOpenRequest({ sessionId: 's', cwd: '/w', harness, folderAnswer })).toEqual({
        sessionId: 's',
        cwd: '/w',
        harness,
        folderAnswer,
      });
    }
    for (const folderAnswer of ['trusted', true, null, '']) {
      expect(readOpenRequest({ sessionId: 's', cwd: '/w', harness, folderAnswer })).toEqual({
        problem: 'folderAnswer, when given, must be "yes" or "no".',
      });
    }
  });

  it('names the session a close is for, and nothing for another path', () => {
    expect(sessionIdOfPath('/machine/sessions/s-1')).toBe('s-1');
    expect(sessionIdOfPath('/machine/sessions/a/b')).toBeNull();
    expect(sessionIdOfPath('/machine/sessions/%2e%2e')).toBeNull();
    expect(sessionIdOfPath('/other/s-1')).toBeNull();
  });
});
