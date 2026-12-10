import { resolveProviderProbeTimeoutMs } from '@consola/harness-core/server/snapshotProbe';
import { parseSemver } from '@consola/harness-core/shared/semver';
import * as Cache from 'effect/Cache';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as HttpClient from 'effect/http/HttpClient';
import * as HttpClientRequest from 'effect/http/HttpClientRequest';

import * as OpenCodeRuntime from './OpenCodeRuntime.ts';
import { parseGenericCliVersion } from '@consola/harness-core/server/snapshotProbe';

export interface ProbedOpenCode {
  readonly generation: 'v1' | 'v2';
  readonly version: string;
}

// Meant to stop a hung `--version`; wrapped installs can take several seconds to start cold.
const OPENCODE_VERSION_PROBE_TIMEOUT_MS = 10_000;
const OPENCODE_SERVER_PROBE_TIMEOUT_MS = 5000;
// 2.x's own CLI decodes `{version, pid}` from `/api/info`; requiring both keeps unrelated JSON out.
const decodeApiInfo = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String, pid: Schema.Int })),
);
const decodeGlobalHealth = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ healthy: Schema.Literal(true), version: Schema.String })),
);

function probed(version: string | null | undefined): ProbedOpenCode | undefined {
  const major = parseSemver(version ?? '')?.major;
  if (!version || major === undefined) return undefined;
  return { generation: major >= 2 ? 'v2' : 'v1', version };
}

export const classifyOpenCodeCliVersion = (output: string) =>
  probed(parseGenericCliVersion(output));

// Cross-version paths return HTML 200s, so require JSON; either version returns 401 for bad passwords.
function classifyOpenCodeProbeResponse(
  path: '/api/info' | '/global/health',
  response: {
    readonly status: number;
    readonly contentType: string | undefined;
    readonly body: string;
  },
): ProbedOpenCode | 'unauthorized' | undefined {
  if (response.status === 401) return 'unauthorized';
  const mediaType = response.contentType?.split(';')[0]?.trim().toLowerCase();
  if (response.status !== 200 || mediaType !== 'application/json') return undefined;
  const version: Option.Option<string> =
    path === '/api/info'
      ? Option.map(decodeApiInfo(response.body), (info) => info.version)
      : Option.map(decodeGlobalHealth(response.body), (health) => health.version);
  return probed(Option.getOrUndefined(version));
}

export const probeOpenCodeBinary = Effect.fn('probeOpenCodeBinary')(function* (
  binaryPath: string,
  environment: NodeJS.ProcessEnv | undefined,
) {
  const runtime = yield* OpenCodeRuntime.OpenCodeRuntime;
  const timeoutMs = resolveProviderProbeTimeoutMs(
    'opencode',
    OPENCODE_VERSION_PROBE_TIMEOUT_MS,
    environment,
  );
  const { stdout } = yield* runtime
    .runOpenCodeCommand({
      binaryPath,
      args: ['--version'],
      ...(environment === undefined ? {} : { environment }),
    })
    .pipe(
      Effect.timeoutOrElse({
        duration: timeoutMs,
        orElse: () =>
          Effect.fail(
            new OpenCodeRuntime.OpenCodeRuntimeError({
              operation: 'probeOpenCodeBinary',
              detail: `OpenCode CLI version probe timed out after ${timeoutMs / 1000} seconds.`,
            }),
          ),
      }),
    );
  const result = classifyOpenCodeCliVersion(stdout);
  if (result) return result;
  return yield* new OpenCodeRuntime.OpenCodeRuntimeError({
    operation: 'probeOpenCodeBinary',
    detail: 'Unable to determine OpenCode version from `opencode --version` output.',
  });
});

// Use fixed status text; underlying errors may expose URLs, credentials, or password headers.
const probeOpenCodeServer = Effect.fn('probeOpenCodeServer')(function* (
  serverUrl: string,
  serverPassword: string,
  environment?: NodeJS.ProcessEnv,
) {
  const client = yield* HttpClient.HttpClient;
  const baseUrl = URL.parse(serverUrl.trim());
  if (baseUrl?.protocol !== 'http:' && baseUrl?.protocol !== 'https:') {
    return yield* new OpenCodeRuntime.OpenCodeRuntimeError({
      operation: 'probeOpenCodeServer',
      detail: 'The OpenCode server URL is not a valid http:// or https:// URL.',
    });
  }
  // UTF-8, as the 1.x SDK client sends it; `HttpClientRequest.basicAuth` uses Latin-1 `btoa`.
  const authorization = serverPassword
    ? `Basic ${Buffer.from(`opencode:${serverPassword}`, 'utf8').toString('base64')}`
    : undefined;
  const timeoutMs = resolveProviderProbeTimeoutMs(
    'opencode',
    OPENCODE_SERVER_PROBE_TIMEOUT_MS,
    environment,
  );
  let firstError: OpenCodeRuntime.OpenCodeRuntimeError | undefined;
  const probeEndpoint = (path: '/api/info' | '/global/health') =>
    Effect.suspend(() => {
      const url = new URL(baseUrl);
      url.pathname = `${url.pathname.replace(/\/+$/, '')}${path}`;
      const request = HttpClientRequest.get(url.href);
      return client
        .execute(
          authorization
            ? HttpClientRequest.setHeader(request, 'authorization', authorization)
            : request,
        )
        .pipe(
          Effect.flatMap((response) =>
            Effect.map(response.text, (body) =>
              classifyOpenCodeProbeResponse(path, {
                status: response.status,
                contentType: response.headers['content-type'],
                body,
              }),
            ),
          ),
          Effect.mapError(
            (cause) =>
              new OpenCodeRuntime.OpenCodeRuntimeError({
                operation: 'probeOpenCodeServer',
                detail: "Couldn't reach the OpenCode server.",
                cause,
              }),
          ),
          Effect.timeoutOrElse({
            duration: timeoutMs,
            orElse: () =>
              Effect.fail(
                new OpenCodeRuntime.OpenCodeRuntimeError({
                  operation: 'probeOpenCodeServer',
                  detail: 'Timed out while checking the OpenCode server version.',
                }),
              ),
          }),
          Effect.tapError((error) =>
            Effect.sync(() => {
              firstError ??= error;
            }),
          ),
          Effect.filterOrFail(
            (result): result is ProbedOpenCode | 'unauthorized' => result !== undefined,
            () => 'unidentified' as const,
          ),
        );
    });
  const outcome = yield* Effect.race(
    probeEndpoint('/api/info'),
    probeEndpoint('/global/health'),
  ).pipe(
    Effect.mapError(
      () =>
        firstError ??
        new OpenCodeRuntime.OpenCodeRuntimeError({
          operation: 'probeOpenCodeServer',
          detail: 'The server did not identify itself as OpenCode.',
        }),
    ),
  );
  if (outcome === 'unauthorized') {
    return yield* new OpenCodeRuntime.OpenCodeRuntimeError({
      operation: 'probeOpenCodeServer',
      detail: '401 Unauthorized: the OpenCode server rejected the password.',
    });
  }
  return outcome;
});

export const probeOpenCodeRuntime = (
  settings: {
    readonly binaryPath: string;
    readonly serverUrl: string;
    readonly serverPassword: string;
  },
  environment?: NodeJS.ProcessEnv,
): Effect.Effect<
  ProbedOpenCode,
  OpenCodeRuntime.OpenCodeRuntimeError,
  HttpClient.HttpClient | OpenCodeRuntime.OpenCodeRuntime
> =>
  settings.serverUrl.trim().length > 0
    ? probeOpenCodeServer(settings.serverUrl, settings.serverPassword, environment)
    : probeOpenCodeBinary(settings.binaryPath, environment);

// 2.x is kept permanently: 2.x converts the shared database, so going back is unsupported.
// 1.x is cached briefly to deduplicate startup bursts while still detecting in-place upgrades.
const OPENCODE_V1_PROBE_TTL = Duration.seconds(5);

export const makeOpenCodeRuntimeProbe = Effect.fn('makeOpenCodeRuntimeProbe')(function* <E>(
  probe: Effect.Effect<ProbedOpenCode, E>,
) {
  let inFlight = 0;
  const cache = yield* Cache.makeWith(
    () => {
      inFlight += 1;
      return probe.pipe(
        Effect.ensuring(
          Effect.sync(() => {
            inFlight -= 1;
          }),
        ),
      );
    },
    {
      capacity: 1,
      timeToLive: (exit) =>
        Exit.isSuccess(exit)
          ? exit.value.generation === 'v2'
            ? Duration.infinity
            : OPENCODE_V1_PROBE_TTL
          : Duration.zero,
    },
  );
  const get = Cache.get(cache, undefined);
  // Deduplicate concurrent refresh + get calls into the same in-flight probe.
  const refresh = Effect.suspend(() =>
    inFlight > 0 ? get : Cache.invalidate(cache, undefined).pipe(Effect.andThen(get)),
  );
  return {
    get,
    refresh,
    // Only 2.x is treated as a sticky lastSuccess so in-place 1.x -> 2.x upgrades are picked up.
    lastSuccess: Cache.getSuccess(cache, undefined).pipe(
      Effect.map(Option.filter((probed) => probed.generation === 'v2')),
    ),
    record: (probed: ProbedOpenCode) => Cache.set(cache, undefined, probed),
  };
});
