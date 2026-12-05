import type { WorkQuery } from './pool.js';
import { describe, expect, it } from 'vitest';
import { conversationRecordEnd, conversationRecordHead } from './conversationRecord.js';
import {
  LEASE_SECONDS,
  OFFER_HOLD_SECONDS,
  readBatchCall,
  readLeaseCall,
  readRecordAnswer,
  readRunnerWork,
  readSealCall,
  readUpdateCall,
  readWorkQuery,
  RUNNER_SLOTS_MAX,
  RUNNERS_ONLINE_WITHIN_SECONDS,
  TAKEOVER_WITHIN_SECONDS,
  WORK_POLL_SECONDS,
  isRunnerId,
  isSandboxId,
  workQueryParams,
} from './pool.js';

/** What the other side really sends: the value after `JSON.stringify` and `JSON.parse`. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

const SECRET = 'secret-ish-value';

describe('the pool timing', () => {
  it('holds the agreed values', () => {
    expect([
      LEASE_SECONDS,
      WORK_POLL_SECONDS,
      RUNNERS_ONLINE_WITHIN_SECONDS,
      TAKEOVER_WITHIN_SECONDS,
      OFFER_HOLD_SECONDS,
      RUNNER_SLOTS_MAX,
    ]).toEqual([90, 25, 60, 600, 10, 1000]);
  });
});

describe('ids', () => {
  it('reads runner and sandbox ids', () => {
    expect(isRunnerId('runner-1')).toBe(true);
    expect(isRunnerId('-x')).toBe(false);
    expect(isRunnerId('a'.repeat(64))).toBe(true);
    expect(isRunnerId('a'.repeat(65))).toBe(false);
    expect(isRunnerId(1)).toBe(false);
    expect(isSandboxId('a'.repeat(128))).toBe(true);
    expect(isSandboxId('a'.repeat(129))).toBe(false);
    expect(isSandboxId('.a')).toBe(false);
  });
});

describe('readWorkQuery', () => {
  const params = { runnerId: 'runner-1', slots: '3', harnesses: 'claude,codex', takeovers: '1' };
  const query: WorkQuery = {
    runnerId: 'runner-1',
    slots: 3,
    harnesses: ['claude', 'codex'],
    takeovers: true,
  };

  it('reads a query and writes it back', () => {
    const result = readWorkQuery(wire(params) as Record<string, string>);
    expect(result).toEqual({ ok: true, value: query });
    expect(workQueryParams(query)).toEqual(params);
    expect(readWorkQuery(workQueryParams(query))).toEqual({ ok: true, value: query });
  });

  it('takes absent takeovers as false, and leaves it out when false', () => {
    const { takeovers: _, ...rest } = params;
    expect(readWorkQuery(rest)).toEqual({ ok: true, value: { ...query, takeovers: false } });
    expect(workQueryParams({ ...query, takeovers: false })).toEqual(rest);
  });

  it('counts an undefined value as absent', () => {
    expect(readWorkQuery({ ...params, takeovers: undefined })).toEqual({
      ok: true,
      value: { ...query, takeovers: false },
    });
    expect(readWorkQuery({ ...params, extra: undefined }).ok).toBe(true);
  });

  it.each([
    ['slots -1', { slots: '-1' }],
    ['slots 1001', { slots: '1001' }],
    ['slots 2.5', { slots: '2.5' }],
    ['slots empty', { slots: '' }],
    ['no harnesses', { harnesses: '' }],
    ['a repeated harness', { harnesses: 'claude,claude' }],
    ['an unknown harness', { harnesses: 'gemini' }],
    ['a bad runner id', { runnerId: '-x' }],
    ['a long runner id', { runnerId: 'a'.repeat(65) }],
    ['takeovers 0', { takeovers: '0' }],
    ['an unknown parameter', { extra: '1' }],
  ])('refuses %s', (_name, change) => {
    const result = readWorkQuery({ ...params, ...change });
    expect(result.ok).toBe(false);
  });

  it('refuses a missing parameter, naming it', () => {
    const { slots: _, ...rest } = params;
    const result = readWorkQuery(rest);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('slots');
  });

  it('never puts a value it was given in a reason', () => {
    for (const change of [
      { runnerId: SECRET + ' bad' },
      { slots: SECRET },
      { harnesses: SECRET },
      { takeovers: SECRET },
    ]) {
      const result = readWorkQuery({ ...params, ...change });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).not.toContain(SECRET);
    }
  });
});

describe('readRunnerWork', () => {
  it('reads both kinds', () => {
    const start = { kind: 'start', sessionId: 's1', lease: 3, takeover: false };
    const stop = { kind: 'stop', sessionId: 's1', lease: 0 };
    expect(readRunnerWork(wire(start))).toEqual({ ok: true, value: start });
    expect(readRunnerWork(wire(stop))).toEqual({ ok: true, value: stop });
  });

  it.each([
    ['a start without takeover', { kind: 'start', sessionId: 's1', lease: 3 }],
    [
      'a start with a non-boolean takeover',
      { kind: 'start', sessionId: 's1', lease: 3, takeover: 1 },
    ],
    ['a stop with takeover', { kind: 'stop', sessionId: 's1', lease: 3, takeover: false }],
    ['an unknown kind', { kind: 'pause', sessionId: 's1', lease: 3 }],
    ['an empty session id', { kind: 'stop', sessionId: '', lease: 3 }],
    ['a padded session id', { kind: 'stop', sessionId: ' s1', lease: 3 }],
    ['a long session id', { kind: 'stop', sessionId: 'a'.repeat(257), lease: 3 }],
    ['a negative lease', { kind: 'stop', sessionId: 's1', lease: -1 }],
  ])('refuses %s', (_name, value) => {
    expect(readRunnerWork(wire(value)).ok).toBe(false);
  });

  it('refuses what is no object', () => {
    expect(readRunnerWork(null).ok).toBe(false);
    expect(readRunnerWork([]).ok).toBe(false);
  });
});

describe('the lease calls', () => {
  const SESSION = 's1';
  const head = conversationRecordHead({ threadId: SESSION, startedAt: '2026-11-28T10:00:00.000Z' });
  const end = conversationRecordEnd({ endedAt: '2026-11-28T11:00:00.000Z', cutOff: null });
  const update = { type: 'session.update', sessionId: SESSION, status: 'running' };
  const batch = {
    type: 'record.batch',
    sessionId: SESSION,
    sequence: 0,
    part: { head, events: [], appDocuments: [] },
  };
  const seal = { type: 'record.seal', sessionId: SESSION, sequence: 1, end };
  const lease = { runnerId: 'runner-1', lease: 2 };

  it('reads a lease call', () => {
    expect(readLeaseCall(wire(lease))).toEqual({ ok: true, value: lease });
    expect(readLeaseCall(wire({ ...lease, lease: 0 })).ok).toBe(true);
  });

  it.each([
    ['a negative lease', { ...lease, lease: -1 }],
    ['a fractional lease', { ...lease, lease: 1.5 }],
    ['an extra field', { ...lease, extra: 1 }],
    ['a bad runner id', { ...lease, runnerId: '-x' }],
    ['no runner id', { lease: 2 }],
  ])('refuses a lease call with %s', (_name, value) => {
    expect(readLeaseCall(wire(value)).ok).toBe(false);
  });

  it('reads an update call, with or without a sandbox id', () => {
    const plain = { ...lease, update };
    expect(readUpdateCall(wire(plain), SESSION)).toEqual({ ok: true, value: plain });
    const withSandbox = { ...plain, sandboxId: 'sbx-1' };
    expect(readUpdateCall(wire(withSandbox), SESSION)).toEqual({ ok: true, value: withSandbox });
    expect(readUpdateCall(wire({ ...plain, sandboxId: '-x' }), SESSION).ok).toBe(false);
    expect(readUpdateCall(wire({ ...plain, extra: 1 }), SESSION).ok).toBe(false);
  });

  it('refuses an update for another session, or that is another message', () => {
    const wrong = readUpdateCall(wire({ ...lease, update }), 's2');
    expect(wrong).toEqual({
      ok: false,
      reason: '`update.sessionId` is not the session the call is for',
    });
    const other = readUpdateCall(wire({ ...lease, update: seal }), SESSION);
    expect(other).toEqual({ ok: false, reason: '`update` is not a session update' });
    const bad = readUpdateCall(wire({ ...lease, update: { ...update, status: 'x' } }), SESSION);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toMatch(/^`update` is not a session update: /);
  });

  it('reads a batch call and refuses a batch for another session', () => {
    const call = { ...lease, batch };
    expect(readBatchCall(wire(call), SESSION)).toEqual({ ok: true, value: call });
    expect(readBatchCall(wire(call), 's2')).toEqual({
      ok: false,
      reason: '`batch.sessionId` is not the session the call is for',
    });
    expect(readBatchCall(wire({ ...lease, batch: update }), SESSION).ok).toBe(false);
  });

  it('carries the reason of a batch the message reader refuses', () => {
    const bad = { ...lease, batch: { ...batch, part: { events: [], appDocuments: [] } } };
    const result = readBatchCall(wire(bad), SESSION);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/^`batch` is not a record batch: .*`part`/);
    }
  });

  it('reads a seal call and refuses a seal for another session', () => {
    const call = { ...lease, seal };
    expect(readSealCall(wire(call), SESSION)).toEqual({ ok: true, value: call });
    expect(readSealCall(wire(call), 's2')).toEqual({
      ok: false,
      reason: '`seal.sessionId` is not the session the call is for',
    });
    expect(readSealCall(wire({ ...lease, seal: batch }), SESSION)).toEqual({
      ok: false,
      reason: '`seal` is not a record seal',
    });
    expect(readSealCall(wire({ ...lease, seal, extra: 1 }), SESSION).ok).toBe(false);
  });

  it('never puts a value it was given in a reason', () => {
    const results = [
      readLeaseCall(wire({ runnerId: SECRET + ' ', lease: 1 })),
      readLeaseCall(wire({ ...lease, lease: SECRET })),
      readUpdateCall(wire({ ...lease, update, sandboxId: SECRET + ' ' }), SESSION),
      readUpdateCall(wire({ ...lease, update: { ...update, sessionId: SECRET } }), SESSION),
      readBatchCall(wire({ ...lease, batch: { ...batch, sessionId: SECRET } }), SESSION),
    ];
    for (const result of results) {
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).not.toContain(SECRET);
    }
  });
});

describe('readRecordAnswer', () => {
  const SESSION = 's1';
  it('reads an ack, a resend and a refusal for the session', () => {
    for (const answer of [
      { type: 'record.ack', sessionId: SESSION, sequence: 1 },
      { type: 'record.resend', sessionId: SESSION, sequence: 0 },
      { type: 'record.refused', sessionId: SESSION, sequence: 2, reason: 'too big' },
    ]) {
      expect(readRecordAnswer(wire(answer), SESSION)).toEqual({ ok: true, value: answer });
    }
  });

  it('refuses another session, a start and what is no message', () => {
    const ack = { type: 'record.ack', sessionId: SESSION, sequence: 1 };
    expect(readRecordAnswer(wire(ack), 's2')).toEqual({
      ok: false,
      reason: '`sessionId` is not the session the call is for',
    });
    const start = {
      type: 'session.start',
      sessionId: SESSION,
      workspaceId: 'ws-1',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      passPublicKeyPem: 'key',
    };
    expect(readRecordAnswer(wire(start), SESSION)).toEqual({
      ok: false,
      reason: '`type` is not a record answer',
    });
    expect(readRecordAnswer(null, SESSION).ok).toBe(false);
    expect(readRecordAnswer(wire({ ...ack, extra: 1 }), SESSION).ok).toBe(false);
  });
});
