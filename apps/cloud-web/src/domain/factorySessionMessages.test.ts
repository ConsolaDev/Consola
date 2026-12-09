import { describe, expect, it } from 'vitest';
import { FACTORY_SESSION_TEXT_MAX } from './factorySession';
import type { FactorySessionRefusal } from './factorySession';
import {
  factorySessionFailedWords,
  factorySessionRefusalWords,
  messagePlaceholder,
  NEW_SESSION_NOTE,
  PRIVATE_CHIP,
  START_NOT_HANDED_WORDS,
  startEndedWords,
} from './factorySessionMessages';

describe('the box', () => {
  it('asks for a message to the factory, private to the person, a session of its own', () => {
    expect(messagePlaceholder('Code review')).toBe('Message Code review…');
    expect(PRIVATE_CHIP).toBe('Private to you');
    expect(NEW_SESSION_NOTE).toBe('A new session, its own run');
  });

  it('says a session that ended at once could not be handed to the runner', () => {
    expect(START_NOT_HANDED_WORDS).toContain('Try again');
  });

  it('says why a session that ended at once did, in the API’s words when its servers are why', () => {
    const told = 'Consola could not give this run its way to its MCP servers. Try again.';
    expect(startEndedWords({ errorCode: 'connections_unresolved', error: told })).toBe(told);
    expect(startEndedWords({ errorCode: 'runner_unreachable', error: null })).toBe(
      START_NOT_HANDED_WORDS,
    );
    expect(startEndedWords({ errorCode: 'connections_unresolved', error: null })).toBe(
      START_NOT_HANDED_WORDS,
    );
  });
});

describe('the sentences', () => {
  it('say every refusal in its own words, naming the factory where it helps', () => {
    const said = (refusal: FactorySessionRefusal) =>
      factorySessionRefusalWords(refusal, 'Code review');
    expect(said({ code: 'invalid_text', problem: 'empty' })).toBe('Write a message first.');
    expect(said({ code: 'invalid_text', problem: 'too_long' })).toBe(
      `That message is too long. Keep it to ${FACTORY_SESSION_TEXT_MAX.toLocaleString('en-US')} characters.`,
    );
    expect(said({ code: 'invalid_text', problem: 'invalid' })).toContain('can’t be sent');
    expect(said({ code: 'factory_not_found' })).toContain('deleted, or moved');
    expect(said({ code: 'no_orchestrator' })).toContain('Code review has no orchestrator');
    expect(said({ code: 'connections_unresolved', message: 'Linear is not connected.' })).toBe(
      'Linear is not connected.',
    );
    expect(said({ code: 'agent_run_invalid' })).toContain('Code review’s files');
    expect(said({ code: 'repository_not_offered' })).toContain('Code review’s repository');
    expect(said({ code: 'repository_not_offered' })).toContain('GitHub connection');
    expect(said({ code: 'harness_not_offered' })).toBe(
      'No runner runs the harness Code review’s orchestrator runs on right now, so this can’t start.',
    );
    expect(said({ code: 'no_runner' })).toContain('No runner of Consola’s pool is online');
    expect(said({ code: 'plugins_unread' })).toBe(
      'The plugins installed for this workspace couldn’t be read, so nothing started. Try again.',
    );
    expect(said({ code: 'no_model_key', harness: 'claude' })).toBe(
      'This workspace has no Claude Code key. An owner or admin can add one in Settings › Model keys.',
    );
    expect(said({ code: 'no_model_key', harness: 'codex' })).toContain('has no Codex key');
    expect(said({ code: 'github_unavailable' })).toBe(
      'GitHub didn’t answer. Try again in a moment.',
    );
    expect(said({ code: 'not_saved' })).toBe(
      'This session couldn’t be saved, so nothing started. Try again.',
    );
  });

  it('say the refusals every page shares as every page does', () => {
    expect(factorySessionFailedWords({ kind: 'signed-out' })).toContain('signed out');
  });
});
