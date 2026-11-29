import { tokenizeCliArgs } from '@consola/harness-core/shared/cliArgs';
import { describe, expect, it } from 'vite-plus/test';
import {
  harnessInstanceOf,
  launchArgsOf,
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

  it('names the session a close is for, and nothing for another path', () => {
    expect(sessionIdOfPath('/machine/sessions/s-1')).toBe('s-1');
    expect(sessionIdOfPath('/machine/sessions/a/b')).toBeNull();
    expect(sessionIdOfPath('/machine/sessions/%2e%2e')).toBeNull();
    expect(sessionIdOfPath('/other/s-1')).toBeNull();
  });
});
