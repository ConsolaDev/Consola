// The relay's part of `pnpm dev:cloud:all` (tools/dev-cloud.mjs): when it starts, and what it
// gets. Pure, so tools/dev-relay.test.mjs can check both without starting anything.

export const RELAY_RUN_PORT = '3300';
export const RELAY_INTERNAL_PORT = '3301';
export const RELAY_SETTINGS = ['RELAY_SECRET', 'RELAY_URL', 'RELAY_INTERNAL_URL'];

/**
 * The settings the API runs with: its .env file under the process environment, which the API's
 * `process.loadEnvFile` never overrides, so a shell's own setting wins there and must here.
 */
export function effectiveEnv(apiEnv, shellEnv = process.env) {
  return { ...apiEnv, ...shellEnv };
}

/**
 * Why the relay stays out, or null when it starts. `apiEnv` is apps/cloud-api/.env, which is
 * where the API reads the three settings that turn the relay on.
 */
export function relaySkipped(apiEnv, apiEnvFile, flags, shellEnv = process.env) {
  const env = effectiveEnv(apiEnv, shellEnv);
  if (flags.has('--no-relay')) return 'left out (--no-relay)';
  const missing = RELAY_SETTINGS.filter((n) => !env[n]);
  if (missing.length > 0) {
    return `skipped: ${apiEnvFile} sets no ${missing.join(', ')} (set all three, see apps/relay/README.md)`;
  }
  return null;
}

/**
 * Where an app of dev:cloud:all listens: what its own .env says (`HOST`, say), else 127.0.0.1.
 * Never what the shell says, since some (tcsh, conda) export a HOST of their own, and the app would
 * listen there instead of where everything else looks for it.
 */
export function listenHost(ownEnv, name) {
  return ownEnv[name] || '127.0.0.1';
}

/**
 * The relay's environment, from the API's .env: the shared secret, where the API is, the ports;
 * and from `relayOwnEnv`, apps/relay/.env if there is one, where its two doors listen.
 */
export function relayEnv(apiEnv, apiPort, shellEnv = process.env, relayOwnEnv = {}) {
  const env = effectiveEnv(apiEnv, shellEnv);
  return {
    RELAY_SECRET: env.RELAY_SECRET,
    API_URL: `http://127.0.0.1:${apiPort}`,
    HOST: listenHost(relayOwnEnv, 'HOST'),
    RUN_PORT: RELAY_RUN_PORT,
    INTERNAL_HOST: listenHost(relayOwnEnv, 'INTERNAL_HOST'),
    INTERNAL_PORT: RELAY_INTERNAL_PORT,
    // Both apps take the same values, so the API's setting goes through as it is.
    RELAY_ALLOW_LOOPBACK: env.RELAY_ALLOW_LOOPBACK || 'false',
  };
}
