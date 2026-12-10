import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as NodeDns from 'node:dns';
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous Context.Reference default reads /proc/self/maps once at boot.
import * as NodeFS from 'node:fs';
import * as NodeOS from 'node:os';
import * as NodeSea from 'node:sea';

export const Platform = Context.Reference<NodeJS.Platform>(
  '@consola/harness-core/server/HostProcess/Platform',
  {
    defaultValue: () => process.platform,
  },
);

export const Architecture = Context.Reference<NodeJS.Architecture>(
  '@consola/harness-core/server/HostProcess/Architecture',
  {
    defaultValue: () => process.arch,
  },
);

export const KernelRelease = Context.Reference<string>(
  '@consola/harness-core/server/HostProcess/KernelRelease',
  {
    defaultValue: () => NodeOS.release(),
  },
);

const MUSL_LIBC_MAPS_PATTERN =
  /\/(?:ld-musl-[^\s/]+\.so(?:\.\d+)*|libc\.musl-[^\s/]+\.so(?:\.\d+)*)(?:\s|$)/;
const GNU_LIBC_MAPS_PATTERN =
  /\/(?:libc\.so\.6|libc-\d+\.\d+\.so|ld-linux-[^\s/]+\.so(?:\.\d+)*)(?:\s|$)/;

/**
 * Fast Linux libc detection: inspects `/proc/self/maps` (<1ms) and only falls back to
 * `process.report?.getReport()` (15-80ms diagnostic dump) when procfs is unreadable or inconclusive.
 */
export function detectLinuxLibc(options?: {
  readonly platform?: NodeJS.Platform;
  readonly readProcMaps?: () => string;
  readonly getReport?: () =>
    | { readonly header?: { readonly glibcVersionRuntime?: unknown } }
    | undefined;
}): 'gnu' | 'musl' {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'linux') {
    return 'musl';
  }
  try {
    const maps = (
      options?.readProcMaps ?? (() => NodeFS.readFileSync('/proc/self/maps', 'utf8'))
    )();
    if (MUSL_LIBC_MAPS_PATTERN.test(maps)) return 'musl';
    if (GNU_LIBC_MAPS_PATTERN.test(maps)) return 'gnu';
  } catch {
    // Fall through to process.report fallback when /proc/self/maps is unavailable.
  }
  try {
    const report: unknown = options?.getReport ? options.getReport() : process.report?.getReport();
    const header: unknown =
      typeof report === 'object' && report !== null && 'header' in report
        ? report.header
        : undefined;
    return typeof header === 'object' &&
      header !== null &&
      'glibcVersionRuntime' in header &&
      typeof header.glibcVersionRuntime === 'string'
      ? 'gnu'
      : 'musl';
  } catch {
    return 'musl';
  }
}

let cachedDefaultLinuxLibc: 'gnu' | 'musl' | undefined;

export const LinuxLibc = Context.Reference<'gnu' | 'musl'>(
  '@consola/harness-core/server/HostProcess/LinuxLibc',
  {
    defaultValue: () => (cachedDefaultLinuxLibc ??= detectLinuxLibc()),
  },
);

export const Hostname = Context.Reference<string>(
  '@consola/harness-core/server/HostProcess/Hostname',
  {
    defaultValue: () => NodeOS.hostname(),
  },
);

export const Username = Context.Reference<string | null>(
  '@consola/harness-core/server/HostProcess/Username',
  {
    defaultValue: () => {
      try {
        return NodeOS.userInfo().username.trim() || null;
      } catch {
        return null;
      }
    },
  },
);

export const HomeDirectory = Context.Reference<string>(
  '@consola/harness-core/server/HostProcess/HomeDirectory',
  {
    defaultValue: () => NodeOS.homedir(),
  },
);

export const Environment = Context.Reference<NodeJS.ProcessEnv>(
  '@consola/harness-core/server/HostProcess/Environment',
  {
    defaultValue: () => process.env,
  },
);

export const WorkingDirectory = Context.Reference<string>(
  '@consola/harness-core/server/HostProcess/WorkingDirectory',
  {
    defaultValue: () => process.cwd(),
  },
);

export const ExecutablePath = Context.Reference<string>(
  '@consola/harness-core/server/HostProcess/ExecutablePath',
  {
    defaultValue: () => process.execPath,
  },
);

export const Arguments = Context.Reference<readonly string[]>(
  '@consola/harness-core/server/HostProcess/Arguments',
  {
    defaultValue: () => process.argv,
  },
);

/** Original shell command spelling; argv[0] and execPath instead identify the resolved binary. */
export const InvokedAs = Context.Reference<string>(
  '@consola/harness-core/server/HostProcess/InvokedAs',
  {
    defaultValue: () => process.argv0,
  },
);

export const IsExecutable = Context.Reference<boolean>(
  '@consola/harness-core/server/HostProcess/IsExecutable',
  {
    defaultValue: () => NodeSea.isSea(),
  },
);

export class HostnameLookupError extends Schema.TaggedError<HostnameLookupError>()(
  'HostnameLookupError',
  { hostname: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return `Could not resolve ${this.hostname}.`;
  }
}

/** Includes hostname-resolved addresses absent from interfaces, such as Debian's 127.0.1.1 used by Firefox locks. */
export const Addresses = Context.Reference<Effect.Effect<ReadonlySet<string>>>(
  '@consola/harness-core/server/HostProcess/Addresses',
  {
    // The enclosing operation owns the span for this inline handler.
    defaultValue: Effect.fnUntraced(function* () {
      const interfaces = Object.values(NodeOS.networkInterfaces())
        .flat()
        .flatMap((entry) => (entry ? [entry.address] : []));
      const hostname = NodeOS.hostname();
      const resolved = yield* Effect.tryPromise({
        try: () => NodeDns.promises.lookup(hostname, { all: true }),
        catch: (cause) => new HostnameLookupError({ hostname, cause }),
      }).pipe(
        Effect.map((entries) => entries.map((entry) => entry.address)),
        Effect.orElseSucceed(() => [] as readonly string[]),
      );
      return new Set([...interfaces, ...resolved]);
    }),
  },
);

export const UserId = Context.Reference<number | undefined>(
  '@consola/harness-core/server/HostProcess/UserId',
  {
    defaultValue: () => process.getuid?.(),
  },
);

export const isWindows = Effect.map(Platform, (platform) => platform === 'win32');
