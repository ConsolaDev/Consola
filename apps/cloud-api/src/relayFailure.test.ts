import { describe, expect, it } from 'vitest';
import { memoryLog } from '@consola/logging/testing';
import { registerRelayRoutes } from './company/adapters/http/relay.js';
import {
  RELAY_CALLS_PATH,
  RELAY_RESOLVE_PATH,
  RELAY_SESSION_RESOLVE_PATH,
} from './company/adapters/http/relayContract.js';
import { createFrontDoor } from './http/frontDoor.js';

// The relay's routes on the ring's front door, with a database that fails: a company adapter may
// not import the ring, so this is tested from here.
const SECRET = 'sprocket-relay-secret-0123456789abcdef';

describe("the relay's routes when the database fails", () => {
  it('answers 503 and logs the failure at error with its cause, the secrets it quotes scrubbed', async () => {
    const reported = memoryLog({ service: 'cloud-api', secrets: () => [SECRET] });
    const app = createFrontDoor({
      publicUrl: 'http://localhost',
      originExempt: [RELAY_RESOLVE_PATH, RELAY_SESSION_RESOLVE_PATH, RELAY_CALLS_PATH],
      log: reported.log,
    });
    const failure = Object.assign(new Error(`connection lost while it held ${SECRET}`), {
      code: '08006',
    });
    registerRelayRoutes(app, {
      secret: SECRET,
      runs: {
        resolve: () => Promise.reject(failure),
        resolveSession: () => Promise.reject(failure),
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
    expect((await send(RELAY_SESSION_RESOLVE_PATH, { token: 't', target: 'model' })).status).toBe(
      503,
    );
    expect((await send(RELAY_CALLS_PATH, { calls: [] })).status).toBe(503);
    const failed = reported.lines().filter((line) => line.level === 'error');
    expect(failed.map((line) => line.msg)).toEqual([
      "The relay's resolve could not be answered: the database did not answer.",
      "The relay's session resolve could not be answered: the database did not answer.",
      "The relay's calls could not be recorded: the database did not answer.",
    ]);
    for (const line of failed) {
      expect(line).toMatchObject({
        err: { type: 'Error', code: '08006', message: 'connection lost while it held [redacted]' },
      });
    }
    expect(reported.text()).not.toContain(SECRET);
  });
});
