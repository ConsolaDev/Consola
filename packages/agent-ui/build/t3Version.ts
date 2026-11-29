/**
 * t3's web app version, as its build stamps it (`import.meta.env.APP_VERSION`, `vite.config.ts`):
 * t3's `apps/web/package.json` `version` at the commit in `vendor/t3code/UPSTREAM.md` (c1bc3845).
 * t3 releases its web app and server together, at one version, so it equals the server's, which
 * `@consola/orchestration` (forked out of the lifted server) keeps as its own `version`
 * (`packages/orchestration/package.json`) and `t3Version.test.ts` checks.
 */
export const T3_APP_VERSION = '0.1.13';
