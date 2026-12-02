import type { OrchestrationV2ThreadProjection } from '@consola/conversation';
import * as DateTime from 'effect/DateTime';
import type { ThreadFacts } from '../domain/runFacts';

/*
 * What a thread says of how it ran, read from its projection, live or from its record: the model
 * its turns were set to and reported, how many there were and how long they took, what they used,
 * and what its context holds. Only the thread's own turns count: those of the harness's subagents,
 * which a projection may hold too, belong to no attempt of a run.
 */

type Projection = Pick<OrchestrationV2ThreadProjection, 'runs' | 'providerTurns' | 'subagents'>;
type Turn = Projection['providerTurns'][number];

/** A turn still under way has not reported what it used. */
const hasEnded = (turn: Turn): boolean => turn.status !== 'pending' && turn.status !== 'running';

/** The thread's own turns, in the order they started. */
function turnsOf(projection: Projection): Turn[] {
  const startOf = (turn: Turn) =>
    turn.startedAt === null ? Number.POSITIVE_INFINITY : DateTime.toEpochMillis(turn.startedAt);
  return projection.providerTurns
    .filter((turn) => turn.runAttemptId !== null)
    .sort((a, b) => startOf(a) - startOf(b) || a.ordinal - b.ordinal);
}

/** What the ended turns used together; null while none has said. */
function tokensOf(turns: readonly Turn[]): ThreadFacts['tokens'] {
  let input = 0;
  let cached = 0;
  let output = 0;
  let known = false;
  let atLeast = false;
  for (const turn of turns) {
    const usage = turn.turnTokenUsage;
    // A command of the CLI's own is no model work, and its counts are of something else.
    if (!hasEnded(turn) || usage?.localCommand === true) continue;
    if (usage === undefined || usage.usageStatus === 'unavailable') {
      atLeast = true;
      continue;
    }
    known = true;
    input += (usage.inputTokens ?? 0) + (usage.otherUsage?.inputTokens ?? 0);
    cached += usage.cachedInputTokens ?? 0;
    output += (usage.outputTokens ?? 0) + (usage.otherUsage?.outputTokens ?? 0);
    const left = usage.hasSubagents && usage.otherUsage === undefined;
    if (usage.usageStatus === 'partial' || left) atLeast = true;
  }
  return known ? { input, cached, output, atLeast } : null;
}

export function threadFactsOf(projection: Projection): ThreadFacts {
  const runs = [...projection.runs].sort((a, b) => a.ordinal - b.ordinal);
  const started = runs.filter((run) => run.startedAt !== null);
  const newest = started.at(-1) ?? runs.at(-1);
  const turns = turnsOf(projection);

  let endedMs = 0;
  let runningSince: string | null = null;
  for (const run of started) {
    const from = run.workStartedAt ?? run.startedAt;
    if (from === null) continue;
    if (run.completedAt === null) runningSince = DateTime.formatIso(from);
    else {
      endedMs += Math.max(
        0,
        DateTime.toEpochMillis(run.completedAt) - DateTime.toEpochMillis(from),
      );
    }
  }

  const reported = turns.flatMap((turn) => (turn.model === undefined ? [] : [turn.model]));
  const context = turns.flatMap((turn) => (turn.tokenUsage ? [turn.tokenUsage] : [])).at(-1);
  return {
    setTo: newest
      ? {
          model: newest.modelSelection.model,
          options: (newest.modelSelection.options ?? []).map(({ id, value }) => ({ id, value })),
        }
      : null,
    ranOn: [...new Set(reported.reverse())],
    turns: started.length,
    worked: { endedMs, runningSince },
    tokens: tokensOf(turns),
    context: context ? { used: context.usedTokens, max: context.maxTokens ?? null } : null,
    subagents: projection.subagents.filter(({ origin }) => origin === 'provider_native').length,
  };
}
