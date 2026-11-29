// The part of t3's `shared` `preview.ts` a harness reads (Codex's sign-in return page takes a
// loopback address for the web app's); the rest stays in `shared`, which imports these.

export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
]);

export function isLoopbackHost(host: string): boolean {
  if (LOOPBACK_HOSTS.has(host)) return true;
  if (host === "[::1]") return true;
  return false;
}
