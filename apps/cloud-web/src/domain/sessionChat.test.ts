import { describe, expect, it } from 'vitest';
import { shownModel, throughGateway } from './sessionChat';

describe('whether the chat takes the address as the session gateway’s', () => {
  it('is what the pass says, and only `host` drops the check', () => {
    expect(throughGateway({ via: 'gateway' })).toBe(true);
    expect(throughGateway({ via: 'host' })).toBe(false);
  });

  it('keeps the check for a `via` it does not know: it fails closed', () => {
    for (const via of ['Host', 'sandbox', '', undefined, null]) {
      expect(throughGateway({ via } as unknown as { via: 'gateway' })).toBe(true);
    }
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
