/**
 * A command and a path as one short line: what a work log's row shows before it is opened (t3's
 * `workEntryDisplayLabel` shows a command whole, and its `filePathDisplay.ts` names the workspace
 * before a path). An agent often starts a command by going to a folder (`cd <a long path> && …`),
 * which says nothing of what the command does, so that part is left out, and long paths are cut to
 * their end. The opened row shows the command as it ran.
 */
import { commandDisplayText } from './commandLabel.ts';

/** The most of a command a row's label reads: it is one line, and the opened row has the rest. */
const MAX_SUMMARY_CHARS = 2000;
/** A path outside the workspace of more parts than this keeps its last ones only. */
const MAX_PATH_PARTS = 3;

// One word of a shell: quoted whole, or plain characters and escaped ones. A word that runs a
// command of its own (`$(…)`, backquotes outside quotes) is not read.
const WORD = String.raw`(?:"(?:[^"\\]|\\[\s\S])*"|'[^']*'|\\[\s\S]|[^\s;&|<>()'"\x60\\])+`;
const LEADING_CD = new RegExp(
  String.raw`^\s*(?:builtin\s+|command\s+)?cd(?:\s+--)?\s+${WORD}[ \t]*(?:&&|;(?!;)|\r?\n)\s*`,
  'u',
);

/**
 * `command` without the folder changes it starts with. A command that only changes folder is kept,
 * and so is one whose folder cannot be read for sure.
 */
export function withoutLeadingFolderChange(command: string): string {
  let rest = command;
  for (;;) {
    const match = LEADING_CD.exec(rest);
    if (match === null) return rest;
    const next = rest.slice(match[0].length);
    if (next.trim() === '') return rest;
    rest = next;
  }
}

function trimEndSlashes(path: string): string {
  let end = path.length;
  while (end > 1 && path[end - 1] === '/') end -= 1;
  return path.slice(0, end);
}

/**
 * A path as a row shows it: from the workspace's folder when it is inside it, else its last parts
 * (`…/scratchpad/refs/orca`), else as it is.
 */
export function shortPath(path: string, workspaceRoot: string | undefined): string {
  const text = path.trim().replaceAll('\\', '/');
  const root =
    workspaceRoot === undefined || workspaceRoot.trim() === ''
      ? undefined
      : trimEndSlashes(workspaceRoot.trim().replaceAll('\\', '/'));
  if (root !== undefined) {
    if (trimEndSlashes(text) === root) return root.slice(root.lastIndexOf('/') + 1) || root;
    if (text.startsWith(root.endsWith('/') ? root : `${root}/`)) {
      return text.slice(root.endsWith('/') ? root.length : root.length + 1);
    }
  }
  const absolute = text.startsWith('/') || text.startsWith('~/') || /^[A-Za-z]:\//u.test(text);
  if (!absolute) return text.startsWith('./') ? text.slice(2) : text;
  const parts = text.split('/').filter((part) => part !== '' && part !== '~');
  return parts.length > MAX_PATH_PARTS ? `…/${parts.slice(-MAX_PATH_PARTS).join('/')}` : text;
}

// An absolute path in a line of text: after the line's start, a space, a quote, `=`, `:` or `(`.
const PATH_IN_TEXT = /(^|[\s"'=(:@])((?:~|[A-Za-z]:)?\/[^\s"'`;|&<>(),]+)/gu;

/** `text` with every long absolute path in it as `shortPath` shows it. Addresses are left alone. */
export function withShortPaths(text: string, workspaceRoot: string | undefined): string {
  return text.replaceAll(PATH_IN_TEXT, (whole: string, before: string, path: string) => {
    // `https://host/…`: the part after the colon starts with two slashes.
    if (path.startsWith('//')) return whole;
    return `${before}${shortPath(path, workspaceRoot)}`;
  });
}

/** A command on one line, without its leading folder change, its paths short. */
export function commandSummary(command: string, workspaceRoot: string | undefined): string {
  const shown = commandDisplayText(command.slice(0, MAX_SUMMARY_CHARS * 2));
  const line = withoutLeadingFolderChange(shown).replaceAll(/\s+/gu, ' ').trim();
  return withShortPaths(line.slice(0, MAX_SUMMARY_CHARS), workspaceRoot);
}
