import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // The servers' tests start real servers on port 0 and wait on sockets: on a busy machine a
    // handshake can take seconds, past Vitest's default of five for a test.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
