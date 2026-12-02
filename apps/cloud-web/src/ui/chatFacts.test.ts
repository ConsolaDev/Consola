import { describe, expect, it } from 'vitest';
import type { ThreadFacts } from '../domain/runFacts';
import { chatFactsOf } from './chatFacts';

/*
 * How a run ran, as its chat tells its page: the thread's facts as they are, and the model's name,
 * level and speed as a running session's host lists them, read as the composer's model picker
 * reads them. The models are cut to what is read of them, in the shapes Claude's and Codex's
 * harnesses list (`ClaudeModelCatalog`, `CodexProvider`).
 */

type Read = Parameters<typeof chatFactsOf>[0];

const effort = {
  id: 'effort',
  label: 'Reasoning',
  type: 'select',
  options: [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium', isDefault: true },
    { id: 'high', label: 'High' },
  ],
};
const opus = {
  slug: 'claude-opus-5-5',
  name: 'Claude Opus 5.5',
  capabilities: {
    optionDescriptors: [
      effort,
      { id: 'ultracode', label: 'Ultracode', type: 'boolean' },
      { id: 'fastMode', label: 'Fast Mode', type: 'boolean' },
    ],
  },
};
const haiku = { slug: 'claude-haiku-5', name: 'Claude Haiku 5', capabilities: null };
const astra = {
  slug: 'gpt-6-astra',
  name: 'GPT-6 Astra',
  capabilities: {
    optionDescriptors: [
      {
        id: 'serviceTier',
        label: 'Service Tier',
        type: 'select',
        options: [
          { id: 'default', label: 'Standard', isDefault: true },
          { id: 'priority', label: 'Fast' },
        ],
      },
    ],
  },
};

const claude = {
  instanceId: 'claude',
  driver: 'claudeAgent',
  displayName: 'Claude',
  version: '2.4.1',
  models: [opus, haiku],
};

const facts: ThreadFacts = {
  setTo: { model: 'claude-opus-5-5', options: [] },
  ranOn: ['claude-opus-5-5'],
  turns: 1,
  worked: { endedMs: 4000, runningSince: null },
  tokens: null,
  context: null,
  subagents: 0,
};

const view = (over: Record<string, unknown> = {}): Read =>
  ({
    facts,
    provider: claude,
    threadModel: { instanceId: 'claude', model: 'claude-opus-5-5' },
    runtimeMode: 'full-access',
    record: null,
    ...over,
  }) as unknown as Read;

describe('chatFactsOf', () => {
  it('says the harness’s version, the model as its host names it, and the access mode in words', () => {
    expect(chatFactsOf(view())).toEqual({
      thread: facts,
      version: '2.4.1',
      model: {
        slug: 'claude-opus-5-5',
        name: 'Claude Opus 5.5',
        // Nothing set a level: the one its harness lists as the default, not chosen.
        effort: { label: 'Medium', chosen: false },
        speed: 'Standard',
        ultracode: false,
      },
      access: { label: 'Full access', description: 'Allow commands and edits without prompts.' },
      lost: false,
    });
  });

  it('reads the level, the speed and Ultracode the thread chose', () => {
    const chosen = view({
      threadModel: {
        instanceId: 'claude',
        model: 'claude-opus-5-5',
        options: [
          { id: 'effort', value: 'high' },
          { id: 'fastMode', value: true },
          { id: 'ultracode', value: true },
        ],
      },
    });
    expect(chatFactsOf(chosen).model).toMatchObject({
      effort: { label: 'High', chosen: true },
      speed: 'Fast',
      ultracode: true,
    });
  });

  it('has no level or speed for a model that offers none, and a tier for one that offers it', () => {
    const plain = view({ threadModel: { instanceId: 'claude', model: 'claude-haiku-5' } });
    expect(chatFactsOf(plain).model).toEqual({
      slug: 'claude-haiku-5',
      name: 'Claude Haiku 5',
      effort: null,
      speed: null,
      ultracode: false,
    });
    const codex = view({
      provider: { ...claude, driver: 'codex', models: [astra] },
      threadModel: { instanceId: 'codex', model: 'gpt-6-astra', options: [] },
    });
    expect(chatFactsOf(codex).model).toMatchObject({ effort: null, speed: 'Standard' });
  });

  it('names no model the host does not list, and nothing of a host not heard from', () => {
    expect(
      chatFactsOf(view({ threadModel: { instanceId: 'claude', model: 'my-own-model' } })).model,
    ).toBeNull();
    expect(chatFactsOf(view({ provider: null }))).toMatchObject({ version: null, model: null });
    expect(chatFactsOf(view({ runtimeMode: null })).access).toBeNull();
  });

  it('says the conversation is lost only when its record says so and the thread was never read', () => {
    const problem = { tone: 'problem', words: 'Not kept.', retry: true, detail: null };
    expect(chatFactsOf(view({ facts: null, record: problem })).lost).toBe(true);
    // A page that followed the run live keeps what it read.
    expect(chatFactsOf(view({ record: problem })).lost).toBe(false);
    const reading = { tone: 'reading', words: 'Reading…', retry: false, detail: null };
    expect(chatFactsOf(view({ facts: null, record: reading })).lost).toBe(false);
  });
});
