// The orchestration's replay of Codex: Codex's adapter over a replayed app-server, from
// `@consola/harness-codex/testing`, registered as the run's only adapter. The harness names no
// orchestration, so its replay harness is assembled here, where the replay scenarios run.
import type * as CodexReplay from "@consola/codex-protocol/replay";
import { CodexAdapterV2 } from "@consola/harness-codex/server";
import {
  type CodexOrchestratorReplayHarnessError,
  decodeCodexReplayTranscript,
  makeReplayDriver,
  replayAdapter,
} from "@consola/harness-codex/testing";
import type { ProviderReplayGate } from "@consola/harness-testing/replayGate";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import type { OrchestratorV2ProviderReplayHarness } from "./ProviderReplayHarness.ts";

/** The registry of a replay: Codex's adapter over `transcript` alone. */
export function layer(input: {
  readonly transcript: CodexReplay.CodexAppServerReplayTranscript;
  readonly driver?: CodexReplay.CodexAppServerReplayDriver;
}) {
  return ProviderAdapterRegistry.layerFromAdaptersEffect(
    replayAdapter(input).pipe(Effect.map((adapter) => [adapter])),
  );
}

export const CodexOrchestratorReplayHarness: OrchestratorV2ProviderReplayHarness<
  CodexReplay.CodexAppServerReplayTranscript,
  CodexOrchestratorReplayHarnessError
> = {
  driver: CodexAdapterV2.CODEX_DRIVER_KIND,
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
