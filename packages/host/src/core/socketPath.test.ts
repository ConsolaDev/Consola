import { describe, expect, it } from 'vite-plus/test';
import {
  decideSocketFolder,
  decideSocketPath,
  SOCKET_PATH_MAX_BYTES,
  socketPathProblem,
} from './socketPath.ts';

const ME = 501;
const SOMEONE = 502;

describe('socketPathProblem', () => {
  it('takes an absolute path that fits a socket address', () => {
    expect(socketPathProblem('/Users/sprocket/Library/Consola/machine-host/host.sock')).toBeNull();
  });

  it('refuses a relative path, and one too long for macOS', () => {
    expect(socketPathProblem('machine-host/host.sock')).toMatch(/not absolute/);
    expect(socketPathProblem(`/${'a'.repeat(SOCKET_PATH_MAX_BYTES)}`)).toMatch(/bytes long/);
  });
});

describe('decideSocketFolder', () => {
  it('makes a missing folder, uses a private one of the user’s, and refuses one others may open', () => {
    expect(decideSocketFolder('/f', { kind: 'nothing' }, ME)).toEqual({ folder: 'make' });
    expect(decideSocketFolder('/f', { kind: 'folder', uid: ME, mode: 0o700 }, ME)).toEqual({
      folder: 'use',
    });
    expect(decideSocketFolder('/f', { kind: 'folder', uid: ME, mode: 0o755 }, ME)).toEqual({
      refused:
        "The socket's folder /f may be opened by other users (mode 755); make it 0700, or choose another.",
    });
  });

  it('refuses a link, a file and another user’s folder', () => {
    expect(decideSocketFolder('/f', { kind: 'link' }, ME)).toHaveProperty('refused');
    expect(decideSocketFolder('/f', { kind: 'other', uid: ME, mode: 0o600 }, ME)).toHaveProperty(
      'refused',
    );
    expect(
      decideSocketFolder('/f', { kind: 'folder', uid: SOMEONE, mode: 0o700 }, ME),
    ).toHaveProperty('refused');
  });
});

describe('decideSocketPath', () => {
  it('takes a free path, and probes a socket of the user’s own', () => {
    expect(decideSocketPath('/f/s', { kind: 'nothing' }, ME)).toEqual({ path: 'free' });
    expect(decideSocketPath('/f/s', { kind: 'socket', uid: ME, mode: 0o600 }, ME)).toEqual({
      path: 'probe',
    });
  });

  it('never replaces what is not its own: a link, a file, a folder, another user’s socket', () => {
    for (const found of [
      { kind: 'link' },
      { kind: 'other', uid: ME, mode: 0o600 },
      { kind: 'folder', uid: ME, mode: 0o700 },
      { kind: 'socket', uid: SOMEONE, mode: 0o600 },
    ] as const) {
      expect(decideSocketPath('/f/s', found, ME)).toHaveProperty('refused');
    }
  });
});
