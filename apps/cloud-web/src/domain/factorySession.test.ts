import { describe, expect, expectTypeOf, it } from 'vitest';
import type { paths } from './apiContract';
import { isBlankMessage, opensStartedSession } from './factorySession';
import type { FactorySessionRefusal, FactorySessionTextProblem } from './factorySession';

type Start = paths['/api/factories/{factoryId}/sessions']['post'];
type Refused = Start['responses'][400]['content']['application/json'];
type Conflict = Start['responses'][409]['content']['application/json'];

describe("the API's contract", () => {
  it('is what the page names: the problems with a message, and what a 503 says', () => {
    expectTypeOf<FactorySessionTextProblem>().toEqualTypeOf<
      Extract<Refused, { error: 'invalid_text' }>['problem']
    >();
    expectTypeOf<Start['responses'][503]['content']['application/json']['error']>().toEqualTypeOf<
      Extract<
        FactorySessionRefusal['code'],
        'no_runner' | 'github_unavailable' | 'plugins_unread' | 'not_saved'
      >
    >();
    expectTypeOf<Extract<Conflict, { error: 'no_model_key' }>>().toEqualTypeOf<{
      error: 'no_model_key';
      harness: Extract<FactorySessionRefusal, { code: 'no_model_key' }>['harness'];
    }>();
    expectTypeOf<Start['requestBody']['content']['application/json']>().toEqualTypeOf<{
      text: string;
    }>();
  });
});

describe('the box', () => {
  it('holds nothing to send while it holds only blanks', () => {
    expect(isBlankMessage('')).toBe(true);
    expect(isBlankMessage(' \n\t ')).toBe(true);
    expect(isBlankMessage(' Price it. ')).toBe(false);
  });
});

describe('a session the API started', () => {
  it('opens unless it ended at once, which the page says instead', () => {
    expect(opensStartedSession({ status: 'starting' })).toBe(true);
    expect(opensStartedSession({ status: 'running' })).toBe(true);
    expect(opensStartedSession({ status: 'failed' })).toBe(false);
  });
});
