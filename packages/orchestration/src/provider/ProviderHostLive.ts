import * as ProviderHost from '@consola/harness-core/server/ProviderHost';
import * as ProviderCredentialStore from '@consola/harness-core/server/ProviderCredentialStore';
import { ProviderCredentialError } from '@consola/harness-core/server/errors';
import { appendGeneratedImageEmbeds } from '../shared/generatedImageMarkdown.ts';
import * as Digest from 'effect/crypto/Digest';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';
import * as Option from 'effect/Option';

import { resolveAttachmentPath, resolveAttachmentPathById } from '../attachmentStore.ts';
import * as ServerSecretStore from '../auth/ServerSecretStore.ts';
import * as BackgroundPolicy from '../background/BackgroundPolicy.ts';
import * as ServerConfig from '../config.ts';
import { snapshotMcpApp } from '../mcpApps/McpAppSnapshot.ts';
import * as PortScanner from '../preview/PortScanner.ts';
import * as ServerLifecycleEvents from '../serverLifecycleEvents.ts';
import * as ServerSettings from '../serverSettings.ts';
import { NativeTelemetryClient } from '../resourceTelemetry/NativeTelemetryClient.ts';
import { resolveLocalOrigin } from '../startupAccess.ts';
import * as DocumentText from './DocumentText.ts';
import * as ModelManifest from './ModelManifest.ts';

const make = Effect.fn('ProviderHostLive.make')(function* (options: {
  readonly clientId?: string | undefined;
}) {
  const config = yield* ServerConfig.ServerConfig;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const digest = yield* Digest.Digest;
  const fileSystem = yield* FileSystem.FileSystem;
  // Optional so standalone provider layers in tests probe at once.
  const lifecycleEvents = yield* Effect.serviceOption(ServerLifecycleEvents.ServerLifecycleEvents);
  // Optional so hosts built without the preview layer still construct.
  const portDiscovery = yield* Effect.serviceOption(PortScanner.PortDiscovery);
  // Optional like the services above: without the desktop's monitor, harnesses read `ps`.
  const nativeTelemetry = yield* Effect.serviceOption(NativeTelemetryClient);
  // Optional like the services above; without it the bundled policy still applies.
  const manifest = yield* Effect.serviceOption(ModelManifest.ModelManifest);
  const currentManifest = Option.match(manifest, {
    onNone: () => Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
    onSome: (service) => service.current,
  });
  return ProviderHost.ProviderHost.of({
    compatibility: Effect.fn('ProviderHost.compatibility')(function* (driver, version) {
      return ModelManifest.providerCompatibility(yield* currentManifest, driver, version);
    }),
    paths: {
      cwd: config.cwd,
      baseDir: config.baseDir,
      stateDir: config.stateDir,
      providerStatusCacheDir: config.providerStatusCacheDir,
      attachmentsDir: config.attachmentsDir,
    },
    settings: {
      get: serverSettings.getSettings,
      withSnapshot: serverSettings.withSettingsSnapshot,
      changes: serverSettings.streamChanges,
      subscribe: serverSettings.subscribeChanges,
    },
    shouldRunBackgroundWork: backgroundPolicy.shouldRunScopeWork,
    ...Option.match(lifecycleEvents, {
      onNone: () => ({}),
      onSome: (events) => ({ awaitServerReady: events.awaitReady }),
    }),
    ...Option.match(portDiscovery, {
      onNone: () => ({}),
      onSome: (discovery) => ({
        trackAgent: discovery.trackAgent,
        watchAgentCommandStops: discovery.watchAgentCommandStops,
        traceAgentCommands: discovery.traceAgentCommands,
      }),
    }),
    resolveAttachmentPath: (attachment) =>
      resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment }),
    // McpAppSnapshot owns the save's span.
    snapshotMcpApp: Effect.fnUntraced(
      function* (input) {
        return yield* snapshotMcpApp({ attachmentsDir: config.attachmentsDir, ...input });
      },
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    ),
    ...Option.match(nativeTelemetry, {
      onNone: () => ({}),
      onSome: (monitor) =>
        monitor.processIdentities === undefined
          ? {}
          : { processIdentities: monitor.processIdentities },
    }),
    // DocumentText owns the path-resolution span.
    resolveExtractedTextPath: Effect.fnUntraced(
      function* (path) {
        return yield* DocumentText.resolveExtractedTextPath(path);
      },
      Effect.provideService(FileSystem.FileSystem, fileSystem),
    ),
    // A saved MCP app is an attachment of its thread's; nothing there is nothing to remove.
    discardMcpApp: Effect.fn('ProviderHost.discardMcpApp')(function* (attachmentId) {
      const filePath = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId,
      });
      if (filePath === null) return;
      yield* fileSystem.remove(filePath, { force: true }).pipe(Effect.ignore);
    }),
    // The chat's Markdown pipeline decides which saved images a reply already shows.
    appendGeneratedImageEmbeds,
    webAppUrl: config.devUrl?.href ?? resolveLocalOrigin(config.host, config.port),
    clientId: options.clientId,
    credentials: Effect.fn('ProviderHost.credentials')((namespace, bindingId) => {
      return ProviderCredentialStore.make(namespace, bindingId).pipe(
        Effect.map((store) => ({
          binding: store.binding,
          get: store.get.pipe(
            Effect.mapError((cause) => new ProviderCredentialError({ operation: 'get', cause })),
          ),
          set: (credentials: Uint8Array) =>
            store
              .set(credentials)
              .pipe(
                Effect.mapError(
                  (cause) => new ProviderCredentialError({ operation: 'set', cause }),
                ),
              ),
          remove: store.remove.pipe(
            Effect.mapError((cause) => new ProviderCredentialError({ operation: 'remove', cause })),
          ),
        })),
        Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
        Effect.provideService(Digest.Digest, digest),
      );
    }),
  });
});

/** The server's provider host; `clientId` names the app its agent CLIs say runs them. */
export const layer = (options: { readonly clientId?: string | undefined } = {}) =>
  Layer.effect(ProviderHost.ProviderHost, make(options));
