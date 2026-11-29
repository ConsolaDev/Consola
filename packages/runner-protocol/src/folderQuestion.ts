import { fieldProblem, isRecord, read, refused } from './read.js';
import type { ReadResult } from './read.js';

/**
 * What desktop main and the machine host (`@consola/host`'s `consola-machine-host`) say about a
 * folder's own settings before a session opens in it (CON-203, CON-234). A conversation on the
 * Mac loads the folder's own settings, hooks and MCP servers only where the harness's CLI already
 * trusts the folder. Elsewhere main asks the person, keeps the answer per folder, and sends it
 * with every open in that folder (the open request's `folderAnswer`). An open the host cannot
 * decide without that answer is refused with a question, which main puts to the person.
 */

/** The person's answer, which main keeps per folder: may the folder's own settings load? */
export const FOLDER_ANSWERS = ['yes', 'no'] as const;
export type FolderAnswer = (typeof FOLDER_ANSWERS)[number];

export function isFolderAnswer(value: unknown): value is FolderAnswer {
  return typeof value === 'string' && (FOLDER_ANSWERS as readonly string[]).includes(value);
}

/** The question's `type`. */
export const FOLDER_QUESTION_TYPE = 'folder-settings';

/** The most entries a question's `loads` holds. */
export const FOLDER_QUESTION_LOADS_MAX = 64;

/** The most characters a question's path (`cwd`, an entry of `loads`) holds. */
const PATH_MAX = 4096;

/**
 * What a refused open asks: whether the folder's own settings may load for sessions in it.
 * `loads` is what the harness's CLI would load as the folder's own, relative to it: what the
 * folder holds (`.claude/settings.json`, `.mcp.json`, …) and what the CLI reads of the folders
 * above it or of a worktree's main checkout (`../CLAUDE.md`), so the person sees what they answer
 * for; it may be empty, and the answer still counts for whatever is there later.
 */
export type FolderQuestion = {
  type: typeof FOLDER_QUESTION_TYPE;
  /**
   * The folder's real path (links followed), which main keeps the person's answer by, so an open
   * through a link to it, or by another spelling of it, finds the same answer.
   */
  cwd: string;
  /** The harness record the session would run on. */
  harnessId: string;
  loads: string[];
};

/**
 * What the machine host answers an open it refuses (`400`, `409`): why, in words, and, when the
 * person's answer is all it lacks, the question to put to them (`409`).
 */
export type MachineRefusal = {
  error: string;
  question?: FolderQuestion;
};

const QUESTION_FIELDS = ['type', 'cwd', 'harnessId', 'loads'] as const;

/** A path that fits on one line: no control character, not blank. */
const isPath = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  value.length <= PATH_MAX &&
  !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);

const isRelativePath = (value: unknown): value is string => isPath(value) && !value.startsWith('/');

/**
 * Reads a question: `type` `folder-settings`, an absolute `cwd`, a `harnessId`, and `loads`, at
 * most `FOLDER_QUESTION_LOADS_MAX` relative paths. Every path is on one line.
 */
export function readFolderQuestion(value: unknown): ReadResult<FolderQuestion> {
  if (!isRecord(value)) return refused('the question is not an object');
  const fields = fieldProblem(value, QUESTION_FIELDS, 'the question');
  if (fields !== null) return refused(fields);
  const { type, cwd, harnessId, loads } = value;
  if (type !== FOLDER_QUESTION_TYPE) return refused(`\`type\` is not \`${FOLDER_QUESTION_TYPE}\``);
  if (!isPath(cwd) || !cwd.startsWith('/')) return refused('`cwd` is not an absolute path');
  if (typeof harnessId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(harnessId)) {
    return refused("`harnessId` is not a harness's id");
  }
  if (
    !Array.isArray(loads) ||
    loads.length > FOLDER_QUESTION_LOADS_MAX ||
    !loads.every(isRelativePath)
  ) {
    return refused(
      `\`loads\` is not a list of at most ${FOLDER_QUESTION_LOADS_MAX} relative paths`,
    );
  }
  return read({ type, cwd, harnessId, loads: [...loads] });
}

/** Reads the body of a refused open: an `error` in words and, optionally, a `question`. */
export function readMachineRefusal(value: unknown): ReadResult<MachineRefusal> {
  if (!isRecord(value)) return refused('the refusal is not an object');
  const fields = fieldProblem(
    value,
    Object.hasOwn(value, 'question') ? ['error', 'question'] : ['error'],
    'the refusal',
  );
  if (fields !== null) return refused(fields);
  if (typeof value.error !== 'string' || value.error.trim() === '') {
    return refused('`error` is not words');
  }
  if (!Object.hasOwn(value, 'question')) return read({ error: value.error });
  const question = readFolderQuestion(value.question);
  if (!question.ok) return question;
  return read({ error: value.error, question: question.value });
}
