// The real machine host over a replay, for a desktop E2E test that names this file in
// `CONSOLA_TEST_MACHINE_HOST`: main starts it as it starts the host, on Electron's own Node, with
// `--state-dir <dir> --socket <path> --end-with-stdin`. It runs `@consola/host`'s
// `src/testing/replayMachine.ts` (the machine host's command, every Claude instance replaying t3's
// recorded fixture in place of a CLI's turns) with the test runner's own Node, which the test
// names in `CONSOLA_E2E_NODE` (Node 26 reads the host's TypeScript source), and the fixture
// `CONSOLA_E2E_REPLAY` names (default `simple`), paced when `CONSOLA_TEST_REPLAY_PACE_MS` names
// a pause before each recorded frame. Its stdout and stderr are the host's; its stdin
// goes on to the host, so the host ends when main's pipe ends; SIGTERM and SIGINT go on to it
// too, and it exits as the host does.
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const node = process.env.CONSOLA_E2E_NODE;
if (!node) {
  process.stderr.write(
    'machine host replay: CONSOLA_E2E_NODE names no Node to run the host with\n',
  );
  process.exit(2);
}
const hostPackage = path.resolve(__dirname, '../../../../packages/host');
const child = spawn(
  node,
  [
    path.join(hostPackage, 'src/testing/replayMachine.ts'),
    process.env.CONSOLA_E2E_REPLAY || 'simple',
    // The mode t3 recorded its fixtures in: the replay matches the SDK's options frame for frame.
    'full-access',
    ...process.argv.slice(2),
  ],
  { cwd: hostPackage, stdio: ['pipe', 'inherit', 'inherit'] },
);
process.stdin.pipe(child.stdin);
child.stdin.on('error', () => {});
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
