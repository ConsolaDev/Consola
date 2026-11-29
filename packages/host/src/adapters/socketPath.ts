// @effect-diagnostics nodeBuiltinImport:off - The host looks at the socket's path on disk and probes it.
/**
 * A Unix socket only the person's own user may open (`core/socketPath.ts` decides, this file looks
 * and acts): before the host listens, its folder is made `0700` (or used, if it is already the
 * user's own and private; one of theirs that others may open is refused, never changed), and the
 * path must
 * hold nothing, or a socket of the user's own that no host answers on, which is removed. Anything
 * else there (a link, a file, a folder, another user's socket, a host still listening) refuses the
 * start. Once the host listens, the socket is made `0600` (`sealSocket`): until then it is
 * reachable only through its `0700` folder.
 */
import { chmodSync, lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { connect } from 'node:net';
import { dirname } from 'node:path';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import {
  decideSocketFolder,
  decideSocketPath,
  SOCKET_FOLDER_MODE,
  SOCKET_MODE,
  socketInUse,
  socketPathProblem,
} from '../core/socketPath.ts';
import type { FoundAtPath } from '../core/socketPath.ts';

/** The socket's path could not be used: why, in words. */
export class SocketPathRefused extends Schema.TaggedError<SocketPathRefused>()(
  'SocketPathRefused',
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

const PROBE_TIMEOUT_MS = 2000;

/** What is at `path`, as `lstat` finds it (a link is never followed). */
export const lookAt = (path: string): FoundAtPath => {
  let stats: Stats;
  try {
    stats = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'nothing' };
    throw error;
  }
  if (stats.isSymbolicLink()) return { kind: 'link' };
  const kind = stats.isDirectory() ? 'folder' : stats.isSocket() ? 'socket' : 'other';
  return { kind, uid: stats.uid, mode: stats.mode & 0o777 };
};

/** This process's user id: a Unix socket's owner is compared with it. */
export const ownUid = (): number | undefined => process.getuid?.();

/** Whether something answers on a socket: a host listening there. */
const answers = (path: string): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    const socket = connect({ path });
    const done = (answer: boolean) => {
      socket.destroy();
      resume(Effect.succeed(answer));
    };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => done(true));
    socket.once('connect', () => done(true));
    socket.once('error', (error: NodeJS.ErrnoException) =>
      // Nothing listens: the socket was left by a host that died. Any other failure keeps it.
      done(!(error.code === 'ECONNREFUSED' || error.code === 'ENOENT')),
    );
    return Effect.sync(() => socket.destroy());
  });

/**
 * Makes the socket's path ready to listen on, or fails with `SocketPathRefused` saying why.
 * Nothing that is not a socket of the user's own, left by a host that died, is ever removed.
 */
export const prepareSocketPath = (path: string): Effect.Effect<void, SocketPathRefused> =>
  Effect.gen(function* () {
    const problem = socketPathProblem(path);
    if (problem !== null) return yield* new SocketPathRefused({ reason: problem });
    const uid = ownUid();
    if (uid === undefined) {
      return yield* new SocketPathRefused({ reason: 'A Unix socket needs a POSIX user id.' });
    }
    const folder = dirname(path);
    const forFolder = decideSocketFolder(folder, yield* look(folder), uid);
    if ('refused' in forFolder) return yield* new SocketPathRefused({ reason: forFolder.refused });
    if (forFolder.folder === 'make') {
      yield* Effect.try({
        try: () => {
          mkdirSync(folder, { recursive: true, mode: SOCKET_FOLDER_MODE });
          // `mkdir`'s mode is masked by the umask, so it is set again, on the folder it made.
          chmodSync(folder, SOCKET_FOLDER_MODE);
        },
        catch: refusal,
      });
      const again = decideSocketFolder(folder, yield* look(folder), uid);
      if (!('folder' in again) || again.folder !== 'use') {
        return yield* new SocketPathRefused({
          reason: `The socket's folder ${folder} could not be made private.`,
        });
      }
    }
    const forPath = decideSocketPath(path, yield* look(path), uid);
    if ('refused' in forPath) return yield* new SocketPathRefused({ reason: forPath.refused });
    if (forPath.path === 'probe') {
      if (yield* answers(path)) return yield* new SocketPathRefused({ reason: socketInUse(path) });
      yield* Effect.try({ try: () => unlinkSync(path), catch: refusal });
    }
  });

/** Makes the socket the host now listens on `0600`, and checks it is still a socket of the user's. */
export const sealSocket = (path: string): Effect.Effect<void, SocketPathRefused> =>
  Effect.gen(function* () {
    yield* Effect.try({ try: () => chmodSync(path, SOCKET_MODE), catch: refusal });
    const now = yield* look(path);
    if (now.kind !== 'socket' || now.mode !== SOCKET_MODE) {
      return yield* new SocketPathRefused({ reason: `${path} is not the socket the host made.` });
    }
  });

const look = (path: string) => Effect.try({ try: () => lookAt(path), catch: refusal });

const refusal = (error: unknown): SocketPathRefused =>
  new SocketPathRefused({ reason: error instanceof Error ? error.message : String(error) });
