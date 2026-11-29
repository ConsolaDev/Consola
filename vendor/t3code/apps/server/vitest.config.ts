// Consola's file (vendor/t3code/UPSTREAM.md, "Lifted by Consola"). The lifted
// server's test config: the shared `../../vite.config.ts`. It skipped one test
// by name (`NOT_RUN_HERE`), a Codex case that starts t3's CLI entry, which is
// not lifted; that case left with Codex for `@consola/harness-codex`, whose
// `vite.config.ts` skips it now, so every test here runs.
import baseConfig from "../../vite.config.ts";

export default baseConfig;
