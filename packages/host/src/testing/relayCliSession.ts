// @effect-diagnostics nodeBuiltinImport:off - It writes what the CLI was handed where its test reads it.
/**
 * `consola-host session`, for tests only, whose Claude is a stand-in that writes down the MCP
 * servers the host hands it as each query opens: `@consola/cloud-session-e2e` runs a cloud agent
 * run on it, and reaches the relay as the CLI would, with what was written.
 *
 *   node src/testing/relayCliSession.ts <folder> session …
 *
 * Each query the adapter opens writes `<folder>/<pid>-<n>.json`, in the order they open and apart
 * from another session's: `{ servers, onlyThese, claudeAiConnectors }`, the servers as the adapter hands them to the CLI over its stdin (their
 * addresses and headers, a run's relay token in them: a stand-in the test's own cloud app made,
 * in a folder of the test's own) and whether the CLI is told to load no other server. Its Claude
 * replays t3's `simple` fixture (recorded in `full-access`, as an agent run runs), which an agent
 * run's open does not match (its prompt is the run's, and its tools take Consola's server): the
 * query is written down before the recording is checked, then fails. A local sandbox's host gets
 * none of the test's variables, so the folder is an argument.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as Effect from 'effect/Effect';
import { runHostProcess, sessionCommand } from '../session/bin.ts';
import * as ThreadRuntime from '../runtime/threadRuntime.ts';
import { loadReplay, replayClaudeDriver, withState } from './replay.ts';

const [folder = '', ...argv] = process.argv.slice(2);
let opened = 0;

runHostProcess(
  Effect.gen(function* () {
    const { transcript, cwd } = yield* loadReplay('simple');
    return yield* withState((stateDir) =>
      sessionCommand(
        [...argv, '--cwd', cwd, '--state-dir', stateDir],
        (options) =>
          ThreadRuntime.layerForTests(options, {
            drivers: [
              replayClaudeDriver(
                transcript,
                [],
                {
                  connect: (servers, loads) => {
                    opened += 1;
                    writeFileSync(
                      join(folder, `${process.pid}-${String(opened).padStart(4, '0')}.json`),
                      JSON.stringify({ servers: servers ?? {}, ...loads }),
                    );
                  },
                },
                true,
              ),
            ],
            runtimeMode: 'full-access',
          }),
        { consolaApps: false },
      ),
    );
  }).pipe(Effect.scoped),
);
