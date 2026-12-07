// @effect-diagnostics nodeBuiltinImport:off - It records, on disk, every module a process loads.
/**
 * Records every module a process loads, for the test that the runner loads no agent code:
 * `node --import <this file> …` with `CONSOLA_TEST_MODULE_RECORD=<file>` writes each module's URL
 * to that file, a line each, as it loads. `registerHooks` sees `import` and `require` alike, so a
 * CommonJS package is recorded too.
 */
import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const record = process.env.CONSOLA_TEST_MODULE_RECORD;
if (record !== undefined && record !== '') {
  registerHooks({
    load(url, context, nextLoad) {
      appendFileSync(record, `${url}\n`);
      return nextLoad(url, context);
    },
  });
}
