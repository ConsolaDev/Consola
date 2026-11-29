/**
 * The record the stand-in host (`standInHost.ts`) prints with `--record`, for the tests that
 * check what the runner copies out of it: `bin.test.ts`, and `@consola/cloud-session-e2e`, which
 * reads the sealed record back from the cloud app. Its events are opaque to the runner and the
 * cell, as a real host's stored events are; only `@consola/conversation` would open them.
 */

/** The stored events the stand-in prints as its session's record, in order. */
export const STAND_IN_RECORD_EVENTS: readonly unknown[] = [
  { sequence: 1, type: 'thread.created', title: 'Sprocket catalog' },
  { sequence: 2, type: 'thread.message', role: 'user', text: 'List the catalog portal’s routes.' },
  {
    sequence: 3,
    type: 'thread.message',
    role: 'assistant',
    text: 'There are three: /, /items and /cart.',
  },
];

/** When the stand-in's session started, as its record's head says. */
export const STAND_IN_RECORD_STARTED_AT = '2026-11-29T09:00:00.000Z';
