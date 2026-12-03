/**
 * The half-filled answers to what an agent asked, which an app may keep itself, as it keeps the
 * message's draft (`draft.ts`): by the request that asked, so a card drawn again holds what the
 * person chose and typed. Every change is an updater. Only the last few requests' are kept.
 */
import type { PendingUserInputDraftAnswer } from '@consola/conversation-client/state/pending-user-input';

/** One request's answer so far, by its questions' ids. */
export type QuestionDraft = Readonly<Record<string, PendingUserInputDraftAnswer>>;

/** The answers so far, by their requests' ids: the one changed last comes last. */
export type QuestionDrafts = Readonly<Record<string, QuestionDraft>>;

export type QuestionDraftsUpdate = (current: QuestionDrafts) => QuestionDrafts;

export const NO_QUESTION_DRAFTS: QuestionDrafts = {};

/** How many requests' answers are kept; the ones changed least recently go. */
export const QUESTION_DRAFTS_KEPT = 16;

export function withQuestionDraft(
  drafts: QuestionDrafts,
  requestId: string,
  draft: QuestionDraft,
): QuestionDrafts {
  const others = Object.entries(drafts).filter(([id]) => id !== requestId);
  return Object.fromEntries([...others, [requestId, draft] as const].slice(-QUESTION_DRAFTS_KEPT));
}

/** Those whose request still waits for an answer: the same object when every one does. */
export function keptQuestionDrafts(
  drafts: QuestionDrafts,
  waiting: ReadonlySet<string>,
): QuestionDrafts {
  const entries = Object.entries(drafts);
  const kept = entries.filter(([requestId]) => waiting.has(requestId));
  return kept.length === entries.length ? drafts : Object.fromEntries(kept);
}
