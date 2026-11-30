import * as Schema from 'effect/Schema';
import { describe, expect, it } from '@effect/vitest';
import * as HostProcess from './HostProcess.ts';
import {
  makePosixProcessTreeController,
  posixProcessIsZombie,
  PosixProcessTreeUnsupportedError,
} from './posixProcessTree.ts';
import type { PosixProcessIdentity } from './posixProcessTree.ts';

const identity = (state: string | undefined): PosixProcessIdentity => ({
  executable: undefined,
  pgid: 10,
  pid: 10,
  ppid: 1,
  sid: 10,
  startTime: '100',
  ...(state === undefined ? {} : { state }),
});

describe('posixProcessTree', () => {
  it('counts only a zombie as no live survivor', () => {
    expect(posixProcessIsZombie(identity('Z'))).toBe(true);
    expect(posixProcessIsZombie(identity('S'))).toBe(false);
    expect(posixProcessIsZombie(identity(undefined))).toBe(false);
  });

  it.each(['darwin', 'win32', 'freebsd'] as const)(
    "refuses to read %s's process tree",
    (platform) => {
      let thrown: unknown;
      try {
        makePosixProcessTreeController(platform);
      } catch (cause) {
        thrown = cause;
      }
      expect(Schema.is(PosixProcessTreeUnsupportedError)(thrown)).toBe(true);
      expect((thrown as PosixProcessTreeUnsupportedError).platform).toBe(platform);
    },
  );

  it.skipIf(HostProcess.Platform.defaultValue() !== 'linux')(
    'reads this process from /proc on Linux: its identity, and the same start time again',
    () => {
      const controller = makePosixProcessTreeController('linux');
      const self = controller.identity(process.pid);
      expect(self?.pid).toBe(process.pid);
      expect(self?.ppid).toBe(process.ppid);
      expect(self === undefined ? true : posixProcessIsZombie(self)).toBe(false);
      expect(controller.identity(process.pid)?.startTime).toBe(self?.startTime);
      expect(controller.snapshot().some((entry) => entry.pid === process.pid)).toBe(true);
    },
  );
});
