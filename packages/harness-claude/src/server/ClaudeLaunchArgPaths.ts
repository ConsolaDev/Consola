/**
 * The files and folders an instance's launch arguments make Claude Code read or write, read the
 * way the adapter reads them (`parseCliArgs` with `claudeLaunchArgParseOptions`, every `--add-dir`
 * by `claudeLaunchArgDirectories`, every `--plugin-dir` by `claudeLaunchArgPluginDirectories`), so
 * a host can tell which of them resolve inside a session's folder. Pure: nothing is read.
 */
import { parseCliArgs } from "@consola/harness-core/shared/cliArgs";

import {
  claudeLaunchArgDirectories,
  claudeLaunchArgParseOptions,
  claudeLaunchArgPluginDirectories,
} from "./ClaudeSkills.ts";

/**
 * Claude Code's flags whose one value names a file it reads or writes (Claude Code 2.1.332's
 * `--help`): settings, agent definitions (which can carry MCP servers), MCP servers, a system
 * prompt's text, its debug log. `json`: a value that opens with `{` or `[` is JSON text, no file.
 * `expandsHome`: the adapter reads the file itself, with a leading `~` as the home folder; every
 * other flag reaches the CLI as written, so a `~` there is a folder of that name in the working
 * folder.
 */
const CLAUDE_FILE_FLAGS: Readonly<
  Record<string, { readonly json: boolean; readonly expandsHome: boolean }>
> = {
  settings: { json: true, expandsHome: true },
  agents: { json: true, expandsHome: false },
  "mcp-config": { json: true, expandsHome: false },
  "system-prompt-file": { json: false, expandsHome: false },
  "append-system-prompt-file": { json: false, expandsHome: true },
  "debug-file": { json: false, expandsHome: false },
};

/** One file or folder a launch argument names: its flag (with `--`) and its value as written. */
export type ClaudeLaunchArgPath = {
  readonly flag: string;
  readonly value: string;
};

const isHome = (value: string): boolean => value === "~" || value.startsWith("~/");

/**
 * The files and folders `launchArgs` names by a path that resolves inside the working folder:
 * neither absolute nor, where the adapter expands it, under the home folder (`~/`). JSON text and
 * empty values name none. `--add-dir` and `--plugin-dir` count every value they take, as the
 * adapter hands each on; the other flags the one value the CLI receives.
 */
export function claudeLaunchArgPathsInFolder(
  launchArgs: string | undefined,
): ReadonlyArray<ClaudeLaunchArgPath> {
  const inFolder = (value: string, expandsHome: boolean) =>
    value.trim() !== "" && !value.startsWith("/") && !(expandsHome && isHome(value));
  const found: ClaudeLaunchArgPath[] = [];
  const { flags } = parseCliArgs(launchArgs ?? "", claudeLaunchArgParseOptions);
  for (const [flag, kind] of Object.entries(CLAUDE_FILE_FLAGS)) {
    const value = flags[flag];
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (kind.json && (trimmed.startsWith("{") || trimmed.startsWith("["))) continue;
    if (inFolder(value, kind.expandsHome)) found.push({ flag: `--${flag}`, value });
  }
  for (const value of claudeLaunchArgDirectories(launchArgs)) {
    if (inFolder(value, false)) found.push({ flag: "--add-dir", value });
  }
  for (const value of claudeLaunchArgPluginDirectories(launchArgs)) {
    if (inFolder(value, false)) found.push({ flag: "--plugin-dir", value });
  }
  return found;
}
