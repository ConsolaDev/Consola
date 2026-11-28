#!/usr/bin/env node
/**
 * `consola-runner`'s entry (`package.json` `bin`): it listens for SIGTERM and SIGINT, then loads
 * the program (`bin.ts`). Loading it takes a moment, and with no listener Node ends the process by
 * the signal at once, which a service manager reads as a crash. With one, Node hands a signal to
 * the listeners when its event loop next turns: should that be while the program loads, nothing
 * has started and the process exits 0; once it has loaded, the program's own handlers have it
 * (`runRunnerProcess`: the runner is interrupted, its sandboxes stop, exit 0).
 *
 * The program's handlers go on before these come off, in one synchronous step: a signal always
 * has a listener. Node drops a signal that is still waiting for the event loop when the last
 * listener of it goes, and the runner loads its modules without the loop turning, so a signal
 * that came while it loaded is still waiting here: it reaches the program's handlers.
 *
 * It imports nothing statically, so its listeners are there as soon as Node runs it.
 */
const exitBeforeLoading = () => process.exit(0);
process.on('SIGTERM', exitBeforeLoading);
process.on('SIGINT', exitBeforeLoading);

const { main } = await import('./bin.ts');

main(process.argv.slice(2));
process.off('SIGTERM', exitBeforeLoading);
process.off('SIGINT', exitBeforeLoading);
