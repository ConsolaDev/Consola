/**
 * Sends the `simple` fixture's first message to a replay host through the host's raw RPC client
 * (`@consola/host`'s `testing/hostClient.ts`), and exits once the host has taken it. `hostSession.ts` starts it with node,
 * on the tests' isolated machine:
 *
 *   node src/testing/sendFixtureMessage.ts <port> <pass> <session id> [fixture, default simple]
 *
 * With `--describe` alone it sends nothing, and prints the message's text and model as one JSON
 * line, for the composer's test to type and send itself (`host.browser.test.tsx`): the replay
 * plays only when the message is the recorded one.
 */
import { ORCHESTRATION_V2_WS_METHODS } from '@consola/conversation';
import { loadReplay, sendMessage } from '@consola/host/src/testing/replay.ts';
import { connectHost } from '@consola/host/src/testing/hostClient.ts';
import * as Effect from 'effect/Effect';

const [first = '', pass = '', sessionId = '', fixture = 'simple'] = process.argv.slice(2);

const describe = Effect.gen(function* () {
  const { variant, text } = yield* loadReplay('simple');
  return { text, modelSelection: variant.modelSelection };
}).pipe(Effect.scoped);

const send = Effect.gen(function* () {
  const { variant, text } = yield* loadReplay(fixture);
  // As t3's client connects: a socket ticket for the pass, then the socket it opens.
  const { client } = yield* connectHost(Number(first), pass);
  yield* client[ORCHESTRATION_V2_WS_METHODS.dispatchCommand](
    sendMessage({ sessionId, harness: 'claude', cwd: '' }, text, variant.modelSelection),
  );
}).pipe(Effect.scoped);

try {
  if (first === '--describe') {
    process.stdout.write(`${JSON.stringify(await Effect.runPromise(describe))}\n`);
  } else {
    await Effect.runPromise(send);
  }
} catch (error: unknown) {
  process.stderr.write(`${String(error)}\n`);
  process.exit(1);
}
process.exit(0);
