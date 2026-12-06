import { randomBytes } from 'node:crypto';
import type { AgentRun } from '@consola/runner-protocol';
import { describe, expect, it } from 'vitest';
import { createSecretSealer } from '../adapters/sealing/secretSealer.js';
import type { Sealed } from '../domain/slack.js';
import { openRunRelay, sealRunRelay } from './runRelay.js';

const keyOf = () => randomBytes(32).toString('base64');
const secrets = createSecretSealer(keyOf(), 'SESSION_SECRETS_KEY');

/** A run token's shape: 64 base64url letters. One for each of two agents. */
const RELAY_TOKEN = `SprocketRelay${'k'.repeat(51)}`;
const OTHER_TOKEN = `SprocketOther${'j'.repeat(51)}`;

const RUN: AgentRun = {
  agent: 'orchestrator',
  prompt: 'Review pull request 12.',
  agents: [{ name: 'reviewer', description: 'Reviews a diff', instructions: 'Review it.' }],
  files: [{ path: 'factory.yml', content: 'version: 1\n' }],
};

const WITH_RELAY: AgentRun = {
  ...RUN,
  relay: {
    url: 'https://relay.sprocket.dev',
    agents: [
      { agent: 'orchestrator', token: RELAY_TOKEN, servers: ['tracker'] },
      { agent: 'reviewer', token: OTHER_TOKEN, servers: ['tracker', 'docs'] },
    ],
  },
};

describe("an agent run's relay, kept on its lease", () => {
  it('is sealed apart from the run, so no token is kept in the clear', () => {
    const kept = sealRunRelay(secrets, WITH_RELAY);
    expect(kept.agentRun).toEqual(RUN);
    expect(kept.relay).not.toBeNull();
    const stored = JSON.stringify(kept);
    for (const token of [RELAY_TOKEN, OTHER_TOKEN]) expect(stored).not.toContain(token);
  });

  it('is opened for a claim into the run it was queued as', () => {
    const kept = sealRunRelay(secrets, WITH_RELAY);
    expect(openRunRelay(secrets, kept.agentRun, kept.relay)).toEqual({
      ok: true,
      agentRun: WITH_RELAY,
    });
  });

  it('keeps a run with no relay, and a person’s session, as they are', () => {
    expect(sealRunRelay(secrets, RUN)).toEqual({ agentRun: RUN, relay: null });
    expect(sealRunRelay(null, RUN)).toEqual({ agentRun: RUN, relay: null });
    expect(sealRunRelay(secrets, null)).toEqual({ agentRun: null, relay: null });
    expect(openRunRelay(secrets, RUN, null)).toEqual({ ok: true, agentRun: RUN });
    expect(openRunRelay(null, null, null)).toEqual({ ok: true, agentRun: null });
  });

  it('is never queued with no key to seal it', () => {
    expect(() => sealRunRelay(null, WITH_RELAY)).toThrow(/SESSION_SECRETS_KEY/);
  });

  it('cannot be opened under another key, with none, changed, or no run beside it', () => {
    const kept = sealRunRelay(secrets, WITH_RELAY);
    const other = createSecretSealer(keyOf(), 'SESSION_SECRETS_KEY');
    expect(openRunRelay(other, kept.agentRun, kept.relay)).toEqual({ ok: false });
    expect(openRunRelay(null, kept.agentRun, kept.relay)).toEqual({ ok: false });
    expect(openRunRelay(secrets, null, kept.relay)).toEqual({ ok: false });
    const changed = `${kept.relay ?? ''}x` as Sealed;
    expect(openRunRelay(secrets, kept.agentRun, changed)).toEqual({ ok: false });
  });

  it('is refused when what it opens to is no relay the protocol reads', () => {
    const notJson = secrets.seal('not json');
    expect(openRunRelay(secrets, RUN, notJson)).toEqual({ ok: false });
    const noToken = secrets.seal(
      JSON.stringify({ url: 'https://relay.sprocket.dev', agents: [{ agent: 'x', servers: [] }] }),
    );
    expect(openRunRelay(secrets, RUN, noToken)).toEqual({ ok: false });
  });
});
