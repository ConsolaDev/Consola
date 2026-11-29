/**
 * Whether Claude Code already trusts a folder, as its own record says, and what of the folder it
 * would load. Claude Code asks the first time it runs in a folder from a terminal ("Do you trust
 * the files in this folder?") and keeps the answer in `.claude.json`
 * (`projects[<folder>].hasTrustDialogAccepted`). Through the Agent SDK it asks nothing, and loads
 * the folder's settings, hooks and MCP servers whatever the record says (seen with Claude Code
 * 2.1.332 and the SDK 0.3.321, CON-234), so a host that wants the terminal's rule reads the record
 * here and, for a folder it does not trust, asks the person itself. This reads the record, never
 * writes it.
 */
import type { ClaudeSettings } from "@consola/harness-core";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { claudeAccountConfigPath } from "./claudeResetCredits.ts";
import { resolveClaudeHomePath } from "./ClaudeHome.ts";

/** What Claude Code's record says of a folder. */
export type ClaudeFolderTrust = "trusted" | "untrusted";

/**
 * What Claude Code loads of a folder, relative to it, when it loads the folder's own sources
 * (`project` and `local`): its settings (with their hooks), its MCP servers, its commands, agents
 * and skills, and its instructions.
 */
export const CLAUDE_FOLDER_FILES = [
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".mcp.json",
  ".claude/commands",
  ".claude/agents",
  ".claude/skills",
  "CLAUDE.md",
  ".claude/CLAUDE.md",
  "CLAUDE.local.md",
] as const;

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const trustedIn = (projects: Record<string, unknown>, folder: string): boolean => {
  const project = projects[folder];
  return isRecord(project) && project.hasTrustDialogAccepted === true;
};

/**
 * Whether Claude Code trusts `cwd` for an instance (its `homePath`, else the environment's
 * `CLAUDE_CONFIG_DIR`, else `~/.claude.json`). "trusted" only where Claude Code would trust it:
 * the folder (its real path, as Claude Code sees its working directory) or a folder above it,
 * up to the git repository that holds it (the first folder with a `.git`, of any kind) or, with
 * none, up to `/`, as Claude Code 2.1.332 walks its record. Where Claude Code trusts a folder by a
 * rule this does not follow (a worktree by its main checkout, a sandboxed session) it reads
 * "untrusted": that costs the person a question, never a folder's settings loaded unasked.
 * Anything it cannot read is "untrusted", and so is every folder in a process where Claude Code
 * counts no record (`CLAUDE_CODE_IGNORE_PERSISTED_TRUST`).
 */
export const readClaudeFolderTrust = Effect.fn("readClaudeFolderTrust")(function* (input: {
  readonly settings: Pick<ClaudeSettings, "homePath">;
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
}): Effect.fn.Return<ClaudeFolderTrust, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if ((input.environment.CLAUDE_CODE_IGNORE_PERSISTED_TRUST ?? "") !== "") return "untrusted";
  const configured =
    input.settings.homePath.trim().length > 0 ||
    (input.environment.CLAUDE_CONFIG_DIR?.trim() ?? "").length > 0;
  const configDir = yield* resolveClaudeHomePath(input.settings, input.environment);
  const recordPath = yield* claudeAccountConfigPath(configured ? configDir : undefined);
  const record = yield* fileSystem.readFileString(recordPath).pipe(
    Effect.map(decodeJson),
    Effect.orElseSucceed(() => Option.none()),
  );
  if (Option.isNone(record) || !isRecord(record.value) || !isRecord(record.value.projects)) {
    return "untrusted";
  }
  const projects = record.value.projects;
  const real = yield* fileSystem.realPath(input.cwd).pipe(Effect.option);
  if (Option.isNone(real)) return "untrusted";
  let folder = real.value;
  while (true) {
    if (trustedIn(projects, folder)) return "trusted";
    // A repository's own folder is as far up as Claude Code looks; one that cannot be listed
    // counts as one, so the walk never goes further than Claude Code's would.
    const names = yield* fileSystem.readDirectory(folder).pipe(Effect.option);
    if (Option.isNone(names) || names.value.includes(".git")) return "untrusted";
    const parent = path.dirname(folder);
    if (parent === folder) return "untrusted";
    folder = parent;
  }
});

/** Which of `CLAUDE_FOLDER_FILES` the folder holds, in that order. */
export const readClaudeFolderFiles = Effect.fn("readClaudeFolderFiles")(function* (cwd: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const held: string[] = [];
  for (const file of CLAUDE_FOLDER_FILES) {
    const exists = yield* fileSystem
      .exists(path.join(cwd, file))
      .pipe(Effect.orElseSucceed(() => false));
    if (exists) held.push(file);
  }
  return held;
});
