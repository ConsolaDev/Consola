/**
 * The files and folders an instance's launch arguments make Claude Code read or write, read the
 * way the adapter reads them (`parseCliArgs` with `claudeLaunchArgParseOptions`, every `--add-dir`
 * by `claudeLaunchArgDirectories`, every `--plugin-dir` by `claudeLaunchArgPluginDirectories`), so
 * a host can tell which of them resolve inside a session's folder. Pure: nothing is read.
 */
import { parseCliArgs } from '@consola/harness-core/shared/cliArgs';

import {
  claudeLaunchArgDirectories,
  claudeLaunchArgParseOptions,
  claudeLaunchArgPluginDirectories,
} from './ClaudeSkills.ts';

/**
 * Claude Code's flags whose one value names a file it reads or writes (Claude Code 2.1.332's
 * `--help`): settings, agent definitions (which can carry MCP servers), MCP servers, a system
 * prompt's text, its debug log. `json`: the flag also takes a JSON object as text in place of a
 * file. `expandsHome`: the adapter reads the file itself, with a leading `~` as the home folder;
 * every other flag reaches the CLI as written, so a `~` there is a folder of that name in the
 * working folder.
 */
const CLAUDE_FILE_FLAGS: Readonly<
  Record<string, { readonly json: boolean; readonly expandsHome: boolean }>
> = {
  settings: { json: true, expandsHome: true },
  agents: { json: true, expandsHome: false },
  'mcp-config': { json: true, expandsHome: false },
  'system-prompt-file': { json: false, expandsHome: false },
  'append-system-prompt-file': { json: false, expandsHome: true },
  'debug-file': { json: false, expandsHome: false },
};

/** One file or folder a launch argument names: its flag (with `--`) and its value as written. */
export type ClaudeLaunchArgPath = {
  readonly flag: string;
  readonly value: string;
};

const isHome = (value: string): boolean => value === '~' || value.startsWith('~/');

/**
 * Whether `value` is a JSON object as every reader of these flags reads one: it opens with `{`
 * (the adapter reads `--settings` as JSON only then, and as a file otherwise) and `JSON.parse`
 * reads it whole as an object. Anything else (an array, `{` that does not parse, `[x.json`) a
 * reader may take for a file name, so it is no JSON here.
 */
const isJsonObject = (value: string): boolean => {
  if (!value.trim().startsWith('{')) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
};

/**
 * The values of `launchArgs` that may make Claude Code read or write inside the working folder,
 * so a host that keeps the folder out refuses them: it accepts only an absolute path, a `~/` one
 * where the adapter reads the file itself, and, for a flag that takes one, a JSON object
 * (`isJsonObject`). Everything else is named here, failing closed: a relative path, a `~/` one
 * the CLI gets as written, JSON that is not an object or does not parse, and a flag given with
 * an empty value or none (`value` is then ""). `--add-dir` and `--plugin-dir` count every value
 * they take, as the adapter hands each on; the other flags the one value the CLI receives, read
 * as the adapter reads them (`parseCliArgs` with `claudeLaunchArgParseOptions`).
 */
export function claudeLaunchArgPathsInFolder(
  launchArgs: string | undefined,
): ReadonlyArray<ClaudeLaunchArgPath> {
  const accepted = (value: string, expandsHome: boolean) =>
    value.trim() !== '' && (value.startsWith('/') || (expandsHome && isHome(value)));
  const found: ClaudeLaunchArgPath[] = [];
  const { flags } = parseCliArgs(launchArgs ?? '', claudeLaunchArgParseOptions);
  for (const [flag, kind] of Object.entries(CLAUDE_FILE_FLAGS)) {
    const value = flags[flag];
    if (value === undefined) continue;
    const text = value ?? '';
    if (kind.json && isJsonObject(text)) continue;
    if (!accepted(text, kind.expandsHome)) found.push({ flag: `--${flag}`, value: text });
  }
  for (const value of claudeLaunchArgDirectories(launchArgs)) {
    if (!accepted(value, false)) found.push({ flag: '--add-dir', value });
  }
  // A bare --plugin-dir still reaches the CLI (`makeClaudeQueryOptions`), with no value.
  if (flags['plugin-dir'] === null) found.push({ flag: '--plugin-dir', value: '' });
  for (const value of claudeLaunchArgPluginDirectories(launchArgs)) {
    if (!accepted(value, false)) found.push({ flag: '--plugin-dir', value });
  }
  return found;
}
