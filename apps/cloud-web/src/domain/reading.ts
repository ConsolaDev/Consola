/**
 * A page's reads of one thing, in order: the last answer it shows, `stale` when a later quiet read
 * did not answer and the answer stayed, and the number of the latest read asked, the only one whose
 * answer is shown.
 */
export type Reading<Answer> = {
  shown: { answer: Answer; stale: boolean } | null;
  asked: number;
};

/** Nothing read yet, and nothing asked. */
export const READING_START = { shown: null, asked: 0 } as const;

/** A read is asked: from now on only its answer is shown, and any asked before it is dropped. */
export function readAsked<Answer>(reading: Reading<Answer>): Reading<Answer> {
  return { ...reading, asked: reading.asked + 1 };
}

/**
 * A read answered. It is shown only when it is the latest asked. A quiet read (the page's own,
 * after a change) that found Consola Cloud not answering keeps what is shown, marked `stale`, so
 * a moment's outage never empties a page; one the person asked for shows what it found.
 */
export function readAnswered<Answer extends { kind: string }>(
  reading: Reading<Answer>,
  asked: number,
  answer: Answer,
  quiet: boolean,
): Reading<Answer> {
  if (asked !== reading.asked) return reading;
  const { shown } = reading;
  if (quiet && shown?.answer.kind === 'loaded' && answer.kind === 'unavailable') {
    return { ...reading, shown: { ...shown, stale: true } };
  }
  return { ...reading, shown: { answer, stale: false } };
}

/**
 * What a page shows of the one thing it is about now (`of`), for a read that goes on from one thing to
 * another: nothing, while what was answered last is another's.
 */
export function shownOf<Answer>(
  shown: Reading<{ of: string | null; answer: Answer }>['shown'],
  of: string | null,
): Reading<Answer>['shown'] {
  if (shown === null || of === null || shown.answer.of !== of) return null;
  return { answer: shown.answer.answer, stale: shown.stale };
}

/**
 * An answer a change brought (a refresh, an update), shown at once. A read in flight may have been
 * answered before the change, so it is dropped.
 */
export function readReplaced<Answer>(reading: Reading<Answer>, answer: Answer): Reading<Answer> {
  return { shown: { answer, stale: false }, asked: reading.asked + 1 };
}
