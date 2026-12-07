import { describe, expect, it } from 'vite-plus/test';

import { keptQuestionDrafts, QUESTION_DRAFTS_KEPT, withQuestionDraft } from './questionDrafts.ts';
import type { QuestionDrafts } from './questionDrafts.ts';

const said = (customAnswer: string) => ({ scope: { customAnswer } });

describe('half-filled answers', () => {
  it('are kept by their request, the newest last', () => {
    const one = withQuestionDraft({}, 'a', said('A'));
    const both = withQuestionDraft(one, 'b', said('B'));
    expect(withQuestionDraft(both, 'a', said('A again'))).toEqual({
      b: said('B'),
      a: said('A again'),
    });
    expect(Object.keys(withQuestionDraft(both, 'a', said('A again')))).toEqual(['b', 'a']);
  });

  it('are kept for the last few requests alone', () => {
    let drafts: QuestionDrafts = {};
    for (let index = 0; index < QUESTION_DRAFTS_KEPT + 3; index += 1) {
      drafts = withQuestionDraft(drafts, `request-${index}`, said(String(index)));
    }
    expect(Object.keys(drafts)).toHaveLength(QUESTION_DRAFTS_KEPT);
    expect(drafts['request-2']).toBeUndefined();
    expect(drafts['request-3']).toEqual(said('3'));
  });

  it('go with their requests, and stay the same object while none goes', () => {
    const drafts = { a: said('A'), b: said('B') };
    expect(keptQuestionDrafts(drafts, new Set(['a', 'b', 'c']))).toBe(drafts);
    expect(keptQuestionDrafts(drafts, new Set(['b']))).toEqual({ b: said('B') });
  });
});
