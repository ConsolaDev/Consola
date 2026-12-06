/**
 * The runner, for tests only: the same command (`runnerCommand`, `runRunnerProcess` from
 * `../bin.ts`), its sandboxes local processes (`localProvider.ts`) instead of a provider's.
 * `bin.test.ts` and `@consola/cloud-session-e2e` start it with node:
 *
 *   node src/testing/localRunner.ts --api-url http://127.0.0.1:<port> [--runner-id <id>]
 *
 * against a cell on loopback (`bin.test.ts`'s is `standInCell.ts`), with `CONSOLA_RUNNER_SECRET`
 * alone of the runner's variables (no `E2B_API_KEY`: its sandboxes are local) over the test
 * machine's environment; a session's model key and git token come with its claim. Its sandboxes
 * are folders in the temporary folder (`TMPDIR`), or, with `CONSOLA_TEST_SANDBOX_ROOT`, under that
 * folder, each `<root>/<id>/` with its record, so another runner process on the same root takes a
 * sandbox over (`LocalProviderOptions.root`). A sandbox's start script runs the stand-in host
 * (`standInHost.ts`), unless `CONSOLA_TEST_SESSION_HOST` names another as a JSON array: node's
 * arguments before the session command's flags (`@consola/cloud-session-e2e` names
 * `@consola/host`'s `src/testing/replaySession.ts` and its fixture, so its sandboxes run the real
 * host). Its follow script runs the follow host `CONSOLA_TEST_FOLLOW_HOST` names, a JSON array
 * the same way: node's arguments before `follow --socket <path>`; with none, or with
 * `CONSOLA_TEST_FOLLOW=missing`, it is not on the template (exit 127). With
 * `CONSOLA_TEST_SANDBOX_STOP=hangs`, no sandbox's stop ever returns, as a provider that hangs; with
 * `CONSOLA_TEST_SANDBOX_STOP=kills`, a sandbox's stop ends what it runs at once (SIGKILL), as E2B's
 * destroys a sandbox; with `CONSOLA_TEST_SANDBOX_CREATE=hangs`, no sandbox's create returns; with
 * `CONSOLA_TEST_RECORD_SANDBOX_ENV=1`, and only then, each sandbox's variables, its model key among
 * them, are written to its folder (`LOCAL_SANDBOX_ENV_FILE`), for a test to read.
 */
import { runnerCommand, runRunnerProcess } from '../bin.ts';
import { LocalProvider } from './localProvider.ts';

const stopHangsForTests = process.env.CONSOLA_TEST_SANDBOX_STOP === 'hangs';
const stopKillsForTests = process.env.CONSOLA_TEST_SANDBOX_STOP === 'kills';
const createHangsForTests = process.env.CONSOLA_TEST_SANDBOX_CREATE === 'hangs';
const recordEnvForTests = process.env.CONSOLA_TEST_RECORD_SANDBOX_ENV === '1';
const followMissingForTests = process.env.CONSOLA_TEST_FOLLOW === 'missing';

/** The program `variable` names, as a JSON array of node's arguments, or none. */
const namedProgram = (variable: string): readonly string[] | undefined => {
  const named = process.env[variable];
  if (named === undefined || named === '') return undefined;
  const argv: unknown = JSON.parse(named);
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((arg) => typeof arg === 'string')) {
    throw new Error(`${variable} must be a JSON array of strings.`);
  }
  return argv;
};

const sessionHost = namedProgram('CONSOLA_TEST_SESSION_HOST');
const followHost = namedProgram('CONSOLA_TEST_FOLLOW_HOST');
const root = process.env.CONSOLA_TEST_SANDBOX_ROOT;

runRunnerProcess(
  runnerCommand(
    process.argv.slice(2),
    process.env,
    async () =>
      new LocalProvider({
        stopHangsForTests,
        stopKillsForTests,
        createHangsForTests,
        recordEnvForTests,
        followMissingForTests,
        ...(sessionHost === undefined ? {} : { sessionHost }),
        ...(followHost === undefined ? {} : { followHost }),
        ...(root === undefined || root === '' ? {} : { root }),
      }),
  ),
);
