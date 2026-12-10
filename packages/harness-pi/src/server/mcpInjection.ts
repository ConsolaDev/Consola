import { tokenizeCliArgs } from '@consola/harness-core/shared/cliArgs';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';

import { servesOrchestration } from '@consola/harness-core/server/mcpSession';
import type { McpProviderSessionConfig } from '@consola/harness-core/server/mcpSession';
import {
  PI_CONSOLA_MCP_EXTENSION_FILENAME,
  PI_CONSOLA_MCP_EXTENSION_SOURCE,
  CONSOLA_MCP_BEARER_ENV,
  CONSOLA_MCP_ORCHESTRATION_ENV,
  CONSOLA_MCP_URL_ENV,
  CONSOLA_PI_RUNTIME_MODE_ENV,
  CONSOLA_PI_MCP_EXTENSION_PATH_ENV,
} from './mcpExtensionSource.ts';

const RESERVED_PI_LAUNCH_ARGUMENTS = new Set([
  '--continue',
  '-c',
  '--export',
  '--fork',
  '--help',
  '-h',
  '--list-models',
  '--mode',
  '--no-session',
  '--print',
  '-p',
  '--resume',
  '-r',
  '--session',
  '--session-id',
  '--version',
  '-v',
]);

export const PI_ARGUMENTS_WITH_VALUES = new Set([
  '--api-key',
  '--append-system-prompt',
  '--exclude-tools',
  '-xt',
  '--extension',
  '-e',
  '--model',
  '--models',
  '--name',
  '-n',
  '--prompt-template',
  '--provider',
  '--session-dir',
  '--skill',
  '--system-prompt',
  '--theme',
  '--thinking',
  '--tools',
  '-t',
  '--tui-mode',
  '--use-theme',
]);

const PI_ARGUMENTS_WITHOUT_VALUES = new Set([
  '--approve',
  '-a',
  '--no-approve',
  '-na',
  '--no-builtin-tools',
  '-nbt',
  '--no-context-files',
  '-nc',
  '--no-extensions',
  '-ne',
  '--no-prompt-templates',
  '-np',
  '--no-skills',
  '-ns',
  '--no-themes',
  '--no-tools',
  '-nt',
  '--offline',
  '--verbose',
]);

export type PiLaunchArgsResolution =
  | { readonly ok: true; readonly args: readonly string[] }
  | { readonly ok: false; readonly message: string };

function reservedPiArgument(arg: string): string | undefined {
  for (const reserved of RESERVED_PI_LAUNCH_ARGUMENTS) {
    if (arg === reserved || (reserved.startsWith('--') && arg.startsWith(`${reserved}=`))) {
      return reserved;
    }
  }
  return undefined;
}

function normalizePiBuiltInEqualsArguments(args: readonly string[]): readonly string[] {
  return args.flatMap((arg) => {
    const equalsIndex = arg.indexOf('=');
    if (equalsIndex <= 0) return [arg];
    const option = arg.slice(0, equalsIndex);
    return PI_ARGUMENTS_WITH_VALUES.has(option) ? [option, arg.slice(equalsIndex + 1)] : [arg];
  });
}

export function resolvePiLaunchArgs(launchArgs: string): PiLaunchArgsResolution {
  // Pi treats equals-form tokens as extension flags; split only known built-ins.
  const args = normalizePiBuiltInEqualsArguments(tokenizeCliArgs(launchArgs));
  let hasProvider = false;
  let hasModel = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    const reserved = reservedPiArgument(arg);
    if (reserved !== undefined) {
      return {
        ok: false,
        message: `Pi launch argument '${reserved}' is controlled by Consola and cannot be overridden.`,
      };
    }
    if (arg === '--') {
      return {
        ok: false,
        message: 'Pi launch arguments cannot include positional prompts.',
      };
    }
    if (PI_ARGUMENTS_WITH_VALUES.has(arg)) {
      const value = args[index + 1];
      if (value === undefined) {
        return { ok: false, message: `Pi launch argument '${arg}' requires a value.` };
      }
      if (arg === '--provider') hasProvider = true;
      if (arg === '--model') hasModel = true;
      index += 1;
      continue;
    }
    if (PI_ARGUMENTS_WITHOUT_VALUES.has(arg) || (arg.startsWith('--') && arg.includes('='))) {
      continue;
    }
    if (arg.startsWith('--')) {
      // Arbitrary extension flags may consume one following non-flag token.
      if (
        args[index + 1] !== undefined &&
        !args[index + 1]!.startsWith('-') &&
        !args[index + 1]!.startsWith('@')
      ) {
        index += 1;
      }
      continue;
    }
    if (arg.startsWith('-')) {
      return { ok: false, message: `Pi launch argument '${arg}' is not supported by Consola.` };
    }
    return {
      ok: false,
      message: `Pi launch arguments cannot include positional prompt '${arg}'.`,
    };
  }
  if (hasProvider && !hasModel) {
    return { ok: false, message: "Pi launch argument '--provider' requires '--model'." };
  }
  return { ok: true, args };
}

function bearerTokenFromAuthorizationHeader(header: string): string {
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : header;
}

function normalizedPiPath(value: string): string {
  return value.replaceAll('\\', '/').replace(/\/+$/, '');
}

function hasExplicitExtension(args: readonly string[], extensionPath: string): boolean {
  const wanted = normalizedPiPath(extensionPath);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg !== '--extension' && arg !== '-e') continue;
    const configured = args[index + 1];
    if (configured !== undefined && normalizedPiPath(configured) === wanted) return true;
    index += 1;
  }
  return false;
}

function withoutExplicitExtensions(args: readonly string[]): readonly string[] {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === '--extension' || arg === '-e') {
      index += 1;
      continue;
    }
    if (arg.startsWith('--extension=') || arg.startsWith('-e=')) continue;
    filtered.push(arg);
  }
  return filtered;
}

function withoutToolSelectionArgs(args: readonly string[]): readonly string[] {
  const filtered: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === undefined) continue;
    if (arg === '--tools' || arg === '-t' || arg === '--exclude-tools' || arg === '-xt') {
      index += 1;
      continue;
    }
    if (
      arg === '--no-tools' ||
      arg === '-nt' ||
      arg === '--no-builtin-tools' ||
      arg === '-nbt' ||
      arg.startsWith('--tools=') ||
      arg.startsWith('-t=') ||
      arg.startsWith('--exclude-tools=') ||
      arg.startsWith('-xt=')
    ) {
      continue;
    }
    filtered.push(arg);
  }
  return filtered;
}

function hashStringFnv1a(value: string): string {
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01_00_01_93);
  }
  return `${(hash >>> 0).toString(16)}:${value.length}`;
}

const PI_CONSOLA_MCP_EXTENSION_HASH = hashStringFnv1a(PI_CONSOLA_MCP_EXTENSION_SOURCE);
const PI_CONSOLA_MCP_EXTENSION_BYTE_LENGTH = Buffer.byteLength(
  PI_CONSOLA_MCP_EXTENSION_SOURCE,
  'utf8',
);
const materializedExtensionsByFs = new WeakMap<FileSystem.FileSystem, Map<string, string>>();

function piConsolaMcpExtensionDestPath(cacheDir: string): string {
  return `${cacheDir.replaceAll('\\', '/')}/${PI_CONSOLA_MCP_EXTENSION_FILENAME}`;
}

export const materializePiConsolaMcpExtension = Effect.fn('materializePiConsolaMcpExtension')(
  function* (cacheDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const dest = piConsolaMcpExtensionDestPath(cacheDir);
    let cache = materializedExtensionsByFs.get(fs);
    if (cache === undefined) {
      cache = new Map();
      materializedExtensionsByFs.set(fs, cache);
    }
    if (cache.get(dest) === PI_CONSOLA_MCP_EXTENSION_HASH) {
      const stat = yield* fs.stat(dest).pipe(Effect.orElseSucceed(() => undefined));
      if (stat !== undefined && Number(stat.size) === PI_CONSOLA_MCP_EXTENSION_BYTE_LENGTH) {
        return dest;
      }
      cache.delete(dest);
    }
    yield* fs.makeDirectory(cacheDir, { recursive: true });
    const existing = yield* fs.readFileString(dest).pipe(Effect.orElseSucceed(() => ''));
    if (existing !== PI_CONSOLA_MCP_EXTENSION_SOURCE) {
      // Concurrent pi launches read this file: stage it in a per-call directory
      // and rename so readers and other writers never see a partial file.
      yield* Effect.scoped(
        Effect.gen(function* () {
          const stagingDir = yield* fs.makeTempDirectoryScoped({ directory: cacheDir });
          const staging = `${stagingDir.replaceAll('\\', '/')}/${PI_CONSOLA_MCP_EXTENSION_FILENAME}`;
          yield* fs.writeFileString(staging, PI_CONSOLA_MCP_EXTENSION_SOURCE);
          yield* fs.rename(staging, dest).pipe(Effect.retry({ times: 3 }));
        }),
      );
    }
    cache.set(dest, PI_CONSOLA_MCP_EXTENSION_HASH);
    return dest;
  },
);

export function buildPiRpcLaunch(input: {
  readonly launchArgs: readonly string[];
  readonly environment: NodeJS.ProcessEnv;
  readonly mcpSession: McpProviderSessionConfig | undefined;
  readonly extensionPath: string | undefined;
  readonly sessionPath?: string | undefined;
  readonly ephemeral?: boolean;
  // Consola stops these processes as soon as they answer. They run --offline because Pi's startup
  // catalog refresh renews expired OAuth tokens, and a stop mid-request loses the rotated one.
  readonly shortLived?: boolean;
  readonly disableExtensions?: boolean;
  readonly disableTools?: boolean;
  readonly runtimeMode?: 'approval-required' | 'auto-accept-edits' | 'auto' | 'full-access';
}): {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
} {
  const hasConsolaExtension = input.disableExtensions !== true && input.extensionPath !== undefined;
  const hasConsolaMcp = hasConsolaExtension && input.mcpSession !== undefined;
  const extensionSafeArgs =
    input.disableExtensions === true
      ? withoutExplicitExtensions(input.launchArgs)
      : input.launchArgs;
  const launchArgs =
    input.disableTools === true ? withoutToolSelectionArgs(extensionSafeArgs) : extensionSafeArgs;
  const args = [
    '--mode',
    'rpc',
    ...(input.ephemeral === true
      ? ['--no-session']
      : input.sessionPath !== undefined
        ? ['--session', input.sessionPath]
        : []),
    ...launchArgs,
    ...(input.shortLived === true && !launchArgs.includes('--offline') ? ['--offline'] : []),
    // Restrictions must follow launch args so user flags cannot re-enable unattended tools/extensions.
    ...(input.disableExtensions === true ? ['--no-extensions'] : []),
    ...(input.disableTools === true ? ['--no-tools'] : []),
  ];
  if (
    hasConsolaExtension &&
    input.extensionPath !== undefined &&
    !hasExplicitExtension(args, input.extensionPath)
  ) {
    args.push('--extension', input.extensionPath);
  }
  const environment = { ...input.environment };
  // MCP credentials belong to this Consola session; discard inherited server/parent credentials.
  delete environment[CONSOLA_MCP_URL_ENV];
  delete environment[CONSOLA_MCP_BEARER_ENV];
  delete environment[CONSOLA_MCP_ORCHESTRATION_ENV];
  delete environment[CONSOLA_PI_MCP_EXTENSION_PATH_ENV];

  return {
    args,
    env: {
      ...environment,
      ...(hasConsolaExtension && input.extensionPath !== undefined
        ? { [CONSOLA_PI_MCP_EXTENSION_PATH_ENV]: input.extensionPath }
        : {}),
      ...(hasConsolaExtension && input.runtimeMode !== undefined
        ? {
            [CONSOLA_PI_RUNTIME_MODE_ENV]:
              input.runtimeMode === 'auto' ? 'approval-required' : input.runtimeMode,
          }
        : {}),
      ...(hasConsolaMcp && input.mcpSession !== undefined
        ? {
            [CONSOLA_MCP_URL_ENV]: input.mcpSession.endpoint,
            [CONSOLA_MCP_BEARER_ENV]: bearerTokenFromAuthorizationHeader(
              input.mcpSession.authorizationHeader,
            ),
            ...(servesOrchestration(input.mcpSession)
              ? { [CONSOLA_MCP_ORCHESTRATION_ENV]: '1' }
              : {}),
          }
        : {}),
    },
  };
}
