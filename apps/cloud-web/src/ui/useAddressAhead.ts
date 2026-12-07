import { useCallback, useEffect, useRef, useState } from 'react';
import { ADDRESS_AHEAD_REFRESH_MS, addressAfterRead } from '../domain/connections';
import { onPageVisibilityChange } from '../services/pageVisibility';

/**
 * The address a link opens in a new tab, read before the press: Safari opens a new tab only within
 * the press itself, never after an answer is awaited, so the link must hold its address already.
 * Read as soon as `read` is given (null reads nothing), again, quietly, as the page comes back
 * into view, after each use (`again`) and every few minutes, since the API signs it for ten.
 * `answer` is null until the first read lands, so the link is drawn waiting meanwhile.
 */
export function useAddressAhead<Answer extends { kind: string }>(
  read: (() => Promise<Answer>) | null,
): { answer: Answer | null; again: () => Promise<void> } {
  // Kept with the read it answers, so a new read shows nothing of the last one's.
  const [held, setHeld] = useState<{ read: () => Promise<Answer>; answer: Answer } | null>(null);
  const asked = useRef(0);

  const fetchAddress = useCallback(
    async (quiet: boolean) => {
      if (read === null) return;
      const at = ++asked.current;
      const answer = await read();
      if (at !== asked.current) return;
      setHeld((last) => ({
        read,
        answer: quiet && last?.read === read ? addressAfterRead(last.answer, answer) : answer,
      }));
    },
    [read],
  );

  useEffect(() => {
    if (read === null) return;
    void fetchAddress(false);
    const timer = setInterval(() => void fetchAddress(true), ADDRESS_AHEAD_REFRESH_MS);
    const stop = onPageVisibilityChange((visible) => {
      if (visible) void fetchAddress(true);
    });
    return () => {
      asked.current++;
      clearInterval(timer);
      stop();
    };
  }, [read, fetchAddress]);

  const again = useCallback(() => fetchAddress(true), [fetchAddress]);
  return { answer: held !== null && held.read === read ? held.answer : null, again };
}
