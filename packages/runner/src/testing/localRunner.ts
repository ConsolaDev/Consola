/**
 * The runner, for tests only: the same command (`runnerCommand`, `runRunnerProcess` from
 * `../bin.ts`), its sandboxes local processes (`localProvider.ts`) instead of a provider's.
 * `bin.test.ts` and `@consola/cloud-session-e2e` start it with node:
 *
 *   node src/testing/localRunner.ts --cell-url ws://127.0.0.1:<port>/api/runner --runner-id <id>
 *
 * with the runner's variables (`CONSOLA_RUNNER_SECRET`, `CONSOLA_RUNNER_REPOSITORIES`,
 * `ANTHROPIC_API_KEY`, …) over the test machine's environment. A sandbox's start script runs the
 * stand-in host (`standInHost.ts`), unless `CONSOLA_TEST_SESSION_HOST` names another as a JSON
 * array: node's arguments before the session command's flags (`@consola/cloud-session-e2e` names
 * `@consola/host`'s `src/testing/replaySession.ts` and its fixture, so its sandboxes run the real
 * host). With `CONSOLA_TEST_SANDBOX_STOP=hangs`, no sandbox's stop ever returns, as a provider
 * that hangs; with `CONSOLA_TEST_SANDBOX_STOP=kills`, a sandbox's stop ends what it runs at once
 * (SIGKILL), as E2B's destroys a sandbox; with `CONSOLA_TEST_SANDBOX_CREATE=hangs`, no sandbox's
 * create returns.
 */
import { runnerCommand, runRunnerProcess } from '../bin.ts';
import { LocalProvider } from './localProvider.ts';

const stopHangsForTests = process.env.CONSOLA_TEST_SANDBOX_STOP === 'hangs';
const stopKillsForTests = process.env.CONSOLA_TEST_SANDBOX_STOP === 'kills';
const createHangsForTests = process.env.CONSOLA_TEST_SANDBOX_CREATE === 'hangs';

/** The session host a test names, or none: the stand-in. */
const sessionHost = (): readonly string[] | undefined => {
  const named = process.env.CONSOLA_TEST_SESSION_HOST;
  if (named === undefined || named === '') return undefined;
  const argv: unknown = JSON.parse(named);
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((arg) => typeof arg === 'string')) {
    throw new Error('CONSOLA_TEST_SESSION_HOST must be a JSON array of strings.');
  }
  return argv;
};

const host = sessionHost();

runRunnerProcess(
  runnerCommand(
    process.argv.slice(2),
    process.env,
    async () =>
      new LocalProvider({
        stopHangsForTests,
        stopKillsForTests,
        createHangsForTests,
        ...(host === undefined ? {} : { sessionHost: host }),
      }),
  ),
);
