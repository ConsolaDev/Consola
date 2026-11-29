#!/usr/bin/env node
/**
 * The machine host's bin (`consola-machine-host`): it listens for SIGTERM and SIGINT before it
 * loads the program, so a signal that comes while the program loads exits 0 rather than ending the
 * process by the signal, then hands them to the program's own handlers (`bin.ts`
 * `runMachineProcess`), putting those on before it takes its own off, as the session host's
 * `main.ts` does.
 */
const exitBeforeLoading = () => process.exit(0);
process.on('SIGTERM', exitBeforeLoading);
process.on('SIGINT', exitBeforeLoading);
const { main } = await import('./bin.ts');
main(process.argv.slice(2));
process.off('SIGTERM', exitBeforeLoading);
process.off('SIGINT', exitBeforeLoading);
