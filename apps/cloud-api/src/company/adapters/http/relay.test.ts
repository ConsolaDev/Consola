import { describe, expect, it } from 'vitest';
import { createFrontDoor } from '../../../http/frontDoor.js';
import { RELAY_CALLS_PATH, RELAY_RESOLVE_PATH } from './relayContract.js';
import { describeFailure, registerRelayRoutes } from './relay.js';

const SECRET = 'sprocket-relay-secret-0123456789abcdef';

describe('describeFailure', () => {
  it('names the class and the SQLSTATE of a failure, never its message', () => {
    const driver = Object.assign(new Error('params: sprocket-token-123'), { code: '57014' });
    const wrapped = new Error('Failed query: select ... params: sprocket-token-123', {
      cause: driver,
    });
    expect(describeFailure(wrapped)).toBe('Error, SQLSTATE 57014');
    expect(describeFailure(new TypeError('secret'))).toBe('TypeError');
    expect(describeFailure(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe('Error');
    expect(describeFailure('secret')).toBe('a thrown value that is no Error');
  });
});

describe("the relay's routes when the database fails", () => {
  it('answers 503 and reports the failure by kind alone', async () => {
    const reported: string[] = [];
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
      report: (line) => reported.push(line),
    });
    const send = (path: string, body: unknown) =>
      app.request(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` },
        body: JSON.stringify(body),
      });
    expect((await send(RELAY_RESOLVE_PATH, { token: 't', server: 'tracker' })).status).toBe(503);
    expect((await send(RELAY_CALLS_PATH, { calls: [] })).status).toBe(503);
    expect(reported).toEqual([
      "The relay's resolve could not be answered (Error, SQLSTATE 08006): the database did not answer.",
      "The relay's calls could not be recorded (Error, SQLSTATE 08006): the database did not answer.",
    ]);
  });
});
