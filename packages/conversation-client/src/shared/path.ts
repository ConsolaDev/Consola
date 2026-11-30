/**
 * A path's last segment as a row shows it: t3's `fileDisplayName`, from `shared`'s `path.ts`,
 * with `fileBasename` and the two path rules it reads, copied; the rest of that file reads and
 * writes the workspace's and projects' paths, which a conversation does not.
 */

import { trimEndMatching } from '@consola/harness-core/shared/textScan';

/**
 * Windows treats `/` and `\` alike, so any two leading separators name a UNC
 * or device path. Touching one makes Windows sign in to that host with the
 * user's NTLM credentials, so agent-authored paths must not reach one.
 */
export function isNetworkPath(value: string): boolean {
  return /^[\\/]{2}/.test(value);
}

const SLASH_PREFIXED_WINDOWS_DRIVE_PATTERN = /^\/[A-Za-z]:[\\/]/;

export function fileBasename(path: string): string {
  const isPosix =
    path.startsWith('/') &&
    !isNetworkPath(path) &&
    !SLASH_PREFIXED_WINDOWS_DRIVE_PATTERN.test(path);
  const trimmed = trimEndMatching(path, isPosix ? /\// : /[/\\]/);
  if (trimmed.length === 0) return path;
  const separatorIndex = isPosix
    ? trimmed.lastIndexOf('/')
    : Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return separatorIndex >= 0 ? trimmed.slice(separatorIndex + 1) : trimmed;
}

/** A path's last segment composed to NFC for display: macOS stores many names in NFD. */
export function fileDisplayName(path: string): string {
  return fileBasename(path).normalize('NFC');
}
