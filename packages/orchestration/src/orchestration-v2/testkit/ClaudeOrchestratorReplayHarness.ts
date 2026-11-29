// Consola's file (vendor/t3code/UPSTREAM.md, "Forked out of this folder", harness-claude): the
// orchestration's replay harness for Claude. Claude's own half, the transcript and the adapter
// that plays it, is `@consola/harness-claude/testing`'s (`ClaudeReplayHarness`); this puts that
// adapter in a provider registry the orchestrator runs, on a host with this server's attachment
// store, as t3's `ClaudeAdapterV2.testkit.ts` did before Claude left the server.
import { ClaudeReplayHarness } from '@consola/harness-claude/testing';
import type {
  ClaudeAgentSdkReplayTranscript,
  ClaudeReplayHarnessError,
} from '@consola/harness-claude/testing';
import * as ProviderHost from '@consola/harness-core/server/ProviderHost';
import * as TestProviderHost from '@consola/harness-testing/TestProviderHost';
import * as NodeServices from '@effect/platform-node/NodeServices';
import * as Effect from 'effect/Effect';
import * as FileSystem from 'effect/FileSystem';
import * as Layer from 'effect/Layer';

import { resolveAttachmentPath } from '../../attachmentStore.ts';
import { snapshotMcpApp } from '../../mcpApps/McpAppSnapshot.ts';
import * as ProviderAdapterRegistry from '../ProviderAdapterRegistry.ts';
import type { OrchestratorV2ProviderReplayHarness } from './ProviderReplayHarness.ts';

/** A replay's host: harness-testing's, with this server's attachment layout and MCP app save. */
const layerReplayProviderHost = Layer.effect(
  ProviderHost.ProviderHost,
  Effect.gen(function* () {
    const host = yield* ProviderHost.ProviderHost;
    const fileSystem = yield* FileSystem.FileSystem;
    const { attachmentsDir } = host.paths;
    return ProviderHost.ProviderHost.of({
      ...host,
      resolveAttachmentPath: (attachment) => resolveAttachmentPath({ attachmentsDir, attachment }),
      snapshotMcpApp: (input) =>
        snapshotMcpApp({ attachmentsDir, ...input }).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
        ),
    });
  }),
).pipe(Layer.provide(TestProviderHost.layer()), Layer.provide(NodeServices.layer));

export const ClaudeOrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  ClaudeAgentSdkReplayTranscript,
  ClaudeReplayHarnessError
> = {
  driver: ClaudeReplayHarness.driver,
  decodeTranscript: ClaudeReplayHarness.decodeTranscript,
  makeProviderAdapterRegistryLayer: (transcript, options) =>
    ProviderAdapterRegistry.layerFromAdaptersEffect(
      ClaudeReplayHarness.makeAdapter(transcript, options).pipe(Effect.map((adapter) => [adapter])),
    ).pipe(Layer.provide(layerReplayProviderHost)),
};
