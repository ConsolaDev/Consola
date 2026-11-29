/**
 * Whether a host may listen on a Unix socket at a path, and in its folder: the pure half of
 * `adapters/socketPath.ts`, which looks at the disk (`lstat`, never following a link) and acts on
 * what these decide. Only the person's own user may open the socket: it is made with mode `0600`
 * in a folder of mode `0700`, both theirs, and nothing at the path that is not the host's own is
 * ever replaced.
 */

/** What is at a path, as `lstat` found it (a link is never followed). */
export type FoundAtPath =
  | { readonly kind: 'nothing' }
  | { readonly kind: 'link' }
  | {
      readonly kind: 'folder' | 'socket' | 'other';
      /** The owner's user id. */
      readonly uid: number;
      /** The permission bits (`mode & 0o777`). */
      readonly mode: number;
    };

/** What to do with the socket's folder before listening. */
export type FolderDecision =
  | { readonly folder: 'make' }
  | { readonly folder: 'use' }
  | { readonly refused: string };

/** What to do with the socket's own path before listening. */
export type SocketPathDecision =
  | { readonly path: 'free' }
  /**
   * A socket of the user's own, left by a host of theirs: free once nothing answers on it (a host
   * that died left it), refused while one does (another host listens there).
   */
  | { readonly path: 'probe' }
  | { readonly refused: string };

/**
 * The longest socket path, in bytes, every platform the host runs on takes: macOS's `sun_path`
 * holds 104 bytes with its closing NUL (Linux's 108).
 */
export const SOCKET_PATH_MAX_BYTES = 103;

/** The mode the socket is made with, and its folder's. */
export const SOCKET_MODE = 0o600;
export const SOCKET_FOLDER_MODE = 0o700;

const OTHERS_MAY_OPEN = 0o077;

/** A path the socket may have at all: absolute, and short enough for every platform. */
export function socketPathProblem(path: string): string | null {
  if (!path.startsWith('/')) return `The socket path ${path} is not absolute.`;
  const bytes = new TextEncoder().encode(path).length;
  if (bytes > SOCKET_PATH_MAX_BYTES) {
    return `The socket path ${path} is ${bytes} bytes long; a Unix socket's path holds ${SOCKET_PATH_MAX_BYTES} at most.`;
  }
  return null;
}

/**
 * A folder only the user may open (`what` names it in a refusal, "The socket's folder"): made if
 * absent, used if it is the user's own private folder, refused otherwise. A folder of the user's
 * that others may open is refused, never made private: it was not the host's to change.
 */
export function decidePrivateFolder(
  what: string,
  folder: string,
  found: FoundAtPath,
  uid: number,
): FolderDecision {
  switch (found.kind) {
    case 'nothing':
      return { folder: 'make' };
    case 'link':
      return { refused: `${what} ${folder} is a symbolic link.` };
    case 'socket':
    case 'other':
      return { refused: `${what} ${folder} is not a folder.` };
    case 'folder':
      if (found.uid !== uid) {
        return { refused: `${what} ${folder} belongs to another user.` };
      }
      return (found.mode & OTHERS_MAY_OPEN) === 0
        ? { folder: 'use' }
        : {
            refused: `${what} ${folder} may be opened by other users (mode ${found.mode.toString(8)}); make it 0700, or choose another.`,
          };
  }
}

/** The socket's folder: `decidePrivateFolder`'s. */
export const decideSocketFolder = (
  folder: string,
  found: FoundAtPath,
  uid: number,
): FolderDecision => decidePrivateFolder("The socket's folder", folder, found, uid);

/**
 * The socket's path: free when nothing is there; a socket of the user's own is probed; anything
 * else (a link, a file, a folder, another user's socket) is not the host's to replace.
 */
export function decideSocketPath(
  path: string,
  found: FoundAtPath,
  uid: number,
): SocketPathDecision {
  switch (found.kind) {
    case 'nothing':
      return { path: 'free' };
    case 'link':
      return { refused: `${path} is a symbolic link, not a socket of this host's.` };
    case 'folder':
    case 'other':
      return { refused: `${path} already exists and is not a socket of this host's.` };
    case 'socket':
      return found.uid === uid
        ? { path: 'probe' }
        : { refused: `${path} is a socket of another user's.` };
  }
}

/** A socket of the user's own that a host still answers on: never taken over. */
export const socketInUse = (path: string): string => `Another host is listening on ${path}.`;
