/**
 * What a failed row says and offers, read from its failure and the thread it is in. Pure: the rows
 * (`notices.tsx`) draw what this answers.
 */
import type {
  OrchestrationV2ProviderFailure,
  OrchestrationV2ThreadProjection,
  RunId,
  TurnItemId,
} from '@consola/conversation';
import { isProviderSignedOut } from '@consola/conversation';
import { getProviderClient } from '@consola/conversation-client/provider-clients';
import {
  latestExecutedRun,
  latestRootProviderFailureItem,
} from '@consola/conversation/orchestrationV2ThreadError';

/** The failure that ended the thread's latest run: its row, and the run to send again. */
export interface CurrentFailure {
  readonly itemId: TurnItemId;
  readonly runId: RunId;
  /** The agent that failed, as people know it ("Claude"), when the thread says whose it was. */
  readonly agent?: string | undefined;
}

/** What a row calls an agent it does not know the name of. */
export const UNNAMED_AGENT = 'The agent';

/**
 * The thread's current failure: the last error of its latest executed run, when that run failed.
 * Null once another run started, whatever became of it, so a row stops offering a way on the
 * moment the person has moved on; a subagent's error is never current, since it ended no run.
 */
export function currentFailure(
  projection: Pick<
    OrchestrationV2ThreadProjection,
    'runs' | 'turnItems' | 'providerThreads'
  > | null,
): CurrentFailure | null {
  if (projection === null) return null;
  const run = latestExecutedRun(projection.runs);
  const item = latestRootProviderFailureItem(run, projection.turnItems);
  if (run === null || item === null) return null;
  const driver = projection.providerThreads.find(
    (thread) => thread.id === item.providerThreadId,
  )?.driver;
  return { itemId: item.id, runId: run.id, agent: getProviderClient(driver)?.label };
}

/**
 * Whether sending the message again may work: signing in fixes a signed-out agent, a lost
 * connection may be back, and some failures say so themselves. Never a usage limit, whose way on
 * is the composer's strip.
 */
export function mayTryAgain(failure: OrchestrationV2ProviderFailure): boolean {
  if (failure.class === 'usage_limit') return false;
  return (
    isProviderSignedOut(failure) ||
    failure.class === 'transport_error' ||
    failure.retryable === true
  );
}

/** A piece of a failure's message: words, or a `span` the host put between backticks. */
export interface FailureText {
  readonly code: boolean;
  readonly text: string;
}

/**
 * A failure's message as the row draws it, its backticked spans told apart. Never Markdown: the
 * message can carry a provider's own words, and the row draws every piece as plain text.
 */
export function failureText(message: string): readonly FailureText[] {
  const pieces: FailureText[] = [];
  let at = 0;
  for (const match of message.matchAll(/`([^`\n]+)`/g)) {
    if (match.index > at) pieces.push({ code: false, text: message.slice(at, match.index) });
    pieces.push({ code: true, text: match[1] ?? '' });
    at = match.index + match[0].length;
  }
  if (at < message.length) pieces.push({ code: false, text: message.slice(at) });
  return pieces;
}
