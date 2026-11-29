import { describe, expect, it } from 'vitest';
import { isGatewayAddress, shownModel } from './sessionChat';

const SESSION_ID = '0b9d4c4e-6f1a-4c9e-9d1e-3a2b1c0d9e8f';
const TAG = '0123456789abcdef0123';

describe('the session gateway’s address', () => {
  it.each([
    [`https://${SESSION_ID}-${TAG}.sessions.sprocket.test`, true],
    [`http://${SESSION_ID}-${TAG}.sessions.localhost:5180`, true],
    // Another session's gateway address is still the gateway's: the client then refuses it.
    [`https://7c1e2d3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f-${TAG}.sessions.sprocket.test`, true],
    // A sandbox's own address, in development and at a provider.
    ['http://127.0.0.1:41817', false],
    ['https://49999-i2k4m6p8r0t2v4x6z8b0.e2b.test', false],
    // A label with no host under it, a short tag, or no address at all.
    [`http://${SESSION_ID}-${TAG}`, false],
    [`https://${SESSION_ID}-0123.sessions.sprocket.test`, false],
    ['not an address', false],
  ])('%s is the gateway’s: %s', (address, gateway) => {
    expect(isGatewayAddress(address)).toBe(gateway);
  });
});

describe('the model the picker shows', () => {
  const choices = [
    { slug: 'claude-opus', name: 'Claude Opus' },
    { slug: 'claude-haiku', name: 'Claude Haiku' },
  ];

  it('is the person’s pick while it is offered, else the thread’s, else none', () => {
    expect(shownModel(choices, 'claude-haiku', 'claude-opus')).toBe('claude-haiku');
    expect(shownModel(choices, null, 'claude-opus')).toBe('claude-opus');
    expect(shownModel(choices, 'gone', 'claude-opus')).toBe('claude-opus');
    expect(shownModel(choices, null, 'not-offered')).toBeNull();
    expect(shownModel([], 'claude-opus', 'claude-opus')).toBeNull();
  });
});
