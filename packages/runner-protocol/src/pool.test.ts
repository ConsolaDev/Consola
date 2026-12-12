import { describe, expect, it } from 'vitest';
import { AGENT_RUN_FILES_MAX_BYTES, AGENT_RUN_PROMPT_MAX, readAgentRun } from './agentRun.js';
import { conversationRecordEnd, conversationRecordHead } from './conversationRecord.js';
import { EMPTY_RECORD_COPY_POINT } from './conversationRecordCopy.js';
import { SESSION_CLAIM_MAX_BYTES } from './messages.js';
import {
  fieldOfReason,
  GIVE_UP_FIELD_MAX,
  isFieldPath,
  isRelayToken,
  isRelayUrl,
  isRunnerId,
  isSandboxId,
  LEASE_SECONDS,
  OFFER_HOLD_SECONDS,
  readBatchCall,
  readGiveUpCall,
  readHostFollowRequest,
  readLeaseCall,
  readRecordAnswer,
  readRenewal,
  readRunnerWork,
  readSealCall,
  readSessionClaim,
  readSessionRelay,
  readUpdateCall,
  readWorkQuery,
  RELAY_TOKEN_LENGTH,
  RUNNER_SLOTS_MAX,
  RUNNERS_ONLINE_WITHIN_SECONDS,
  TAKEOVER_WITHIN_SECONDS,
  WORK_POLL_SECONDS,
  workQueryParams,
} from './pool.js';
import type { WorkQuery } from './pool.js';

/** What the other side really sends: the value after `JSON.stringify` and `JSON.parse`. */
const wire = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** Made up, in the shape of a 48-byte base64url MAC'd relay token (64 characters). */
const RELAY_TOKEN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

const RELAY_URL = 'https://relay.sprocket.test';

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

  it('refuses a query that is no object', () => {
    expect(readWorkQuery(null as never).ok).toBe(false);
    expect(readWorkQuery(undefined as never).ok).toBe(false);
  });

  it('refuses a parameter named __proto__, which is not dropped', () => {
    const withProto = JSON.parse(
      '{"__proto__":"x","runnerId":"runner-1","slots":"3","harnesses":"claude"}',
    ) as Record<string, string>;
    expect(Object.keys(withProto)).toContain('__proto__');
    expect(readWorkQuery(withProto).ok).toBe(false);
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
    ['a session id with a NUL', { kind: 'stop', sessionId: 's\u00001', lease: 3 }],
    ['a session id with a lone surrogate', { kind: 'stop', sessionId: 's\ud800', lease: 3 }],
    ['a long session id', { kind: 'stop', sessionId: 'a'.repeat(257), lease: 3 }],
    ['a negative lease', { kind: 'stop', sessionId: 's1', lease: -1 }],
    [
      'an extra field on a start',
      { kind: 'start', sessionId: 's1', lease: 3, takeover: false, extra: 1 },
    ],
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

  it('refuses a lease call that is no object', () => {
    for (const body of [null, [], 'x', 1]) expect(readLeaseCall(body).ok).toBe(false);
  });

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

  it('refuses a body that is no object', () => {
    for (const body of [null, [], 'x', 1]) {
      expect(readUpdateCall(body, SESSION).ok).toBe(false);
      expect(readBatchCall(body, SESSION).ok).toBe(false);
      expect(readSealCall(body, SESSION).ok).toBe(false);
    }
  });

  it('refuses an extra field on a batch call and a bad lease on a seal call', () => {
    expect(readBatchCall(wire({ ...lease, batch, extra: 1 }), SESSION).ok).toBe(false);
    expect(readSealCall(wire({ ...lease, lease: -1, seal }), SESSION).ok).toBe(false);
    expect(readSealCall(wire({ ...lease, lease: 1.5, seal }), SESSION).ok).toBe(false);
  });

  it('carries the reason of a seal the message reader refuses', () => {
    const result = readSealCall(wire({ ...lease, seal: { ...seal, sequence: 0 } }), SESSION);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/^`seal` is not a record seal: /);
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
    expect(readRecordAnswer(wire({ type: 'record.other', sessionId: SESSION }), SESSION).ok).toBe(
      false,
    );
    expect(readRecordAnswer(wire({ ...ack, extra: 1 }), SESSION).ok).toBe(false);
  });
});

describe('isRelayUrl', () => {
  it.each([
    'https://relay.sprocket.test',
    'https://relay.sprocket.test:8443',
    'http://127.0.0.1:3400',
    'http://localhost:3400',
    'http://[::1]:3400',
  ])('accepts %s', (value) => {
    expect(isRelayUrl(value)).toBe(true);
  });

  it.each([
    'http://relay.sprocket.test',
    'http://0.0.0.0:3400',
    'wss://relay.sprocket.test',
    'ws://127.0.0.1:3400',
    'https://u:p@relay.sprocket.test',
    'https://relay.sprocket.test/',
    'https://relay.sprocket.test/model',
    'https://relay.sprocket.test?x=1',
    'https://relay.sprocket.test#x',
    'not a url',
    '',
    12_345,
    null,
  ])('refuses %s', (value) => {
    expect(isRelayUrl(value)).toBe(false);
  });
});

describe('isRelayToken', () => {
  it('takes exactly 64 base64url characters', () => {
    expect(RELAY_TOKEN_LENGTH).toBe(64);
    expect(RELAY_TOKEN).toHaveLength(RELAY_TOKEN_LENGTH);
    expect(isRelayToken(RELAY_TOKEN)).toBe(true);
    expect(isRelayToken('a'.repeat(RELAY_TOKEN_LENGTH))).toBe(true);
    expect(isRelayToken('a'.repeat(RELAY_TOKEN_LENGTH - 1))).toBe(false);
    expect(isRelayToken('a'.repeat(RELAY_TOKEN_LENGTH + 1))).toBe(false);
    expect(isRelayToken(`${'a'.repeat(63)}+`)).toBe(false);
    expect(isRelayToken(`${'a'.repeat(63)}/`)).toBe(false);
    expect(isRelayToken(`${'a'.repeat(63)}=`)).toBe(false);
    expect(isRelayToken(`${'a'.repeat(63)} `)).toBe(false);
    expect(isRelayToken(`${'a'.repeat(63)}\n`)).toBe(false);
    expect(isRelayToken('')).toBe(false);
    expect(isRelayToken(12_345)).toBe(false);
  });
});

describe('readSessionRelay', () => {
  const relay = { url: RELAY_URL, token: RELAY_TOKEN };

  it('reads a valid relay', () => {
    expect(readSessionRelay(wire(relay))).toEqual({ ok: true, value: relay });
  });

  it.each([
    ['not an object', null],
    ['an array', []],
    ['no url', { token: RELAY_TOKEN }],
    ['no token', { url: RELAY_URL }],
    ['an extra field', { ...relay, extra: 1 }],
    ['a non-origin url', { ...relay, url: `${RELAY_URL}/path` }],
    ['a plain http non-loopback url', { ...relay, url: 'http://relay.sprocket.test' }],
    ['a short token', { ...relay, token: 'short' }],
  ])('refuses %s', (_name, value) => {
    expect(readSessionRelay(wire(value)).ok).toBe(false);
  });

  it('names relay.url and relay.token without quoting values', () => {
    const badUrl = readSessionRelay(wire({ url: `http://${SECRET}.test`, token: RELAY_TOKEN }));
    expect(badUrl.ok).toBe(false);
    if (!badUrl.ok) {
      expect(fieldOfReason(badUrl.reason)).toBe('relay.url');
      expect(badUrl.reason).not.toContain(SECRET);
    }
    const badToken = readSessionRelay(wire({ url: RELAY_URL, token: `${SECRET}!` }));
    expect(badToken.ok).toBe(false);
    if (!badToken.ok) {
      expect(fieldOfReason(badToken.reason)).toBe('relay.token');
      expect(badToken.reason).not.toContain(SECRET);
    }
  });
});

describe('the claim', () => {
  const SESSION = 'session-sprocket-catalog-portal';
  const relay = { url: RELAY_URL, token: RELAY_TOKEN };
  const start = {
    type: 'session.start',
    sessionId: SESSION,
    workspaceId: 'ws-1',
    repository: 'sprocket/catalog-portal',
    harness: 'claude',
    passPublicKeyPem: 'key',
  };
  const { repository: _repository, ...startNoRepository } = start;
  const claim = {
    lease: 4,
    leaseExpiresAt: 1_790_000_090,
    start,
    relay,
    takeover: null,
  };
  const claimNoRepository = { ...claim, start: startNoRepository };

  it('reads a claim with a repository, one with no repository and one with a takeover', () => {
    expect(readSessionClaim(wire(claim), SESSION)).toEqual({ ok: true, value: claim });
    expect(readSessionClaim(wire(claimNoRepository), SESSION)).toEqual({
      ok: true,
      value: claimNoRepository,
    });
    const taken = {
      ...claim,
      takeover: {
        sandboxId: 'sbx-1',
        startedAt: 1_789_999_000,
        copy: { held: 2, bytes: 100, events: 3, appDocuments: 0 },
      },
    };
    expect(readSessionClaim(wire(taken), SESSION)).toEqual({ ok: true, value: taken });
    const sealed = { ...claim, takeover: { sandboxId: 'sbx-1', startedAt: 1, copy: null } };
    expect(readSessionClaim(wire(sealed), SESSION)).toEqual({ ok: true, value: sealed });
  });

  it.each([
    ['a legacy modelKey field', { ...claim, modelKey: 'sk-test-0123456789' }],
    ['a legacy gitToken field', { ...claim, gitToken: null }],
    [
      'legacy modelKey and gitToken instead of relay',
      {
        lease: 4,
        leaseExpiresAt: 1_790_000_090,
        start,
        modelKey: 'sk-test-0123456789',
        gitToken: { token: 'ghs_test', expiresAt: 1_790_003_600 },
        takeover: null,
      },
    ],
    ['a start for another session', { ...claim, start: { ...start, sessionId: 'other' } }],
    [
      'a start that is an ack',
      { ...claim, start: { type: 'record.ack', sessionId: SESSION, sequence: 0 } },
    ],
    ['a start with an unknown field', { ...claim, start: { ...start, extra: 1 } }],
    ['a relay that is null', { ...claim, relay: null }],
    [
      'a relay with a bad url',
      { ...claim, relay: { url: 'http://relay.sprocket.test', token: RELAY_TOKEN } },
    ],
    [
      'a relay with a path in url',
      { ...claim, relay: { url: `${RELAY_URL}/x`, token: RELAY_TOKEN } },
    ],
    ['a relay with a short token', { ...claim, relay: { url: RELAY_URL, token: 'short' } }],
    [
      'a relay with a bad character in token',
      { ...claim, relay: { url: RELAY_URL, token: `${'a'.repeat(63)}+` } },
    ],
    ['a relay with an extra field', { ...claim, relay: { ...relay, extra: 1 } }],
    ['a fractional expiry', { ...claim, leaseExpiresAt: 1.5 }],
    ['an expiry of 0', { ...claim, leaseExpiresAt: 0 }],
    ['a negative lease', { ...claim, lease: -1 }],
    [
      'a takeover with a bad sandbox id',
      { ...claim, takeover: { sandboxId: '-x', startedAt: 1, copy: null } },
    ],
    [
      'a takeover with startedAt 0',
      { ...claim, takeover: { sandboxId: 'sbx-1', startedAt: 0, copy: null } },
    ],
    [
      'a takeover with a bad point',
      {
        ...claim,
        takeover: {
          sandboxId: 'sbx-1',
          startedAt: 1,
          copy: { held: 0, bytes: 0, events: 1, appDocuments: 0 },
        },
      },
    ],
    [
      'a takeover with an extra field',
      { ...claim, takeover: { sandboxId: 'sbx-1', startedAt: 1, copy: null, extra: 1 } },
    ],
    ['a takeover that is no object', { ...claim, takeover: 1 }],
    ['an extra field', { ...claim, extra: 1 }],
  ])('refuses %s', (_name, value) => {
    expect(readSessionClaim(wire(value), SESSION).ok).toBe(false);
  });

  it('refuses a claim missing a field, the null ones included', () => {
    for (const field of Object.keys(claim)) {
      const { [field as keyof typeof claim]: _, ...rest } = claim;
      expect(readSessionClaim(wire(rest), SESSION).ok).toBe(false);
    }
    expect(readSessionClaim(null, SESSION).ok).toBe(false);
    expect(readSessionClaim([], SESSION).ok).toBe(false);
  });

  it('names the field, and carries the start reader and the point reader reasons', () => {
    const other = readSessionClaim(
      wire({ ...claim, start: { ...start, sessionId: 'other' } }),
      SESSION,
    );
    expect(other).toEqual({
      ok: false,
      reason: '`start.sessionId` is not the session the claim is for',
    });
    const ack = readSessionClaim(
      wire({ ...claim, start: { type: 'record.ack', sessionId: SESSION, sequence: 0 } }),
      SESSION,
    );
    expect(ack).toEqual({ ok: false, reason: '`start` is not a session start' });
    const bad = readSessionClaim(wire({ ...claim, start: { ...start, harness: 'x' } }), SESSION);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.reason).toMatch(/^`start` is not a session start: /);
    const point = readSessionClaim(
      wire({
        ...claim,
        takeover: {
          sandboxId: 'sbx-1',
          startedAt: 1,
          copy: { held: 0, bytes: 5, events: 0, appDocuments: 0 },
        },
      }),
      SESSION,
    );
    expect(point.ok).toBe(false);
    if (!point.ok) expect(point.reason).toMatch(/^`takeover.copy`/);
    const badRelayUrl = readSessionClaim(
      wire({ ...claim, relay: { ...relay, url: 'http://relay.sprocket.test' } }),
      SESSION,
    );
    expect(badRelayUrl.ok).toBe(false);
    if (!badRelayUrl.ok) expect(fieldOfReason(badRelayUrl.reason)).toBe('relay.url');
    const badRelayToken = readSessionClaim(
      wire({ ...claim, relay: { ...relay, token: 'short' } }),
      SESSION,
    );
    expect(badRelayToken.ok).toBe(false);
    if (!badRelayToken.ok) expect(fieldOfReason(badRelayToken.reason)).toBe('relay.token');
  });

  it('never puts a relay address or token in a reason', () => {
    const badUrl = { ...claim, relay: { url: `http://${SECRET}.test`, token: RELAY_TOKEN } };
    const badToken = { ...claim, relay: { url: RELAY_URL, token: `${SECRET}!` } };
    const secretAsSession = { ...claim, start: { ...start, sessionId: SECRET } };
    for (const value of [badUrl, badToken, secretAsSession]) {
      const result = readSessionClaim(wire(value), SESSION);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).not.toContain(SECRET);
        expect(result.reason).not.toContain(RELAY_TOKEN);
      }
    }
  });

  describe('the largest claim the readers take', () => {
    /** Text JSON writes in six bytes a character: a control character, `\u0001`. */
    const wide = (length: number) => '\u0001'.repeat(length);
    /** A path may hold no control character, but a lone surrogate, `\ud800`, is six bytes too. */
    const widePath = (index: number) => `p${index}`.padEnd(300, '\ud800');
    const agentName = (index: number) => `agent-${String(index).padStart(2, '0')}`.padEnd(63, 'a');
    const model = 'm'.padEnd(128, 'x');
    const agent = (index: number) => ({
      name: agentName(index),
      description: wide(1000),
      instructions: wide(AGENT_RUN_PROMPT_MAX),
      model,
    });
    const file = (index: number) => ({
      path: widePath(index),
      content: index === 0 ? wide(AGENT_RUN_FILES_MAX_BYTES) : '',
    });
    const agentRun = {
      agent: agentName(99),
      prompt: wide(AGENT_RUN_PROMPT_MAX),
      model,
      checkout: { ref: `refs/heads/${'b'.repeat(200)}`, sha: 'c'.repeat(40) },
      agents: Array.from({ length: 16 }, (_, index) => agent(index)),
      files: Array.from({ length: 128 }, (_, index) => file(index)),
    };
    const largest = {
      ...claim,
      start: { ...start, agentRun },
      relay: { url: RELAY_URL, token: RELAY_TOKEN },
      takeover: { sandboxId: 's'.repeat(128), startedAt: 1_789_999_000, copy: null },
    };

    it('fills every cap the agent run has: one more of any is refused', () => {
      expect(readAgentRun(wire(agentRun)).ok).toBe(true);
      const over = [
        { ...agentRun, prompt: wide(AGENT_RUN_PROMPT_MAX + 1) },
        { ...agentRun, agents: [...agentRun.agents, agent(16)] },
        { ...agentRun, agents: [{ ...agent(0), instructions: wide(AGENT_RUN_PROMPT_MAX + 1) }] },
        { ...agentRun, agents: [{ ...agent(0), description: wide(1001) }] },
        { ...agentRun, files: [...agentRun.files, file(128)] },
        { ...agentRun, files: [{ path: `${widePath(0)}x`, content: '' }] },
        {
          ...agentRun,
          files: [{ path: 'factory.yml', content: wide(AGENT_RUN_FILES_MAX_BYTES + 1) }],
        },
      ];
      for (const value of over) expect(readAgentRun(wire(value)).ok).toBe(false);
    });

    it('is read whole, and its JSON fits in a claim answer with 8 MiB to spare', () => {
      const json = JSON.stringify(largest);
      expect(readSessionClaim(JSON.parse(json), SESSION).ok).toBe(true);
      const bytes = Buffer.byteLength(json);
      expect(bytes).toBeGreaterThan(31 * 1024 * 1024);
      expect(SESSION_CLAIM_MAX_BYTES - bytes).toBeGreaterThan(8 * 1024 * 1024);
    });
  });
});

describe('the renewal', () => {
  const renewal = { leaseExpiresAt: 1_790_000_090, stop: false };

  it('reads a renewal', () => {
    expect(readRenewal(wire(renewal))).toEqual({ ok: true, value: renewal });
    const stopped = { ...renewal, stop: true };
    expect(readRenewal(wire(stopped))).toEqual({ ok: true, value: stopped });
  });

  it.each([
    ['a legacy gitToken field', { ...renewal, gitToken: { token: 'ghs_test', expiresAt: 5 } }],
    ['a null legacy gitToken field', { ...renewal, gitToken: null }],
    ['stop that is no boolean', { ...renewal, stop: 'no' }],
    ['no stop', { leaseExpiresAt: 5 }],
    ['no leaseExpiresAt', { stop: false }],
    ['a fractional expiry', { ...renewal, leaseExpiresAt: 1.5 }],
    ['an expiry of 0', { ...renewal, leaseExpiresAt: 0 }],
    ['an extra field', { ...renewal, extra: 1 }],
  ])('refuses %s', (_name, value) => {
    expect(readRenewal(wire(value)).ok).toBe(false);
  });

  it('refuses what is no object, and never quotes a value', () => {
    expect(readRenewal(null).ok).toBe(false);
    const result = readRenewal(wire({ ...renewal, stop: SECRET }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).not.toContain(SECRET);
  });
});

describe('a claim given up', () => {
  const call = {
    runnerId: 'runner-1',
    lease: 0,
    reason: 'claim_unreadable',
    field: 'relay.token',
  };

  it('reads a give-up, with and without the field its reader refused', () => {
    expect(readGiveUpCall(wire(call))).toEqual({ ok: true, value: call });
    const { field: _field, ...bare } = call;
    expect(readGiveUpCall(wire(bare))).toEqual({ ok: true, value: bare });
  });

  it.each([
    ['another reason', { ...call, reason: 'bored' }],
    ['no reason', { runnerId: 'runner-1', lease: 0 }],
    ['a field that is a value', { ...call, field: 'ghs_1234567_eyJhbGci.x y' }],
    ['a field with a backquote', { ...call, field: 'relay`' }],
    ['an empty field', { ...call, field: '' }],
    ['a null field', { ...call, field: null }],
    ['a field past its cap', { ...call, field: 'a'.repeat(GIVE_UP_FIELD_MAX + 1) }],
    ['a bad runner id', { ...call, runnerId: '-x' }],
    ['a negative lease', { ...call, lease: -1 }],
    ['an extra field', { ...call, extra: 1 }],
  ])('refuses %s', (_name, value) => {
    expect(readGiveUpCall(wire(value)).ok).toBe(false);
  });

  it("takes a field's path alone out of a reader's reason, never what it held", () => {
    expect(isFieldPath('relay.token')).toBe(true);
    expect(isFieldPath('a'.repeat(GIVE_UP_FIELD_MAX))).toBe(true);
    expect(isFieldPath('relay token')).toBe(false);
    expect(fieldOfReason('`relay.token` is not a relay token')).toBe('relay.token');
    expect(fieldOfReason('`start` is not a session start: `agentRun` is not an object')).toBe(
      'start',
    );
    expect(fieldOfReason('the claim is not an object')).toBeUndefined();
    expect(fieldOfReason('`a b` is not a field')).toBeUndefined();
    const start = {
      type: 'session.start',
      sessionId: 's1',
      workspaceId: 'ws-1',
      repository: 'sprocket/catalog-portal',
      harness: 'claude',
      passPublicKeyPem: 'key',
    };
    const badToken = `${SECRET}!${'x'.repeat(80)}`;
    const refusal = readSessionClaim(
      wire({
        lease: 1,
        leaseExpiresAt: 5,
        start,
        relay: { url: RELAY_URL, token: badToken },
        takeover: null,
      }),
      's1',
    );
    expect(refusal.ok).toBe(false);
    if (!refusal.ok) {
      expect(fieldOfReason(refusal.reason)).toBe('relay.token');
      expect(refusal.reason).not.toContain(SECRET);
    }
  });
});

describe('the host follow request', () => {
  it('reads a request', () => {
    const request = { type: 'follow', from: EMPTY_RECORD_COPY_POINT };
    expect(readHostFollowRequest(wire(request))).toEqual({ ok: true, value: request });
    const later = { type: 'follow', from: { held: 3, bytes: 10, events: 4, appDocuments: 1 } };
    expect(readHostFollowRequest(wire(later))).toEqual({ ok: true, value: later });
  });

  it.each([
    ['an extra field', { type: 'follow', from: EMPTY_RECORD_COPY_POINT, extra: 1 }],
    ['another type', { type: 'unfollow', from: EMPTY_RECORD_COPY_POINT }],
    ['no from', { type: 'follow' }],
    ['a bad point', { type: 'follow', from: { held: 0, bytes: 0, events: 1, appDocuments: 0 } }],
    ['a null point', { type: 'follow', from: null }],
  ])('refuses %s', (_name, value) => {
    expect(readHostFollowRequest(wire(value)).ok).toBe(false);
  });

  it('prefixes the point reader reason with from', () => {
    const result = readHostFollowRequest(
      wire({ type: 'follow', from: { held: 0, bytes: 0, events: 1, appDocuments: 0 } }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/^`from`/);
    expect(readHostFollowRequest(null).ok).toBe(false);
  });
});
