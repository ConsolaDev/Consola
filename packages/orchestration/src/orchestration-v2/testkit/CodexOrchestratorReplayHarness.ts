// The orchestration's replay of Codex: Codex's adapter over a replayed app-server, from
// `@consola/harness-codex/testing`, registered as the run's only adapter, on Codex's replay host
// with this server's MCP app save (`McpAppSnapshot`), as `ClaudeOrchestratorReplayHarness.ts`
// does for Claude. The harness names no orchestration, so its replay harness is assembled here,
// where the replay scenarios run.
import type * as CodexReplay from '@consola/codex-protocol/replay';
import {
  CODEX_DRIVER_KIND,
  decodeCodexReplayTranscript,
  makeReplayDriver,
  makeReplayProviderHost,
  replayAdapter,
} from '@consola/harness-codex/testing';
import type { CodexOrchestratorReplayHarnessError } from '@consola/harness-codex/testing';
import * as ProviderHost from '@consola/harness-core/server/ProviderHost';
import type { ProviderReplayGate } from '@consola/harness-testing/replayGate';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';

import { snapshotMcpApp } from '../../mcpApps/McpAppSnapshot.ts';
import * as ProviderAdapterRegistry from '../ProviderAdapterRegistry.ts';
import type { OrchestratorV2ProviderReplayHarness } from './ProviderReplayHarness.ts';

/** A replay's host: Codex's replay host, saving an MCP app's document as this server does. */
const layerReplayProviderHost = Layer.effect(
  ProviderHost.ProviderHost,
  Effect.gen(function* () {
    const host = yield* makeReplayProviderHost;
    const fileSystem = yield* FileSystem.FileSystem;
    const { attachmentsDir } = host.paths;
    return ProviderHost.ProviderHost.of({
      ...host,
      snapshotMcpApp: (input) =>
        snapshotMcpApp({ attachmentsDir, ...input }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
        ),
    });
  }),
);

/** The registry of a replay: Codex's adapter over `transcript` alone. */
export function layer(input: {
  readonly transcript: CodexReplay.CodexAppServerReplayTranscript;
  readonly driver?: CodexReplay.CodexAppServerReplayDriver;
}) {
  return ProviderAdapterRegistry.layerFromAdaptersEffect(
    replayAdapter({ ...input, host: layerReplayProviderHost }).pipe(
      Effect.map((adapter) => [adapter]),
    ),
  );
}

export const CodexOrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  CodexReplay.CodexAppServerReplayTranscript,
  CodexOrchestratorReplayHarnessError
> = {
  driver: CODEX_DRIVER_KIND,
  decodeTranscript: decodeCodexReplayTranscript,
  makeProviderAdapterRegistryLayer: (
    transcript,
    options: { readonly replayGate?: ProviderReplayGate } = {},
  ) =>
    Layer.effectContext(
      Effect.gen(function* () {
        const driver = yield* makeReplayDriver(transcript, options.replayGate);
        return yield* Layer.build(layer({ transcript, driver }));
      }),
    ),
};
