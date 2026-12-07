import { describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import { registerRelayRoutes } from './company/adapters/http/relay.js';
import { RELAY_CALLS_PATH, RELAY_RESOLVE_PATH } from './company/adapters/http/relayContract.js';
import { createFrontDoor } from './http/frontDoor.js';

// The relay's routes on the ring's front door, with a database that fails: a company adapter may
// not import the ring, so this is tested from here.
const SECRET = 'sprocket-relay-secret-0123456789abcdef';

describe("the relay's routes when the database fails", () => {
  it('answers 503 and reports the failure by kind alone', async () => {
    const reported = memoryLog();
    const app = createFrontDoor({
      publicUrl: 'http://localhost',
      originExempt: [RELAY_RESOLVE_PATH, RELAY_CALLS_PATH],
    });
    const failure = Object.assign(new Error('params: sprocket-token-123'), { code: '08006' });
    registerRelayRoutes(app, {
      secret: SECRET,
      runs: {
        resolve: () => Promise.reject(failure),
        recordCalls: () => Promise.reject(failure),
      },
      hashOf: (token) => token,
      log: reported.log,
    });
    const send = (path: string, body: unknown) =>
      app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` },
        body: JSON.stringify(body),
      });
    expect((await send(RELAY_RESOLVE_PATH, { token: 't', server: 'tracker' })).status).toBe(503);
    expect((await send(RELAY_CALLS_PATH, { calls: [] })).status).toBe(503);
    expect(reported.messages()).toEqual([
      "The relay's resolve could not be answered (Error, SQLSTATE 08006): the database did not answer.",
      "The relay's calls could not be recorded (Error, SQLSTATE 08006): the database did not answer.",
    ]);
  });
});
