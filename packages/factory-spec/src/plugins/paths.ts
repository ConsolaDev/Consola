/*
 * Paths a marketplace or a plugin names: always forward slashes, always inside the folder they are
 * relative to. Internal.
 */
import { PATH_CHARS_MAX } from './limits';
import { wellFormed } from './text';

/** The path as given is one a filesystem could hold and a person could read. */
const isPrintable = (path: string): boolean =>
  path.length <= PATH_CHARS_MAX &&
  wellFormed(path) === path &&
  !/[\\\u0000-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩]/.test(path);

/** A file's path as a folder's listing gives it: no empty, `.` or `..` part, and not absolute. */
export const isListedPath = (path: string): boolean =>
  path !== '' &&
  isPrintable(path) &&
  path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');

/**
 * A path someone wrote (`./plugins/review/`), as the folder's listing would give it
 * (`plugins/review`; `` for the folder itself), or undefined when it is absolute, climbs out with
 * `..`, or is no path.
 */
export function insidePath(written: string): string | undefined {
  if (written === '' || written.startsWith('/') || !isPrintable(written)) return undefined;
  if (written.startsWith('~') || /^[A-Za-z]:/.test(written)) return undefined;
  const parts = written.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.includes('..')) return undefined;
  return parts.join('/');
}

export const OUTSIDE = 'is not a path inside this folder: no `..`, no `\\`, and not absolute';

/** Whether `path` is `folder`'s, at any depth. `` is the root, which holds every path. */
export const isUnder = (path: string, folder: string): boolean =>
  folder === '' || path.startsWith(`${folder}/`);

export const joined = (folder: string, rest: string): string =>
  folder === '' ? rest : rest === '' ? folder : `${folder}/${rest}`;

export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export const folderOf = (path: string): string =>
  path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';

export const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
