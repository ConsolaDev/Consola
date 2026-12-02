import { describe, expect, it } from 'vitest';
import { RELAY_CALLS_MAX, RELAY_TOKEN_SECONDS, readRelayCalls, relayTokenEnds } from './relay.js';

const NOW = Date.parse('2026-11-29T12:00:00.000Z');
const read = (body: unknown) => readRelayCalls(body, NOW);

const call = (overrides: Record<string, unknown> = {}) => ({
  workspaceId: 'sprocket',
  sessionId: 's1',
  connectionId: 'c1',
  server: 'linear',
  tool: 'list_issues',
  startedAt: '2026-11-29T10:00:00.000Z',
  durationMs: 120,
  outcome: 'ok',
  refusal: null,
  responseBytes: 2048,
  liveHash: null,
  ...overrides,
});

describe('readRelayCalls', () => {
  it('reads a report, each date as the app writes one', () => {
    expect(
      read({
        calls: [
          call(),
          call({
            tool: null,
            outcome: 'refused',
            refusal: 'not_granted',
            liveHash: 'a'.repeat(64),
          }),
        ],
      }),
    ).toEqual({
      ok: true,
      value: [
        { ...call(), startedAt: '2026-11-29T10:00:00.000Z' },
        {
          ...call(),
          tool: null,
          outcome: 'refused',
          refusal: 'not_granted',
          liveHash: 'a'.repeat(64),
          startedAt: '2026-11-29T10:00:00.000Z',
        },
      ],
    });
    expect(read({ calls: [] })).toEqual({ ok: true, value: [] });
  });

  it('takes a start up to five minutes ahead, and the first of 2020', () => {
    expect(read({ calls: [call({ startedAt: '2026-11-29T12:05:00.000Z' })] }).ok).toBe(true);
    expect(read({ calls: [call({ startedAt: '2020-01-01T00:00:00.000Z' })] }).ok).toBe(true);
  });

  it(`takes at most ${RELAY_CALLS_MAX} calls`, () => {
    const many = (n: number) => ({ calls: Array.from({ length: n }, () => call()) });
    expect(read(many(RELAY_CALLS_MAX)).ok).toBe(true);
    expect(read(many(RELAY_CALLS_MAX + 1))).toEqual({ ok: false });
  });

  it.each([
    ['no calls', {}],
    ['another field beside them', { calls: [], more: 1 }],
    ['calls that are no list', { calls: 'many' }],
    ['a call that is no object', { calls: ['call'] }],
    ['a field left out', { calls: [Object.fromEntries(Object.entries(call()).slice(1))] }],
    ['a field more', { calls: [{ ...call(), arguments: {} }] }],
    ['an empty id', { calls: [call({ sessionId: '' })] }],
    ['an id past 128 characters', { calls: [call({ connectionId: 'c'.repeat(129) })] }],
    ['a server no file could name', { calls: [call({ server: 'Linear' })] }],
    ['an empty tool', { calls: [call({ tool: '' })] }],
    ['a tool past 128 characters', { calls: [call({ tool: 't'.repeat(129) })] }],
    ['a date that is none', { calls: [call({ startedAt: 'yesterday' })] }],
    ['a start without milliseconds', { calls: [call({ startedAt: '2026-11-29T10:00:00Z' })] }],
    ['a start with an offset', { calls: [call({ startedAt: '2026-11-29T12:00:00.000+02:00' })] }],
    ['a day that does not exist', { calls: [call({ startedAt: '2026-02-30T10:00:00.000Z' })] }],
    ['a start before 2020', { calls: [call({ startedAt: '2019-12-31T23:59:59.999Z' })] }],
    [
      'a start past five minutes ahead',
      { calls: [call({ startedAt: '2026-11-29T12:05:00.001Z' })] },
    ],
    ['a fraction of a millisecond', { calls: [call({ durationMs: 1.5 })] }],
    ['a negative size', { calls: [call({ responseBytes: -1 })] }],
    ['an outcome it does not know', { calls: [call({ outcome: 'exploded' })] }],
    ['a refusal that is no code', { calls: [call({ refusal: 'You may not.' })] }],
    ['a hash that is no SHA-256', { calls: [call({ liveHash: 'abc' })] }],
  ])('refuses %s', (_what, body) => {
    expect(read(body)).toEqual({ ok: false });
  });
});

describe('relayTokenEnds', () => {
  it('ends a token 12 hours after it was made', () => {
    expect(RELAY_TOKEN_SECONDS).toBe(12 * 60 * 60);
    expect(relayTokenEnds({ createdAt: '2026-11-29T10:00:00.000Z' })).toBe(
      Date.parse('2026-11-29T22:00:00.000Z') / 1000,
    );
  });

  it('ends a token at once when its row does not say when it was made', () => {
    expect(relayTokenEnds({ createdAt: 'not a time' })).toBe(0);
  });
});
