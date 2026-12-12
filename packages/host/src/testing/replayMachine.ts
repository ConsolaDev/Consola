// @effect-diagnostics nodeBuiltinImport:off - A test's program: it reads its own arguments.
/**
 * The machine host's command over a replay, which a test starts with node:
 *
 *   node src/testing/replayMachine.ts <fixture[:part] | none> <runtime mode | default> --state-dir <dir> [--socket <path>] [--worktrees-dir <dir>]
 *
 * As `machine/bin.ts` runs it, but every harness instance's Claude driver replays the fixture's
 * recording (`replayClaudeDriverPerInstance`) in place of a CLI's turns, and its threads open in
 * the mode the fixture was recorded in. Each instance is still made from its harness record, so its
 * probes run its own binary with its own config folder. `<fixture>:<n>` replays only the recording's
 * `n`th CLI process (`transcriptPart`), for a host stopped and started again between two turns.
 * `none` runs the production composition and
 * mode (`machine/bin.ts` `main`'s), for a start that only reads the record back: a replay whose
 * recording is left unplayed fails as it stops. With `CONSOLA_TEST_OUTBOUND_FILE=<file>`, every
 * frame an instance's adapter sends the SDK is appended to that file as a JSON line, so a test
 * reads the prompt a harness built (an image block read from the stored file) even when it is
 * not the recording's. With `CONSOLA_TEST_REPLAY_PACE_MS=<n>`, each recorded frame waits n ms
 * before it is emitted (`pacedTranscript`), so a turn streams for a while. With
 * `CONSOLA_TEST_MCP_APP=<file>`, every instance's CLI answers its MCP connection for the stand-in
 * server that file holds (`mcpAppReplay.ts`), as `replaySession.ts`' does, so a tool of that
 * server that names a `ui://` document is drawn as an app; the MCP app fixture
 * (`MCP_APP_REPLAY_FIXTURE`) with no file replays `replayScrapeApp()`. With
 * `CONSOLA_TEST_TOOL_CALLS=<file>`, Claude makes the tool calls that file holds before it answers
 * (`toolCallReplay.ts`). With `CONSOLA_TEST_CLAUDE_TMPDIR=<dir>`, that is Claude's temporary
 * folder, where the test writes what Claude's commands print.
 */
import { appendFileSync } from 'node:fs';
import { RuntimeMode } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { machineCommand, runMachineProcess } from '../machine/bin.ts';
import {
  makeMachineSessions,
  makeMachineSessionsForTests,
} from '../machine/runtime/machineSessions.ts';
import { layerComposition, layerCompositionForTests } from '../runtime/orchestration.ts';
import {
  forwardToConsolaServer,
  MCP_APP_REPLAY_FIXTURE,
  readConsolaAppReplayCalls,
  readReplayMcpApp,
  replayConsolaApps,
  replayMcpAnswers,
  replayScrapeApp,
  withConsolaServerAllowed,
  withMcpAppCapabilities,
} from './mcpAppReplay.ts';
import {
  loadReplay,
  pacedTranscript,
  replayClaudeDriverPerInstance,
  transcriptPart,
} from './replay.ts';
import { readReplayToolCalls, withToolCalls } from './toolCallReplay.ts';

const [asked = '', mode = 'default', ...argv] = process.argv.slice(2);
const isRuntimeMode = Schema.is(RuntimeMode);
if (mode !== 'default' && !isRuntimeMode(mode)) {
  throw new Error(`The replay's mode must be a runtime mode or "default", not "${mode}".`);
}
const outboundFile = process.env.CONSOLA_TEST_OUTBOUND_FILE;
const recordOutbound =
  outboundFile === undefined || outboundFile === ''
    ? undefined
    : (frame: unknown) => appendFileSync(outboundFile, `${JSON.stringify(frame)}\n`);
const [fixture = '', part] = asked.split(':');
const mcpAppFile = process.env.CONSOLA_TEST_MCP_APP;
// Consola's own app tools in the MCP app fixture's place (`replayConsolaApps`), when a file names them.
const consolaAppFile = process.env.CONSOLA_TEST_CONSOLA_APP;
const consolaApps =
  consolaAppFile !== undefined && consolaAppFile !== ''
    ? replayConsolaApps(readConsolaAppReplayCalls(consolaAppFile))
    : undefined;
// With it, the sessions get Consola's real MCP server, which the replay's CLI reaches over HTTP
// (`forwardToConsolaServer`), in place of a stand-in.
const liveConsolaServer =
  consolaApps !== undefined && process.env.CONSOLA_TEST_CONSOLA_APP_LIVE === '1';
const mcpApp =
  consolaApps !== undefined
    ? consolaApps.app
    : mcpAppFile !== undefined && mcpAppFile !== ''
      ? readReplayMcpApp(mcpAppFile)
      : fixture === MCP_APP_REPLAY_FIXTURE
        ? replayScrapeApp()
        : undefined;
const toolCallFile = process.env.CONSOLA_TEST_TOOL_CALLS;
const toolCalls =
  toolCallFile !== undefined && toolCallFile !== '' ? readReplayToolCalls(toolCallFile) : [];
const claudeTemp = process.env.CONSOLA_TEST_CLAUDE_TMPDIR;
const paceMs = Number(process.env.CONSOLA_TEST_REPLAY_PACE_MS ?? '0');

runMachineProcess(
  fixture === 'none'
    ? machineCommand(
        argv,
        (options, machine) => makeMachineSessions(layerComposition(options), machine),
        { consolaApps: false },
      )
    : Effect.scoped(
        Effect.gen(function* () {
          const loaded = yield* loadReplay(fixture);
          const transcript =
            toolCalls.length === 0
              ? loaded.transcript
              : withToolCalls(loaded.transcript, toolCalls);
          const recorded = pacedTranscript(
            part === undefined ? transcript : transcriptPart(transcript, Number(part)),
            paceMs,
          );
          const capable = mcpApp === undefined ? recorded : withMcpAppCapabilities(recorded);
          const rewritten = consolaApps === undefined ? capable : consolaApps.rewrite(capable);
          const played = liveConsolaServer ? withConsolaServerAllowed(rewritten) : rewritten;
          return yield* machineCommand(
            argv,
            (options, machine) =>
              makeMachineSessionsForTests(
                layerCompositionForTests(options, [
                  replayClaudeDriverPerInstance(
                    played,
                    recordOutbound,
                    liveConsolaServer
                      ? forwardToConsolaServer()
                      : mcpApp === undefined
                        ? undefined
                        : replayMcpAnswers(mcpApp),
                    claudeTemp === '' ? undefined : claudeTemp,
                  ),
                ]),
                // `--worktrees-dir` as the machine host takes it (the desktop's
                // `tests/fixtures/machine-host-replay.cjs` forwards main's).
                isRuntimeMode(mode) ? { ...machine, runtimeMode: mode } : machine,
              ),
            { consolaApps: liveConsolaServer },
          );
        }),
      ),
);
