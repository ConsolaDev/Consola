import * as DateTime from 'effect/DateTime';
import { describe, expect, it } from 'vitest';
import { threadFactsOf } from './threadFacts';

/*
 * What a thread says of how it ran. The turns here are cut to what is read of them, in the shapes
 * two real agent runs' records hold (Claude's, 2026-11-30 and 2026-12-02).
 */

const at = (second: number) => DateTime.makeUnsafe(Date.UTC(2026, 11, 2, 10, 0, second));

const run = (ordinal: number, more: Record<string, unknown> = {}) => ({
  id: `run-${ordinal}`,
  ordinal,
  status: 'completed',
  modelSelection: { instanceId: 'claudeAgent', model: 'claude-sonnet-5-5' },
  startedAt: at(ordinal * 10),
  completedAt: at(ordinal * 10 + 4),
  ...more,
});

const usage = (input: number, output: number, more: Record<string, unknown> = {}) => ({
  usageScope: 'main_agent',
  usageStatus: 'complete',
  inputTokens: input,
  cachedInputTokens: 100,
  outputTokens: output,
  hasSubagents: false,
  otherUsage: { inputTokens: 0, outputTokens: 0 },
  ...more,
});

const turn = (ordinal: number, more: Record<string, unknown> = {}) => ({
  id: `turn-${ordinal}`,
  ordinal,
  runAttemptId: `attempt-${ordinal}`,
  status: 'completed',
  startedAt: at(ordinal * 10),
  completedAt: at(ordinal * 10 + 4),
  model: 'claude-sonnet-5-5',
  tokenUsage: { usedTokens: 20_000 + ordinal, maxTokens: 1_000_000, updatedAt: '' },
  turnTokenUsage: usage(1000, 50),
  ...more,
});

const read = (more: Record<string, unknown> = {}) =>
  threadFactsOf({
    runs: [],
    providerTurns: [],
    subagents: [],
    ...more,
  });

describe('threadFactsOf', () => {
  it('says nothing ran of a thread with no turn', () => {
    expect(read()).toEqual({
      setTo: null,
      ranOn: [],
      turns: 0,
      worked: { endedMs: 0, runningSince: null },
      tokens: null,
      context: null,
      subagents: 0,
    });
  });

  it('adds up its turns, and says the model they reported and the last one’s context', () => {
    expect(read({ runs: [run(2), run(1)], providerTurns: [turn(2), turn(1)] })).toEqual({
      setTo: { model: 'claude-sonnet-5-5', options: [] },
      ranOn: ['claude-sonnet-5-5'],
      turns: 2,
      worked: { endedMs: 8000, runningSince: null },
      tokens: { input: 2000, cached: 200, output: 100, atLeast: false },
      context: { used: 20_002, max: 1_000_000 },
      subagents: 0,
    });
  });

  it('reads the newest turn’s model and options, and lists the models that answered newest first', () => {
    const facts = read({
      runs: [
        run(1),
        run(2, {
          modelSelection: {
            instanceId: 'claudeAgent',
            model: 'claude-opus-5-5',
            options: [{ id: 'effort', value: 'high' }],
          },
        }),
      ],
      providerTurns: [turn(1), turn(2, { model: 'claude-opus-5-5' }), turn(3)],
    });
    expect(facts.setTo).toEqual({
      model: 'claude-opus-5-5',
      options: [{ id: 'effort', value: 'high' }],
    });
    expect(facts.ranOn).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
  });

  it('counts a turn under way from its start, and its tokens only once it ends', () => {
    const facts = read({
      runs: [run(1), run(2, { status: 'running', completedAt: null })],
      providerTurns: [
        turn(1),
        turn(2, { status: 'running', completedAt: null, turnTokenUsage: undefined }),
      ],
    });
    expect(facts.turns).toBe(2);
    expect(facts.worked).toEqual({ endedMs: 4000, runningSince: '2026-12-02T10:00:20.000Z' });
    expect(facts.tokens).toEqual({ input: 1000, cached: 100, output: 50, atLeast: false });
    // Its context is said as it runs.
    expect(facts.context).toEqual({ used: 20_002, max: 1_000_000 });
  });

  it('does not count a message still queued as a turn', () => {
    const facts = read({
      runs: [run(1), run(2, { status: 'queued', startedAt: null, completedAt: null })],
      providerTurns: [turn(1)],
    });
    expect(facts.turns).toBe(1);
    expect(facts.setTo?.model).toBe('claude-sonnet-5-5');
  });

  it('says the least a run used when a turn did not report all of it', () => {
    const tokensOf = (more: Record<string, unknown>) =>
      read({ runs: [run(1), run(2)], providerTurns: [turn(1), turn(2, more)] }).tokens;
    expect(
      tokensOf({
        status: 'cancelled',
        turnTokenUsage: { usageScope: 'main_agent', usageStatus: 'unavailable' },
      }),
    ).toEqual({ input: 1000, cached: 100, output: 50, atLeast: true });
    expect(tokensOf({ turnTokenUsage: usage(10, 5, { usageStatus: 'partial' }) })).toMatchObject({
      input: 1010,
      atLeast: true,
    });
    // Its subagents' use was not reported.
    expect(
      tokensOf({ turnTokenUsage: usage(10, 5, { hasSubagents: true, otherUsage: undefined }) }),
    ).toMatchObject({ atLeast: true });
    // Its subagents' use was.
    expect(
      tokensOf({
        turnTokenUsage: usage(10, 5, {
          hasSubagents: true,
          otherUsage: { inputTokens: 7, outputTokens: 3 },
        }),
      }),
    ).toEqual({ input: 1017, cached: 200, output: 58, atLeast: false });
  });

  it('leaves out a command of the CLI’s own, and what subagents did in turns of their own', () => {
    expect(
      read({
        runs: [run(1)],
        providerTurns: [
          turn(1),
          turn(2, { turnTokenUsage: usage(9, 9, { localCommand: true }) }),
          turn(3, { runAttemptId: null, model: 'claude-haiku-5' }),
        ],
      }),
    ).toMatchObject({
      ranOn: ['claude-sonnet-5-5'],
      tokens: { input: 1000, output: 50, atLeast: false },
    });
  });

  it('counts the harness’s own subagents, never the tasks Consola started', () => {
    expect(
      read({
        subagents: [{ origin: 'provider_native' }, { origin: 'app_owned' }],
      }).subagents,
    ).toBe(1);
  });
});
