import type {
  ClaudeSettings,
  ClaudeSettingSource,
  ProviderInstanceEnvironment,
} from '@consola/harness-core';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import * as Schema from 'effect/Schema';

import { mergeProviderInstanceEnvironment } from '@consola/harness-core/server/instanceEnvironment';
import { expandHomePath } from '@consola/harness-core/server/pathExpansion';
import * as HostProcess from '@consola/harness-core/server/HostProcess';

import { readClaudeSettingsEnv } from './ClaudeSkills.ts';

const quotePath = Schema.encodeSync(Schema.fromJsonString(Schema.String));

const ALL_SETTING_SOURCES: readonly ClaudeSettingSource[] = ['user', 'project', 'local'];

/** The setting sources Claude Code loads for an instance: the ones it names, else all three. */
export function claudeSettingSources(
  config: Pick<ClaudeSettings, 'settingSources'>,
): readonly ClaudeSettingSource[] {
  return config.settingSources ?? ALL_SETTING_SOURCES;
}

/**
 * The sources Consola reads itself with the SDK's `resolveSettings`, of those the instance loads.
 * `resolveSettings` takes the user source from this process's home, so under a custom Claude home
 * the user's settings are read apart and only the folder's sources are left here.
 */
export function claudeResolvedSettingSources(
  config: Pick<ClaudeSettings, 'settingSources'>,
  customHome: boolean,
): ClaudeSettingSource[] {
  const loaded = claudeSettingSources(config);
  return ALL_SETTING_SOURCES.filter(
    (source) => loaded.includes(source) && !(customHome && source === 'user'),
  );
}

export const resolveClaudeHomePath = Effect.fn('resolveClaudeHomePath')(function* (
  config: Pick<ClaudeSettings, 'homePath'>,
  environment?: NodeJS.ProcessEnv,
): Effect.fn.Return<string, never, Path.Path> {
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const homePath = config.homePath.trim();
  if (homePath.length > 0) {
    return path.resolve(expandHomePath(homePath, home));
  }
  // Inherited env vars are not shell-expanded, so a literal `~` stays literal.
  const inherited = environment?.CLAUDE_CONFIG_DIR?.trim() ?? '';
  if (inherited.length > 0) {
    return path.resolve(inherited);
  }
  return path.resolve(path.join(home, '.claude'));
});

export const makeClaudeEnvironment = Effect.fn('makeClaudeEnvironment')(function* (
  config: Pick<ClaudeSettings, 'homePath'>,
  baseEnv?: NodeJS.ProcessEnv,
): Effect.fn.Return<NodeJS.ProcessEnv, never, Path.Path> {
  const resolvedBaseEnv = baseEnv ?? process.env;
  const homePath = config.homePath.trim();
  if (homePath.length === 0) return resolvedBaseEnv;
  const resolvedHomePath = yield* resolveClaudeHomePath(config);
  return {
    ...resolvedBaseEnv,
    // Changing HOME hides macOS Keychain credentials; use CLAUDE_CONFIG_DIR to keep login access.
    CLAUDE_CONFIG_DIR: resolvedHomePath,
  };
});

// A Claude Code session that launched Consola exports these. A claude spawned with them acts as part of
// that session: its session id, messaging socket and token, and effort.
const CLAUDE_HOST_SESSION_VARIABLES = [
  'CLAUDECODE',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_HOST_SESSION_ID',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_DESKTOP_APP_VERSION',
  'CLAUDE_EFFORT',
  'CLAUDE_PID',
  'CLAUDE_AGENT_SDK_VERSION',
];

/**
 * Base env for the Claude processes Consola runs, before `makeClaudeEnvironment`.
 *
 * Claude Code's entrypoint (`CLAUDE_CODE_ENTRYPOINT`) tells Anthropic which app runs it: the
 * host's `clientId` (`ProviderHost.clientId`), never one inherited from a process that launched
 * Consola. With none, the variable is left unset, and the Agent SDK reports its own (`sdk-ts`). An
 * instance's environment, and then the Claude settings' `env`, may name another. Claude Code reads
 * its entrypoint from the process env, not its settings `env`, so Consola applies that override
 * itself.
 */
export const mergeClaudeProcessEnvironment = Effect.fn('mergeClaudeProcessEnvironment')(function* (
  config: Pick<ClaudeSettings, 'homePath' | 'enabled'>,
  instanceEnvironment: ProviderInstanceEnvironment | undefined,
  hostEnvironment: NodeJS.ProcessEnv,
  clientId: string | undefined,
) {
  const baseEnvironment: NodeJS.ProcessEnv = { ...hostEnvironment };
  for (const name of CLAUDE_HOST_SESSION_VARIABLES) delete baseEnvironment[name];
  delete baseEnvironment.CLAUDE_CODE_ENTRYPOINT;
  if (clientId !== undefined) baseEnvironment.CLAUDE_CODE_ENTRYPOINT = clientId;
  // The desktop runs the server as Node through Electron. Commands Claude runs inherit its env, so
  // an Electron app they start (Consola itself, VS Code) would run as Node and exit.
  delete baseEnvironment.ELECTRON_RUN_AS_NODE;
  const environment = yield* mergeProviderInstanceEnvironment(instanceEnvironment, baseEnvironment);
  // A turned-off Claude never runs, so its settings stay unread.
  if (!config.enabled) return environment;
  const settingsEntrypoint = (yield* readClaudeSettingsEnv(config, undefined, environment))
    .CLAUDE_CODE_ENTRYPOINT;
  return settingsEntrypoint
    ? { ...environment, CLAUDE_CODE_ENTRYPOINT: settingsEntrypoint }
    : environment;
});

/** managed-mcp.json excludes other MCP config and forbids --strict-mcp-config; omit the flag when present. */
export const hasClaudeManagedMcpConfig = Effect.fn('hasClaudeManagedMcpConfig')(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const managedMcpConfigPath =
    platform === 'darwin'
      ? '/Library/Application Support/ClaudeCode/managed-mcp.json'
      : platform === 'win32'
        ? String.raw`C:\Program Files\ClaudeCode\managed-mcp.json`
        : '/etc/claude-code/managed-mcp.json';
  return yield* fileSystem.exists(managedMcpConfigPath).pipe(Effect.orElseSucceed(() => false));
});

// A worktree's .git file points at <main>/.git/worktrees/<name>, whose commondir leads back to
// <main>/.git. A bare repository has no main checkout, so its worktree keeps its own file.
// Untraced because claudeLocalSettingsDirectory already owns the span.
const mainCheckoutRoot = Effect.fnUntraced(function* (checkout: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem.readFileString(path.join(checkout, '.git')).pipe(
    Effect.flatMap((pointer) => {
      const gitDir = /^gitdir:\s*(.+)$/m.exec(pointer)?.[1]?.trim();
      if (gitDir === undefined) return Effect.succeed(checkout);
      const worktreeGitDir = path.resolve(checkout, gitDir);
      return fileSystem.readFileString(path.join(worktreeGitDir, 'commondir')).pipe(
        Effect.map((commonDir) => {
          const common = path.resolve(worktreeGitDir, commonDir.trim());
          return path.basename(common) === '.git' ? path.dirname(common) : checkout;
        }),
      );
    }),
    Effect.orElseSucceed(() => checkout),
  );
});

// Claude Code keeps .claude/settings.local.json at the repository root, or in cwd outside a
// repository, on Windows, or when the root is home. Its owner check is skipped, so callers must
// stay safe when Claude Code ignores the root file.
export const claudeLocalSettingsDirectory = Effect.fn('claudeLocalSettingsDirectory')(function* (
  cwd: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if ((yield* HostProcess.Platform) === 'win32') return cwd;
  for (let directory = cwd; ; directory = path.dirname(directory)) {
    const isCheckout = yield* fileSystem
      .exists(path.join(directory, '.git'))
      .pipe(Effect.orElseSucceed(() => false));
    if (isCheckout) {
      const root = yield* mainCheckoutRoot(directory);
      return root === (yield* HostProcess.HomeDirectory) ? cwd : root;
    }
    if (path.dirname(directory) === directory) return cwd;
  }
});

export const makeClaudeContinuationGroupKey = Effect.fn('makeClaudeContinuationGroupKey')(
  function* (
    config: Pick<ClaudeSettings, 'homePath'>,
    environment?: NodeJS.ProcessEnv,
  ): Effect.fn.Return<string, never, Path.Path | FileSystem.FileSystem> {
    const fileSystem = yield* FileSystem.FileSystem;
    const resolvedHomePath = yield* resolveClaudeHomePath(config, environment);
    // Two instances that reach one Claude home through a symlink share sessions, so they can resume.
    // Only the key uses the real path: the spawn keeps the literal path, which names the Keychain login.
    const canonicalHomePath = yield* fileSystem
      .realPath(resolvedHomePath)
      .pipe(Effect.orElseSucceed(() => resolvedHomePath));
    return `claude:home:${canonicalHomePath}`;
  },
);

export const makeClaudeCapabilitiesCacheKey = Effect.fn('makeClaudeCapabilitiesCacheKey')(
  function* (
    config: Pick<ClaudeSettings, 'binaryPath' | 'homePath'>,
    cwd?: string,
    environment?: NodeJS.ProcessEnv,
  ): Effect.fn.Return<string, never, Path.Path> {
    const resolvedHomePath = yield* resolveClaudeHomePath(config, environment);
    return `${config.binaryPath}\0${resolvedHomePath}\0${cwd ?? ''}`;
  },
);

/** Whether a path stands on its own, on either platform, with no folder to read it from. */
const isAbsolutePath = (value: string) => /^(?:\/|\\\\|[A-Za-z]:[\\/])/u.test(value);

/**
 * What a signed-out Claude tells the person, true wherever it is read: the command that signs in,
 * with the literal `CLAUDE_CONFIG_DIR` the CLI was started with (it names the Keychain login), and
 * the folder to run it from when that is relative.
 */
export const claudeSignedOutMessage = (input: {
  readonly configDir: string | undefined;
  readonly cwd: string;
}): string => {
  const { configDir } = input;
  const profile =
    configDir === undefined
      ? ''
      : `${isAbsolutePath(configDir) ? '' : ` from ${quotePath(input.cwd)}`} with CLAUDE_CONFIG_DIR set to ${quotePath(configDir)}`;
  return `Claude is signed out. Run \`claude auth login\`${profile} on this machine, then send the message again. If you use an API key, check this profile's key instead.`;
};
