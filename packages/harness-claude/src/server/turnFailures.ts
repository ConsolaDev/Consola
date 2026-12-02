// What Claude's adapter refuses before it reads a turn's prompt. t3's server named these errors in
// its turn start (`orchestration-v2/ProviderTurnStartService.ts`); the orchestration names no
// harness (42.14), so the host hands this in as part of its `ProviderTurnFailures`.
import * as ProviderAdapter from '@consola/harness-core/server/ProviderAdapter';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';

import { CLAUDE_PROVIDER, CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL } from './ClaudeAdapterV2.ts';

/**
 * Claude refuses these before it reads the prompt: replacing a process running background work,
 * launch arguments whose appended system prompt or settings cannot be read, MCP registration that
 * never answers while the query opens, or an MCP server the session must have that did not connect.
 */
const PROMPT_REFUSAL_TAGS = [
  'ClaudeBackgroundWorkBlocksQueryReplacementError',
  'ClaudeAppendSystemPromptFileError',
  'ClaudeAppendSystemPromptMissingValueError',
  'ClaudeSettingsLaunchArgError',
  'ClaudeMcpRegistrationTimeoutError',
  'ClaudeMcpServersUnavailableError',
] as const;

const isProviderAdapterProtocolError = Schema.is(ProviderAdapter.ProviderAdapterProtocolError);

/**
 * Whether `error` (one error, not its causes) is Claude refusing a turn before it read the prompt:
 * one of its refusals above, or a query that ended before the turn attached (such as a rejected
 * resume point), which never received the prompt either.
 */
export const claudeRefusedBeforePrompt = (error: unknown): boolean =>
  PROMPT_REFUSAL_TAGS.some((tag) => Predicate.isTagged(error, tag)) ||
  (isProviderAdapterProtocolError(error) &&
    error.driver === CLAUDE_PROVIDER &&
    error.detail === CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL);
