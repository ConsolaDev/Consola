/**
 * The folder-trust rule (42.35, CON-203), as the machine host keeps it: a session loads its
 * folder's own settings, hooks and MCP servers only where its harness's CLI already trusts the
 * folder (the answer the person gave the CLI's own prompt, in a terminal). Elsewhere it waits for
 * the person: main asks, keeps the answer per folder, and sends it with each open
 * (`folderAnswer`). On yes the session loads what its CLI loads of the folder; on no, nothing.
 * One rule for every harness; each says how it keeps a folder's settings out (`FolderGate`).
 * Pure: what a CLI's record says is read in `machine/runtime/folderTrust.ts`.
 */
import { FOLDER_QUESTION_LOADS_MAX, FOLDER_QUESTION_TYPE } from '@consola/runner-protocol';
import type { FolderAnswer, FolderQuestion } from '@consola/runner-protocol';

/** What a session takes of its folder: what its CLI loads of it (`cli`), or nothing (`none`). */
export type FolderSettings = 'cli' | 'none';

/**
 * How a harness keeps a folder's own settings out where the rule says to: `host`, the machine
 * host opens the session on an instance that loads nothing from the folder (Claude's, whose Agent
 * SDK path loads the folder whatever Claude's record says); `cli`, the CLI does it itself, loading
 * the folder's settings only where its own record trusts the folder, whatever the person answers
 * Consola (Codex's: its project config, MCP servers, hooks and exec policies; seen with
 * codex-cli 0.172.0, CON-234).
 */
export type FolderGate = 'host' | 'cli';

/** What the rule decides for an open: the session's folder settings, or to ask the person. */
export type FolderDecision =
  | { readonly settings: FolderSettings }
  | { readonly ask: true }
  | { readonly refused: string };

/**
 * The rule for a session not yet open or recorded. The CLI's trust comes first, as the rule
 * reads: a folder the CLI trusts loads, an earlier no notwithstanding (the person trusted it
 * since, in a terminal). A harness whose CLI keeps folders out itself needs no answer.
 */
export function decideFolder(input: {
  readonly gate: FolderGate;
  readonly cliTrusts: boolean;
  readonly answer?: FolderAnswer;
}): FolderDecision {
  if (input.gate === 'cli' || input.cliTrusts) return { settings: 'cli' };
  if (input.answer === 'yes') return { settings: 'cli' };
  if (input.answer === 'no') return { settings: 'none' };
  return { ask: true };
}

/**
 * The rule for a session already open or recorded on one of its record's instances (`held`): a
 * conversation that began without its folder's settings goes on without them, whatever is
 * answered now; one that began with them goes on only where the rule still loads them, and is
 * refused where the person now says no (it cannot move to the other instance: a thread keeps
 * its instance).
 */
export function decideHeldFolder(
  decision: FolderDecision,
  held: FolderSettings | null,
  sessionId: string,
): FolderDecision {
  if (held === null) return decision;
  if (held === 'none') return { settings: 'none' };
  if ('settings' in decision && decision.settings === 'none') {
    return {
      refused: `Session ${sessionId}'s conversation loads its folder's own settings, which the answer for its folder now refuses: start a new session there.`,
    };
  }
  return decision;
}

/** What a refused open asks main to ask the person. */
export function folderQuestion(
  cwd: string,
  harnessId: string,
  loads: readonly string[],
): FolderQuestion {
  return {
    type: FOLDER_QUESTION_TYPE,
    cwd,
    harnessId,
    loads: loads.slice(0, FOLDER_QUESTION_LOADS_MAX),
  };
}

/** Why an open waits for the person's answer, in words. */
export const folderQuestionReason = (cwd: string, harnessId: string): string =>
  `Harness ${harnessId}'s CLI does not trust ${cwd}: ask the person whether the folder's own settings, hooks and MCP servers may load, then open it again with their answer (folderAnswer).`;

/** A CLI version, `major.minor.patch` with an optional pre-release, as numbers to compare. */
const VERSION = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;

/**
 * Whether `version` is `floor` or later. A pre-release of a version counts before it, and a
 * version this cannot read counts before every floor: a gate the CLI may not have is not counted
 * on.
 */
export function versionAtLeast(version: string | null, floor: string): boolean {
  const have = version === null ? null : VERSION.exec(version.trim());
  const need = VERSION.exec(floor);
  if (have === null || need === null) return false;
  for (const index of [1, 2, 3]) {
    const difference = Number(have[index]) - Number(need[index]);
    if (difference !== 0) return difference > 0;
  }
  return have[4] === undefined || need[4] !== undefined;
}

/**
 * For a harness whose CLI keeps an untrusted folder out itself (`cli`), whether the machine host
 * may count on that gate: where the CLI's own record trusts the folder there is nothing to keep
 * out, and elsewhere only a version at or after the first one whose gate was seen keep the
 * folder's settings out (`since`) is counted on. Below it the open is refused, in words, rather
 * than run on a gate the CLI may not have.
 */
export function decideCliGate(input: {
  readonly harnessId: string;
  readonly cwd: string;
  readonly since: string;
  readonly cliTrusts: boolean;
  readonly version: string | null;
}): 'holds' | { readonly refused: string } {
  if (input.cliTrusts || versionAtLeast(input.version, input.since)) return 'holds';
  const version = input.version === null ? 'of a version it could not read' : input.version;
  return {
    refused: `Harness ${input.harnessId}'s CLI, ${version}, is older than ${input.since}, the first whose own folder-trust check was seen to keep an untrusted folder's settings out, and it does not trust ${input.cwd}: update it, or trust the folder in the CLI itself, then open it again.`,
  };
}

/**
 * Why a record may not open on its instance that loads nothing from its folder: its arguments
 * name files or folders by something other than an absolute path, or a JSON object where the
 * flag takes one, which the CLI could read inside the folder (a relative path resolves there).
 */
export function argumentsIntoFolderReason(
  harnessId: string,
  paths: ReadonlyArray<{ readonly flag: string; readonly value: string }>,
): string {
  const named = paths.map(({ flag, value }) => `${flag} ${JSON.stringify(value)}`).join(', ');
  return `Harness ${harnessId}'s arguments give ${named}, which its CLI could read inside the session's folder, whose own settings the answer for it keeps out: give ${paths.length === 1 ? 'it' : 'each'} an absolute path, or a JSON object where the flag takes one.`;
}
