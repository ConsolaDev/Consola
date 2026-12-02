import { useCallback, useEffect, useRef, useState } from 'react';
import { READING_START, readAnswered, readAsked, readReplaced } from '../domain/reading';
import type { Reading } from '../domain/reading';

/**
 * Reads one thing as a page mounts, and keeps its answer. `reload` reads it again: loud for the
 * person's Try again, quiet (`true`) for the page's own read after a change, which keeps what is
 * shown when Consola Cloud does not answer. `replace` shows what a change answered. `read` must
 * stay the same function while it reads the same thing.
 */
export function useReading<Answer extends { kind: string }>(read: () => Promise<Answer>) {
  const reading = useRef<Reading<Answer>>(READING_START);
  const [state, setState] = useState<Reading<Answer>['shown']>(null);

  const apply = useCallback((next: Reading<Answer>) => {
    reading.current = next;
    setState(next.shown);
  }, []);

  const reload = useCallback(
    async (quiet = false) => {
      reading.current = readAsked(reading.current);
      const { asked } = reading.current;
      const answer = await read();
      apply(readAnswered(reading.current, asked, answer, quiet));
    },
    [read, apply],
  );

  const replace = useCallback(
    (answer: Answer) => apply(readReplaced(reading.current, answer)),
    [apply],
  );

  useEffect(() => {
    void reload();
    // A read asked after this one, never run, drops whatever is still in flight.
    return () => {
      reading.current = readAsked(reading.current);
    };
  }, [reload]);

  return { state, reload, replace };
}
