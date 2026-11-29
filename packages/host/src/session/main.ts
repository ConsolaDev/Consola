#!/usr/bin/env node
/**
 * The session host's entry: `consola-host` (`package.json` `bin`) and the bundle's
 * (`scripts/bundle.ts`, `dist/session/consola-host.mjs`). It listens for SIGTERM and SIGINT, then
 * loads the program (`bin.ts`, the session host's wiring). Loading t3's module graph takes seconds, and with no listener Node ends the
 * process by the signal at once, which a runner reads as a crash. With one, Node hands a signal to
 * the listeners when its event loop next turns: should that be while the program loads, nothing
 * has started and the process exits 0; once it has loaded, the program's own handlers have it
 * (`runHostProcess`: the program is interrupted, everything it started stops, exit 0).
 *
 * The program's handlers go on before these come off, in one synchronous step: a signal always
 * has a listener. Node drops a signal that is still waiting for the event loop when the last
 * listener of it goes, so one that came as the last modules loaded reaches the program's handlers
 * rather than being lost (`@consola/runner`'s `main.ts` was found to lose it so).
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
