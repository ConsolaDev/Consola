import type * as McpProviderSessions from '@consola/harness-core/server/McpProviderSessions';
import { ProviderSetupError, settingsSecretLiteral } from '@consola/harness-core';
import { ProviderDriverKind, RuntimeMode } from '@consola/conversation';
import { writeFileStringAtomically } from '@consola/harness-core/server/atomicWrite';
import * as HostProcess from '@consola/harness-core/server/HostProcess';
import { expandHomePath } from '@consola/harness-core/server/pathExpansion';
import { resolveSelfInvocation } from '@consola/harness-core/server/nodeRuntime';
import {
  NodeRuntimeUnavailableError,
  nodeRuntimeUnavailableMessage,
} from '@consola/harness-core/server/nodeRuntime';
import { tokenizeCliArgs } from '@consola/harness-core/shared/cliArgs';
import * as Digest from 'effect/crypto/Digest';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Equal from 'effect/Equal';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Option from 'effect/Option';
import * as FileSystem from 'effect/FileSystem';
import * as Path from 'effect/Path';
import * as Schema from 'effect/Schema';
import * as Scope from 'effect/Scope';
import * as Stream from 'effect/Stream';
import * as ChildProcess from 'effect/process/ChildProcess';
import * as ChildProcessSpawner from 'effect/process/ChildProcessSpawner';
import * as AcpErrors from '@consola/acp-protocol/errors';

import * as ProviderHost from '@consola/harness-core/server/ProviderHost';
import {
  isAntigravityTextGenerationAvailable,
  makeAntigravityTextGeneration,
} from './AntigravityTextGeneration.ts';
import { makeAntigravityAuth } from './AntigravityAuth.ts';
import type { AntigravityAuth } from './AntigravityAuth.ts';
import * as AntigravityInstallation from './AntigravityInstallation.ts';
import { brokenRuntimeError } from '@consola/harness-core/server/compatibility';
import * as AntigravityUsage from './AntigravityUsage.ts';
import {
  ANTIGRAVITY_CLI_SIGN_IN_REQUIRED_MESSAGE,
  antigravityAuthConfigIssue,
  antigravityAuthLabel,
  antigravityAuthUsesBrowser,
  buildAntigravityAcpSpawnInput,
  CLI_ANTIGRAVITY_APP_DATA_DIR,
  DEFAULT_ANTIGRAVITY_APP_DATA_DIR,
  isAntigravitySignInRequiredError,
  prepareAntigravityCliProfile,
  prepareAntigravityProfile,
  resolveAntigravityInstanceDirectories,
} from './antigravityAuthSupport.ts';
import type { AntigravityAuthConfig } from './antigravityAuthSupport.ts';
import {
  antigravityModelOptions,
  antigravityServesConsola,
  antigravitySessionMode,
  antigravityThinkingConfig,
  makeAntigravityAcpRuntime,
  OPEN_MODEL_ACCESS_RELEASE,
} from './AntigravityAcpSupport.ts';
import type { AntigravityAcpRuntimeInput } from './AntigravityAcpSupport.ts';
import type * as AcpSessionRuntime from '@consola/harness-acp/server/AcpSessionRuntime';
import type { ServerProviderDraft } from '@consola/harness-core/server/snapshotProbe';
import {
  removeAntigravitySessionFiles,
  retireAntigravityRuntimeTempDirs,
} from './AntigravitySessionFiles.ts';
import type * as IdAllocator from '@consola/harness-core/server/IdAllocator';
import * as ProviderContinuationRequests from '@consola/harness-core/server/ProviderContinuationRequests';
import { makeAntigravityAdapterV2 } from './AntigravityAdapterV2.ts';
import type { AntigravityAdapterV2RuntimeInput } from './AntigravityAdapterV2.ts';
import { makeAcpNativeLoggerFactory } from '@consola/harness-acp/server/nativeLogging';
import { ProviderDriverError } from '@consola/harness-core/server/errors';
import { AntigravityProbeIncompatibility, makeAntigravityProvider } from './AntigravityProvider.ts';
import * as ProviderEventLoggers from '@consola/harness-core/server/ProviderEventLoggers';
import * as ModelCatalog from '@consola/harness-core/server/ModelCatalog';
import { defaultProviderContinuationIdentity } from '@consola/harness-core/server/driver';
import type { ProviderDriver, ProviderInstance } from '@consola/harness-core/server/driver';
import { mergeProviderInstanceEnvironment } from '@consola/harness-core/server/instanceEnvironment';
import { withInstanceIdentity } from '@consola/harness-core/server/instanceIdentity';
import { discoverAntigravitySkills, resolveAntigravityUserHome } from './AntigravitySkills.ts';
import { AntigravitySettings } from '../settings.ts';

const DRIVER = ProviderDriverKind.make('antigravity');
const decodeSettings = Schema.decodeSync(AntigravitySettings);
const isNodeRuntimeUnavailableError = Schema.is(NodeRuntimeUnavailableError);
const isAcpRequestError = Schema.is(AcpErrors.AcpRequestError);
const isProviderSetupError = Schema.is(ProviderSetupError);
const isAcpErrorDetails = Schema.is(Schema.Struct({ details: Schema.String }));
const RememberedRuntimeModes = Schema.fromJsonString(
  Schema.Struct({ authMethod: Schema.String, modes: Schema.Array(RuntimeMode) }),
);
const decodeRememberedRuntimeModes = Schema.decodeUnknownOption(RememberedRuntimeModes);
const encodeRememberedRuntimeModes = Schema.encodeSync(RememberedRuntimeModes);
const REFRESH_FAILED =
  'Could not refresh Antigravity models. The previous model list is unchanged.';
const PYTHON_SOCKS_REQUIRED = 'python-socks is required to use a SOCKS proxy';

// Keep upstream diagnostics in cause; only recognized, fixed text reaches clients.
function refreshFailureDetail(cause: unknown) {
  return isAcpRequestError(cause) &&
    cause.operation === 'receive-response' &&
    isAcpErrorDetails(cause.data) &&
    cause.data.details.includes(PYTHON_SOCKS_REQUIRED)
    ? `${REFRESH_FAILED} Antigravity reported: ${PYTHON_SOCKS_REQUIRED}`
    : REFRESH_FAILED;
}

export type AntigravityDriverEnv =
  | AntigravityInstallation.AntigravityInstallation
  | ProviderHost.ProviderHost
  | ChildProcessSpawner.ChildProcessSpawner
  | Digest.Digest
  | SecureRandom.SecureRandom
  | FileSystem.FileSystem
  | IdAllocator.IdAllocatorV2
  | McpProviderSessions.McpProviderSessions
  | ModelCatalog.ModelCatalog
  | Path.Path
  | ProviderEventLoggers.ProviderEventLoggers;

export const AntigravityDriver: ProviderDriver<
  AntigravitySettings,
  AntigravityDriverEnv,
  AntigravityUsage.AntigravityUsage
> = {
  driverKind: DRIVER,
  metadata: { displayName: 'Antigravity', supportsMultipleInstances: true },
  configSchema: AntigravitySettings,
  defaultConfig: () => decodeSettings({}),
  usage: AntigravityUsage.antigravityUsageReader,
  create: Effect.fn('AntigravityDriver.create')(function* ({
    instanceId,
    displayName,
    accentColor,
    environment,
    enabled,
    config,
  }) {
    const digest = yield* Digest.Digest;
    const random = yield* SecureRandom.SecureRandom;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const host = yield* ProviderHost.ProviderHost;
    const selfInvocation = yield* resolveSelfInvocation();
    const installation = yield* AntigravityInstallation.AntigravityInstallation;
    const loggers = yield* ProviderEventLoggers.ProviderEventLoggers;
    const modelCatalog = yield* ModelCatalog.ModelCatalog;
    const currentCatalog = modelCatalog.current(DRIVER);
    const continuationRequests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const makeNativeLogger = yield* makeAcpNativeLoggerFactory();
    const settings = { ...config, enabled } satisfies AntigravitySettings;
    const useCliProfile = settings.useCliProfile === true;
    const appDataDir = useCliProfile
      ? CLI_ANTIGRAVITY_APP_DATA_DIR
      : DEFAULT_ANTIGRAVITY_APP_DATA_DIR;
    const resolveOptions: AntigravityInstallation.AntigravityResolveOptions | undefined =
      useCliProfile ? { allowAnyOverrideName: true, skipManaged: true } : undefined;
    const extraArgs = useCliProfile ? tokenizeCliArgs(settings.launchArgs) : undefined;
    const auth: AntigravityAuthConfig = {
      authMethod: settings.authMethod,
      // The instance registry has already read a referenced key from its secret provider.
      apiKey: settingsSecretLiteral(settings.apiKey),
      gcpProject: settings.gcpProject,
      gcpLocation: settings.gcpLocation,
    };
    const authConfigIssue = useCliProfile ? null : antigravityAuthConfigIssue(auth);
    const processEnvironment = yield* mergeProviderInstanceEnvironment(environment);
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const userHome = resolveAntigravityUserHome(
      yield* HostProcess.Platform,
      processEnvironment,
      homeDirectory,
    );
    const directories = yield* resolveAntigravityInstanceDirectories(
      host.paths.stateDir,
      instanceId,
    ).pipe(
      Effect.provideService(Digest.Digest, digest),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER,
            instanceId,
            detail: 'Could not resolve the Antigravity profile directory.',
            cause,
          }),
      ),
    );
    const configuredHome = expandHomePath(settings.homePath, homeDirectory).trim();
    const profileDirectory = useCliProfile
      ? configuredHome || processEnvironment.GEMINI_HOME?.trim() || path.join(userHome, '.gemini')
      : directories.profile;
    // Only a session reports whether agy offers Auto, so keep the last answer across restarts.
    // Keep Consola's own metadata inside `directories.profile`, never inside the person's `~/.gemini`.
    const runtimeModesPath = path.join(directories.profile, 't3-runtime-modes.json');
    const rememberedRuntimeModes = yield* fileSystem.readFileString(runtimeModesPath).pipe(
      Effect.map((contents) =>
        decodeRememberedRuntimeModes(contents).pipe(
          Option.filter((saved) => saved.authMethod === auth.authMethod),
          Option.map((saved) => saved.modes),
          Option.getOrUndefined,
        ),
      ),
      Effect.orElseSucceed(() => undefined),
    );
    const retiredTempDirs = useCliProfile
      ? [directories.runtimeTemp]
      : [directories.runtimeTemp, path.join(profileDirectory, 'antigravity-acp', 'tmp')];
    for (const directory of retiredTempDirs) {
      const removeRetired = yield* retireAntigravityRuntimeTempDirs(directory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      yield* Effect.forkScoped(removeRetired);
    }
    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: DRIVER,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: DRIVER,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });
    const classifyModels = (draft: ServerProviderDraft) =>
      currentCatalog.pipe(
        Effect.map((catalog) => stampIdentity(ModelCatalog.applyModelCatalog(draft, catalog))),
      );

    const prepareSpawn = Effect.fn('AntigravityDriver.prepareSpawn')(function* (
      cwd: string,
      baseEnv: NodeJS.ProcessEnv,
    ): Effect.fn.Return<
      {
        readonly executable: AntigravityInstallation.AntigravityExecutable;
        readonly spawn: AcpSessionRuntime.AcpSpawnInput;
      },
      AcpErrors.AcpError | ProviderSetupError,
      Scope.Scope
    > {
      if (authConfigIssue !== null) {
        return yield* new ProviderSetupError({
          instanceId,
          operation: 'configure',
          detail: authConfigIssue,
        });
      }
      // Thread variables affect the child environment, while health and startup select the same provider executable.
      const executable = yield* installation
        .acquire(settings.binaryPath, processEnvironment, resolveOptions)
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderSetupError({
                instanceId,
                operation: 'resolve',
                detail: cause.detail,
                cause,
              }),
          ),
        );
      const profile = yield* (
        useCliProfile
          ? prepareAntigravityCliProfile({
              profileDirectory,
              baseEnv: processEnvironment,
              tempDirectory: directories.runtimeTemp,
              appDataDir,
            })
          : prepareAntigravityProfile({
              profileDirectory,
              baseEnv: processEnvironment,
              auth,
              userHome,
              tempDirectory: directories.runtimeTemp,
            })
      ).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.mapError((cause) =>
          isNodeRuntimeUnavailableError(cause.cause)
            ? new ProviderSetupError({
                instanceId,
                operation: 'start',
                detail: nodeRuntimeUnavailableMessage('Antigravity sign-in'),
                cause,
              })
            : cause,
        ),
      );
      // Use one directory per process; shared cleanup could delete files another session still reads.
      // Remove after the child dies, best-effort on Windows where handles may outlive the kill;
      // the next driver start sweeps leftovers.
      const runtimeTempDirectory = yield* Effect.acquireRelease(
        fileSystem.makeTempDirectory({ directory: profile.tempDirectory, prefix: 'run-' }).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderSetupError({
                instanceId,
                operation: 'start',
                detail: 'Could not create an Antigravity runtime temp directory.',
                cause,
              }),
          ),
        ),
        (directory) =>
          fileSystem
            .remove(directory, { recursive: true, force: true })
            .pipe(
              Effect.catch(() =>
                Effect.logWarning('Could not remove an Antigravity runtime temp directory.'),
              ),
            ),
      );
      const spawnInput: Parameters<typeof buildAntigravityAcpSpawnInput>[0] = {
        installation: executable,
        profile,
        cwd,
        baseEnv,
        auth,
        runtimeTempDirectory,
      };
      if (extraArgs && extraArgs.length > 0) {
        return {
          executable,
          spawn: buildAntigravityAcpSpawnInput({ ...spawnInput, extraArgs }),
        };
      }
      return {
        executable,
        spawn: buildAntigravityAcpSpawnInput(spawnInput),
      };
    });

    const runtimeIncompatibility = Effect.fn('AntigravityDriver.runtimeIncompatibility')(function* (
      executable: AntigravityInstallation.AntigravityExecutable,
      version: string | null | undefined,
    ) {
      if (!version) return;
      const advisory = yield* installation.compatibility(version);
      const action =
        executable.source === 'managed'
          ? 'Update it in Antigravity setup'
          : `Update the Antigravity executable at ${executable.executablePath}`;
      const refused = brokenRuntimeError({
        instanceId,
        name: 'Antigravity',
        version,
        advisory,
        action,
      });
      if (refused) return refused;
      if (!antigravityServesConsola(version)) {
        return new ProviderSetupError({
          instanceId,
          operation: 'runtime',
          detail: `Antigravity ${version} only serves allowlisted editors, not Consola. ${action} to ${OPEN_MODEL_ACCESS_RELEASE.join('.')} or newer, then retry.`,
        });
      }
    });

    const externalExecutableIdentity = Effect.fn('AntigravityDriver.externalExecutableIdentity')(
      function* (executablePath: string) {
        const target = yield* fileSystem.realPath(executablePath);
        const info = yield* fileSystem.stat(target);
        return {
          executablePath,
          target,
          device: info.dev,
          inode: info.ino.valueOrUndefined,
          size: info.size,
          modifiedAt: info.mtime.valueOrUndefined?.getTime(),
        };
      },
      Effect.orElseSucceed(() => undefined),
    );
    let nextExternalAttempt = 0;
    let completedExternalAttempt = 0;
    type ExternalExecutableIdentity = NonNullable<
      Effect.Success<ReturnType<typeof externalExecutableIdentity>>
    >;
    let rejectedExternalRuntime:
      | { readonly identity: ExternalExecutableIdentity; readonly version: string }
      | undefined;

    const makeRuntime = Effect.fn('AntigravityDriver.makeRuntime')(function* (
      input: AntigravityAdapterV2RuntimeInput,
    ): Effect.fn.Return<
      AcpSessionRuntime.AcpSessionRuntime['Service'],
      AcpErrors.AcpError | ProviderSetupError,
      Scope.Scope
    > {
      // `buildAntigravityAcpSpawnInput` sets `extendEnv: false`, so thread variables only reach the
      // agent's shell through `baseEnv`.
      const { processEnvironment: threadEnvironment, ...runtimeInput } = input;
      const { executable, spawn } = yield* prepareSpawn(
        runtimeInput.cwd,
        threadEnvironment === undefined
          ? processEnvironment
          : { ...processEnvironment, ...threadEnvironment },
      );
      const acpInput: AntigravityAcpRuntimeInput = useCliProfile
        ? {
            ...runtimeInput,
            authMethod: auth.authMethod,
            authenticateEagerly: false,
            authenticateOnAuthRequired: false,
            signInRequiredMessage: ANTIGRAVITY_CLI_SIGN_IN_REQUIRED_MESSAGE,
            childProcessSpawner: spawner,
            spawn,
          }
        : {
            ...runtimeInput,
            authMethod: auth.authMethod,
            childProcessSpawner: spawner,
            spawn,
          };
      const runtime = yield* makeAntigravityAcpRuntime(acpInput).pipe(
        Effect.provideService(SecureRandom.SecureRandom, random),
      );
      const startCompatible = Effect.fn('AntigravityDriver.startCompatible')(function* () {
        // A launcher can select a different runtime based on the thread's environment.
        const observeVersion = executable.version === null && threadEnvironment === undefined;
        const attempt = observeVersion ? ++nextExternalAttempt : 0;
        const identity = observeVersion
          ? yield* externalExecutableIdentity(executable.executablePath)
          : undefined;
        const version = (yield* runtime.initialize()).agentInfo?.version;
        const refused = yield* runtimeIncompatibility(executable, version);
        // An unversioned or late handshake cannot supersede a known version.
        if (version && identity && attempt > completedExternalAttempt) {
          completedExternalAttempt = attempt;
          rejectedExternalRuntime = refused ? { identity, version } : undefined;
        }
        if (refused) {
          return yield* new AcpErrors.AcpTransportError({ detail: refused.detail, cause: refused });
        }
        return yield* runtime.start();
      });
      return {
        ...runtime,
        setMode: (modeId: string) =>
          runtime.getModeState.pipe(
            Effect.flatMap((modeState) =>
              runtime.setMode(antigravitySessionMode(modeId, modeState)),
            ),
          ),
        start: () =>
          startCompatible().pipe(
            Effect.tapError(
              (cause): Effect.Effect<void> =>
                runtimeInput.onAuthorizationUrl === undefined &&
                isAntigravitySignInRequiredError(cause)
                  ? provider.onAuthRequired
                  : Effect.void,
            ),
          ),
      };
    });

    const makeDisposableRuntime = Effect.fn('AntigravityDriver.makeDisposableRuntime')(function* (
      input: Pick<AntigravityAcpRuntimeInput, 'onAuthorizationUrl'>,
    ) {
      const cwd = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: 'consola-antigravity-setup-' })
        .pipe(
          Effect.mapError(
            () =>
              new ProviderSetupError({
                instanceId,
                operation: 'start',
                detail: 'Could not create an Antigravity setup workspace.',
              }),
          ),
        );
      let sessionId: string | undefined;
      yield* Effect.addFinalizer(() =>
        removeAntigravitySessionFiles({
          profileDirectory,
          appDataDir,
          sessionId,
          cwd,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
        ),
      );
      const runtime = yield* makeRuntime({
        cwd,
        mcpServers: [],
        ...(input.onAuthorizationUrl ? { onAuthorizationUrl: input.onAuthorizationUrl } : {}),
      });
      return {
        ...runtime,
        start: () =>
          runtime.start().pipe(
            Effect.tap((started) =>
              Effect.sync(() => {
                sessionId = started.sessionId;
              }),
            ),
          ),
      };
    });

    // The agy CLI ignores T3's browser helper during ACP `authenticate`, so Google sign-in runs its
    // remote-friendly `--login`, which stores the sign-in where the ACP process reads it.
    const codeLogin = Effect.fn('AntigravityDriver.codeLogin')(function* (input: {
      readonly onAuthorizationUrl: (url: string) => Effect.Effect<void, AcpErrors.AcpError>;
    }) {
      if (auth.authMethod !== 'oauth-personal') return undefined;
      const cwd = yield* fileSystem
        .makeTempDirectoryScoped({ prefix: 'consola-antigravity-login-' })
        .pipe(
          Effect.mapError(
            () =>
              new ProviderSetupError({
                instanceId,
                operation: 'start',
                detail: 'Could not create an Antigravity setup workspace.',
              }),
          ),
        );
      const { spawn } = yield* prepareSpawn(cwd, processEnvironment);
      const failed = (detail: string, cause?: unknown) =>
        new ProviderSetupError({ instanceId, operation: 'start', detail, cause });
      // Without a display it prints the link only, instead of opening a browser on this machine.
      const { DISPLAY: _display, WAYLAND_DISPLAY: _wayland, ...env } = spawn.env ?? {};
      const child = yield* spawner
        .spawn(
          ChildProcess.make(spawn.command, [...spawn.args, '--login'], {
            cwd,
            env,
            extendEnv: false,
            shell: false,
          }),
        )
        .pipe(Effect.mapError((cause) => failed('Could not start Antigravity sign-in.', cause)));
      const code = yield* Deferred.make<string>();
      yield* Stream.fromEffect(Deferred.await(code)).pipe(
        Stream.map((response) => `${response}\n`),
        Stream.encodeText,
        Stream.run(child.stdin),
        Effect.ignore,
        Effect.forkScoped,
      );
      const output = yield* child.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.map((line) => line.trim()),
        Stream.runForEach((line) =>
          line.startsWith('https://accounts.google.com/')
            ? input.onAuthorizationUrl(line)
            : Effect.void,
        ),
        Effect.forkScoped,
      );
      yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkScoped);
      return {
        submit: (response: string) => Deferred.succeed(code, response).pipe(Effect.asVoid),
        completed: Effect.gen(function* () {
          // Stdout closes when the process exits, or this fails first on an unusable link.
          yield* Fiber.join(output).pipe(
            Effect.mapError((cause) =>
              failed('Antigravity returned an invalid Google sign-in link.', cause),
            ),
          );
          const exitCode = yield* child.exitCode.pipe(
            Effect.mapError((cause) => failed('Antigravity sign-in stopped unexpectedly.', cause)),
          );
          if (Number(exitCode) !== 0) {
            return yield* failed(
              'Antigravity could not finish Google sign-in. Start sign-in again.',
            );
          }
        }),
      };
    });

    const publishCatalog = Effect.fn('AntigravityDriver.publishCatalog')(function* (
      started: AcpSessionRuntime.AcpSessionRuntimeStartResult,
      runtime: Pick<
        AcpSessionRuntime.AcpSessionRuntime['Service'],
        'getEvents' | 'drainEvents' | 'setModel'
      >,
    ) {
      yield* provider.onSessionStarted(started);
      yield* authFlow.onSignedInElsewhere;
      yield* Stream.runForEach(runtime.getEvents(), (event) => {
        if (event._tag === 'EventStreamBarrier') {
          return Deferred.succeed(event.acknowledge, undefined).pipe(Effect.asVoid);
        }
        if (event._tag === 'ConfigOptionsUpdated') {
          return provider.onConfigOptionsUpdated(event.configOptions, { fromCatalogProbe: true });
        }
        return event._tag === 'AvailableCommandsUpdated'
          ? provider.onAvailableCommands(event.availableCommands)
          : Effect.void;
      }).pipe(Effect.forkScoped);
      // Thinking levels differ per model and are reported only for the selected one.
      const configOptions = started.sessionSetupResult.configOptions ?? [];
      const current = configOptions.find((option) => option.id === 'model')?.currentValue;
      if (antigravityThinkingConfig(configOptions) !== undefined && typeof current === 'string') {
        for (const model of [...antigravityModelOptions(configOptions), { value: current }]) {
          yield* runtime.setModel(model.value).pipe(Effect.ignore);
        }
      }
      yield* runtime.drainEvents;
    }, Effect.scoped);

    const authFlow: AntigravityAuth = yield* makeAntigravityAuth({
      instanceId,
      makeRuntime: makeDisposableRuntime,
      onAuthenticated: publishCatalog,
      onSignedOut: Effect.suspend(() => provider.onSignedOut),
      usesBrowser: antigravityAuthUsesBrowser(auth.authMethod),
      codeLogin,
    });

    // The probe must not spawn. The agent is a PyInstaller one-file bundle
    // that unpacks about 1 GB per launch, and the health check runs every
    // minute.
    const probe = Effect.gen(function* () {
      yield* modelCatalog.refreshInBackground;
      if (authConfigIssue !== null) {
        return yield* new ProviderSetupError({
          instanceId,
          operation: 'configure',
          detail: authConfigIssue,
        });
      }
      const executable = yield* installation
        .resolve(settings.binaryPath, processEnvironment, resolveOptions)
        .pipe(
          Effect.mapError(
            (cause) =>
              new ProviderSetupError({
                instanceId,
                operation: 'resolve',
                detail: cause.detail,
                cause,
              }),
          ),
        );
      const previousRejection = rejectedExternalRuntime;
      const identity =
        executable.version === null && previousRejection
          ? yield* externalExecutableIdentity(executable.executablePath)
          : undefined;
      const rememberedVersion =
        rejectedExternalRuntime && Equal.equals(rejectedExternalRuntime.identity, identity)
          ? rejectedExternalRuntime.version
          : undefined;
      const invalidatedVersion =
        previousRejection &&
        previousRejection === rejectedExternalRuntime &&
        identity &&
        rememberedVersion === undefined
          ? previousRejection.version
          : undefined;
      if (invalidatedVersion !== undefined || executable.version !== null) {
        rejectedExternalRuntime = undefined;
      }
      const version = executable.version ?? rememberedVersion;
      if (version) {
        const refused = yield* runtimeIncompatibility(executable, version);
        if (refused) {
          return yield* new AntigravityProbeIncompatibility({ version, detail: refused.detail });
        }
      }
      return {
        protocolVersion: 1,
        ...(invalidatedVersion === undefined ? {} : { invalidatedVersion }),
        agentCapabilities: {
          loadSession: true,
          promptCapabilities: { image: true, audio: true, embeddedContext: true },
          sessionCapabilities: { list: {}, resume: {} },
        },
        authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }],
        agentInfo: {
          name: 'antigravity-acp',
          title: 'Google Antigravity',
          version: version ?? 'unknown',
        },
      };
    });

    const baseProviderOptions: Parameters<typeof makeAntigravityProvider>[1] = {
      environment: processEnvironment,
      stampIdentity: classifyModels,
      probe,
      auth: { type: auth.authMethod, label: antigravityAuthLabel(auth.authMethod) },
      rememberRuntimeModes: (modes) =>
        writeFileStringAtomically({
          filePath: runtimeModesPath,
          contents: encodeRememberedRuntimeModes({ authMethod: auth.authMethod, modes }),
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.catch(() => Effect.logWarning('Could not save Antigravity permission modes.')),
        ),
      supportsTextGeneration: isAntigravityTextGenerationAvailable(profileDirectory).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.orElseSucceed(() => false),
      ),
    };
    const providerOptions: Parameters<typeof makeAntigravityProvider>[1] = {
      ...baseProviderOptions,
      ...(rememberedRuntimeModes !== undefined ? { rememberedRuntimeModes } : {}),
    };
    const provider = yield* makeAntigravityProvider(
      settings,
      useCliProfile
        ? { ...providerOptions, signInMessage: ANTIGRAVITY_CLI_SIGN_IN_REQUIRED_MESSAGE }
        : providerOptions,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER,
            instanceId,
            detail: 'Could not prepare the Antigravity provider status.',
            cause,
          }),
      ),
    );
    const defaultModel = currentCatalog.pipe(Effect.map((catalog) => catalog?.defaultChatModel));
    const orchestrationAdapter = yield* makeAntigravityAdapterV2({
      instanceId,
      selfInvocation,
      makeRuntime,
      withProcess: authFlow.withProcess,
      defaultModel,
      supportsNativeGoals: provider.snapshot.getSnapshot.pipe(
        Effect.map(
          (snapshot) => snapshot.slashCommands?.some((command) => command.name === 'goal') === true,
        ),
      ),
      profileDirectory,
      appDataDir,
      onSessionStarted: (started, cwd, session) =>
        provider
          .onSessionStarted(started, cwd, session)
          .pipe(Effect.andThen(authFlow.onSignedInElsewhere)),
      onSessionEvent: (event, cwd) => {
        if (event._tag === 'ConfigOptionsUpdated') {
          return provider.onConfigOptionsUpdated(event.configOptions);
        }
        return event._tag === 'AvailableCommandsUpdated'
          ? provider.onAvailableCommands(event.availableCommands, cwd)
          : Effect.void;
      },
      continuationRequests,
      nativeLogging: (threadId) =>
        makeNativeLogger({
          nativeEventLogger: loggers.native,
          provider: DRIVER,
          threadId,
        }),
    });
    const textGeneration = yield* makeAntigravityTextGeneration({
      profileDirectory,
      appDataDir,
      defaultModel,
      withProcess: authFlow.withProcess,
      makeRuntime: (cwd) =>
        makeRuntime({
          cwd,
          mcpServers: [],
        }),
    });

    const refreshModels = Effect.fn('AntigravityDriver.refreshModels')(
      function* () {
        const processScope = yield* Scope.make();
        yield* Effect.addFinalizer((exit) => Scope.close(processScope, exit));
        yield* authFlow
          .withProcess(
            Scope.close(processScope, Exit.void),
            Effect.gen(function* () {
              const runtime = yield* makeDisposableRuntime({});
              const started = yield* runtime.start();
              yield* publishCatalog(started, runtime);
            }),
          )
          .pipe(Effect.provideService(Scope.Scope, processScope));
      },
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: '90 seconds',
        orElse: () =>
          Effect.fail(
            new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: 'Antigravity model refresh timed out. Try again or check Google sign-in.',
            }),
          ),
      }),
      Effect.tapError((cause) =>
        isAntigravitySignInRequiredError(cause) ? provider.onAuthRequired : Effect.void,
      ),
      Effect.mapError((cause) =>
        cause._tag === 'ProviderDriverError'
          ? cause
          : new ProviderDriverError({
              driver: DRIVER,
              instanceId,
              detail: isAntigravitySignInRequiredError(cause)
                ? useCliProfile
                  ? ANTIGRAVITY_CLI_SIGN_IN_REQUIRED_MESSAGE
                  : 'Sign in to Antigravity in provider settings before refreshing models.'
                : cause._tag === 'ProviderSetupError' &&
                    (cause.operation === 'configure' ||
                      cause.operation === 'resolve' ||
                      cause.operation === 'start')
                  ? cause.detail
                  : cause._tag === 'AcpTransportError' &&
                      isProviderSetupError(cause.cause) &&
                      cause.cause.operation === 'runtime'
                    ? cause.cause.detail
                    : refreshFailureDetail(cause),
              cause,
            }),
      ),
    );

    // In CLI-profile mode, populate models, thinking levels, runtime modes, and native commands
    // once from the person's existing `agy` login so the model picker and mode switcher are live
    // before the first turn. Failure (e.g. signed out or missing binary) is non-fatal.
    if (enabled && useCliProfile) {
      yield* (host.awaitServerReady ?? Effect.void).pipe(
        Effect.andThen(refreshModels()),
        Effect.catch((cause) =>
          Effect.logDebug('Initial Antigravity model refresh skipped.', { detail: cause.detail }),
        ),
        Effect.forkScoped,
      );
    }

    return {
      instanceId,
      driverKind: DRIVER,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot: provider.snapshot,
      snapshotForCwd: (cwd) =>
        !enabled
          ? provider.snapshot.getSnapshot
          : discoverAntigravitySkills({ cwd, userHome, profileDirectory }).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
              Effect.flatMap((skills) => provider.snapshotForCwd(cwd, skills)),
              Effect.mapError(
                (cause) =>
                  new ProviderDriverError({
                    driver: DRIVER,
                    instanceId,
                    detail: 'Could not read Antigravity workspace skills.',
                    cause,
                  }),
              ),
            ),
      orchestrationAdapter,
      textGeneration,
      auth: authFlow.controller,
      refreshModels,
    } satisfies ProviderInstance;
  }),
};
