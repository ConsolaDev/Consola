// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@consola/harness-core/server/HostProcess";
import { SpawnExecutableResolution } from "@consola/harness-core/server/shell";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

/** Node 20.12+ cannot spawn Windows launcher scripts without a shell; the SDK cannot use these as executables. */
const WINDOWS_SHIM_EXTENSIONS: ReadonlySet<string> = new Set([".cmd", ".bat", ".ps1"]);

export const isWindowsClaudeLauncherShimPath = (filePath: string): boolean =>
  WINDOWS_SHIM_EXTENSIONS.has(NodePath.win32.extname(filePath).toLowerCase());

/**
 * npm: new packages provide bin/claude.exe; older ones need a JavaScript runtime for cli.js.
 * WinGet: Links\claude.cmd forwards to the package's native executable under ..\Packages.
 */
const PACKAGE_ENTRY_CANDIDATES = [
  ["node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"],
  ["node_modules", "@anthropic-ai", "claude-code", "cli.js"],
  ["..", "Packages", "Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe", "claude.exe"],
] as const;

export type ExecutableFileCheck = (filePath: string) => boolean;

function isExistingFile(filePath: string): boolean {
  try {
    return NodeFS.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * The Claude Code executable a harness runs when its settings name none: the person's own
 * `claude`, found on the PATH. The Agent SDK is always handed one (`pathToClaudeCodeExecutable`),
 * since without it the SDK looks for its own Claude Code executable, which Consola never installs
 * or ships.
 */
export const CLAUDE_DEFAULT_BINARY = "claude";

export const ClaudeExecutableFileCheck = Context.Reference<ExecutableFileCheck>(
  "@consola/harness-claude/server/ClaudeExecutable/ClaudeExecutableFileCheck",
  {
    defaultValue: () => isExistingFile,
  },
);

/** What the Agent SDK runs through a JavaScript runtime rather than as an executable (its own list). */
const SCRIPT_ENTRY_EXTENSIONS = [".js", ".mjs", ".tsx", ".ts", ".jsx"] as const;

/** Whether the SDK runs `binaryPath` through node, as a script entry such as Claude Code's `cli.js`. */
export const isClaudeScriptEntry = (binaryPath: string): boolean =>
  SCRIPT_ENTRY_EXTENSIONS.some((extension) => binaryPath.endsWith(extension));

/**
 * Whether `binaryPath` names no executable this environment can run: a path that is no executable
 * file, or a name no folder on the PATH holds. A script entry (`isClaudeScriptEntry`), which the
 * SDK hands to node from the session's folder (`cwd`), needs only to be a file there: it is
 * neither executable nor on `PATHEXT`. Asked only once Claude Code failed to start, so a turn can
 * say the CLI is missing rather than that it exited.
 */
export const claudeExecutableIsMissing = Effect.fn("claudeExecutableIsMissing")(function* (
  binaryPath: string,
  environment: NodeJS.ProcessEnv,
  cwd?: string,
): Effect.fn.Return<boolean> {
  if (isClaudeScriptEntry(binaryPath)) {
    const isFile = yield* ClaudeExecutableFileCheck;
    return !isFile(cwd === undefined ? binaryPath : NodePath.resolve(cwd, binaryPath));
  }
  const platform = yield* HostProcess.Platform;
  const resolveExecutable = yield* SpawnExecutableResolution;
  const resolved = yield* Effect.promise(async () => {
    try {
      return await resolveExecutable(binaryPath, platform, environment);
    } catch {
      return binaryPath;
    }
  });
  return resolved === undefined;
});

/** On Windows the SDK skips shell and PATH/PATHEXT lookup: bare names and .cmd shims fail. */
export const resolveClaudeSdkExecutablePath = Effect.fn("resolveClaudeSdkExecutablePath")(
  function* (binaryPath: string, environment: NodeJS.ProcessEnv): Effect.fn.Return<string> {
    const platform = yield* HostProcess.Platform;
    if (platform !== "win32") {
      return binaryPath;
    }

    const resolveExecutable = yield* SpawnExecutableResolution;
    const isFile = yield* ClaudeExecutableFileCheck;
    const resolved =
      (yield* Effect.promise(async () => resolveExecutable(binaryPath, platform, environment))) ??
      binaryPath;
    const extension = NodePath.win32.extname(resolved).toLowerCase();
    if (!WINDOWS_SHIM_EXTENSIONS.has(extension)) {
      return resolved;
    }

    const shimDirectory = NodePath.win32.dirname(resolved);
    for (const entrySegments of PACKAGE_ENTRY_CANDIDATES) {
      const candidate = NodePath.win32.join(shimDirectory, ...entrySegments);
      if (isFile(candidate)) {
        return candidate;
      }
    }

    yield* Effect.logWarning(
      "Claude launcher shim resolved but no known package entry was found next to it; the Claude Agent SDK cannot spawn launcher scripts directly.",
      { binaryPath, resolvedShimPath: resolved },
    );
    return binaryPath;
  },
);

/**
 * Returns an effect reading the real path of the installed Claude binary.
 * Updates repoint the installed link to a new version file, so comparing this
 * detects when a live CLI process was started from an older version.
 */
export const claudeProgramReader = Effect.fn("claudeProgramReader")(function* (
  binaryPath: string,
  environment: NodeJS.ProcessEnv,
): Effect.fn.Return<Effect.Effect<string | undefined>> {
  const platform = yield* HostProcess.Platform;
  const resolveExecutable = yield* SpawnExecutableResolution;
  return Effect.promise(async () => {
    try {
      const resolved = await resolveExecutable(binaryPath, platform, environment);
      return resolved === undefined ? undefined : await NodeFS.promises.realpath(resolved);
    } catch {
      return undefined;
    }
  });
});

/**
 * Reports whether an update replaced the program a live CLI process started
 * from. An unreadable path on either side reports no update.
 */
export const claudeProgramWasReplaced = (
  startedFrom: string | undefined,
  now: string | undefined,
): boolean => startedFrom !== undefined && now !== undefined && startedFrom !== now;
