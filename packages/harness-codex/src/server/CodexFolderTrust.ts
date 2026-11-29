/**
 * Whether Codex already trusts a folder, as its own record says. Codex keeps the answer in its
 * config (`$CODEX_HOME/config.toml`, `[projects."<folder>"] trust_level = "trusted"`), and with
 * codex-cli 0.172.0 `codex app-server` disables an untrusted folder's `.codex` layer (its config,
 * MCP servers, hooks and exec policies) itself (CON-234). A host that cannot count on that gate
 * (an older Codex) reads the record here. This reads the record, never writes it.
 */
import * as HostProcess from "@consola/harness-core/server/HostProcess";
import { expandHomePath } from "@consola/harness-core/server/pathExpansion";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

/** What Codex's record says of a folder. */
export type CodexFolderTrust = "trusted" | "untrusted";

/** A `[projects."<folder>"]` (or `[projects.'<folder>']`) table header, comments allowed. */
const PROJECT_HEADER =
  /^\s*\[\s*projects\s*\.\s*("(?:[^"\\]|\\.)*"|'[^']*')\s*\]\s*(?:#.*)?$/u;
const ANY_HEADER = /^\s*\[/u;
const TRUSTED_LINE = /^\s*trust_level\s*=\s*(?:"trusted"|'trusted')\s*(?:#.*)?$/u;

const tomlKey = (quoted: string): string | undefined => {
  if (quoted.startsWith("'")) return quoted.slice(1, -1);
  try {
    // A TOML basic string's escapes are JSON's, but for `\e` and `\x`, which no path needs.
    const key: unknown = JSON.parse(quoted);
    return typeof key === "string" ? key : undefined;
  } catch {
    return undefined;
  }
};

/**
 * The folders `config.toml` marks trusted with a `[projects."<folder>"]` table. Any other form
 * Codex reads (an inline table, dotted keys under `[projects]`) is not followed, so a folder
 * trusted only that way reads untrusted.
 */
export function codexTrustedFolders(config: string): ReadonlySet<string> {
  const trusted = new Set<string>();
  let project: string | undefined;
  for (const line of config.split(/\r?\n/u)) {
    const header = PROJECT_HEADER.exec(line);
    if (header !== null) {
      project = tomlKey(header[1] ?? "");
      continue;
    }
    if (ANY_HEADER.test(line)) {
      project = undefined;
      continue;
    }
    if (project !== undefined && TRUSTED_LINE.test(line)) trusted.add(project);
  }
  return trusted;
}

/**
 * Whether Codex trusts `cwd` for an instance (its `homePath`, else the environment's
 * `CODEX_HOME`, else `~/.codex`): "trusted" only where its record names the folder's real path,
 * or the git repository that holds it (the first folder above with a `.git`, of any kind), as
 * Codex resolves a project. Anything it cannot read is "untrusted", and so is a folder trusted
 * only by a parent that is no repository's own: that errs toward a folder kept out.
 */
export const readCodexFolderTrust = Effect.fn("readCodexFolderTrust")(function* (input: {
  readonly homePath: string;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
}): Effect.fn.Return<CodexFolderTrust, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const configured = input.homePath.trim() || input.environment.CODEX_HOME?.trim() || "";
  const codexHome =
    configured.length > 0
      ? path.resolve(expandHomePath(configured, home))
      : path.join(home, ".codex");
  const config = yield* fileSystem
    .readFileString(path.join(codexHome, "config.toml"))
    .pipe(Effect.option);
  if (Option.isNone(config)) return "untrusted";
  const trusted = codexTrustedFolders(config.value);
  const real = yield* fileSystem.realPath(input.cwd).pipe(Effect.option);
  if (Option.isNone(real)) return "untrusted";
  if (trusted.has(real.value)) return "trusted";
  let folder = real.value;
  while (true) {
    const names = yield* fileSystem.readDirectory(folder).pipe(Effect.option);
    if (Option.isNone(names)) return "untrusted";
    if (names.value.includes(".git")) return trusted.has(folder) ? "trusted" : "untrusted";
    const parent = path.dirname(folder);
    if (parent === folder) return "untrusted";
    folder = parent;
  }
});
