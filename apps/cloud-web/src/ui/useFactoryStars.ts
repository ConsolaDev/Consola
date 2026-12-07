import { useCallback, useEffect, useRef, useState } from 'react';
import type { NamedFactory } from '../domain/dashboardPlace';
import { starFailureLine } from '../domain/factoryMessages';
import { NO_PRESSES, pressed, settled } from '../domain/factoryStars';
import type { StarPresses } from '../domain/factoryStars';
import { factoriesService } from '../services/factories';

/** A press that did not hold: what to say, and how to send it again. */
export type StarFailure = { line: string; retry: () => void };

/** What every place that shows a star needs: the presses on their way, a failure, and a press. */
export type FactoryStars = {
  presses: StarPresses;
  failure: StarFailure | null;
  /** Stars the factory for the person (`starred`), or takes their star off it. */
  setStar: (factory: NamedFactory, starred: boolean) => void;
};

type Held = { workspaceId: string; presses: StarPresses; failure: StarFailure | null };

/**
 * The person's presses of factories' stars in the workspace the dashboard shows. A press shows at
 * once (`presses`, laid over the list with `shownWithPresses`) and is sent; once the API took it,
 * the list is read again (`reload`), and only then is the press let go, so the star never blinks
 * back to what the list said before. A press the API refused is let go at once, so the star goes
 * back to what the list says, and its failure is said until the next press.
 *
 * A factory's presses are sent one after another, so the API ends as the last press says however
 * quickly the person presses; an earlier press never lets a later one go (`settled`), and only the
 * last press of a factory says it failed. Presses made in another workspace are never shown here.
 */
export function useFactoryStars(workspaceId: string, reload: () => Promise<void>): FactoryStars {
  const [held, setHeld] = useState<Held>({ workspaceId, presses: NO_PRESSES, failure: null });
  const lastSeq = useRef(0);
  const latestOf = useRef(new Map<string, number>());
  const sending = useRef(new Map<string, Promise<void>>());
  // The workspace on screen now: an answer for another one reads no list, which would put that
  // workspace's factories in place of this one's.
  const onScreen = useRef(workspaceId);
  useEffect(() => {
    onScreen.current = workspaceId;
  }, [workspaceId]);

  /**
   * Changes what is held for this workspace. A press made here starts it over when what is held
   * is another workspace's; an answer for a workspace no longer held changes nothing.
   */
  const update = useCallback(
    (change: (held: Held) => Held, from: 'press' | 'answer') =>
      setHeld((current) => {
        if (current.workspaceId === workspaceId) return change(current);
        if (from === 'answer') return current;
        return change({ workspaceId, presses: NO_PRESSES, failure: null });
      }),
    [workspaceId],
  );

  const setStar = useCallback(
    // Named, so Try again can press it again from inside it.
    function pressStar(factory: NamedFactory, starred: boolean) {
      lastSeq.current += 1;
      const seq = lastSeq.current;
      const key = `${workspaceId}/${factory.id}`;
      latestOf.current.set(key, seq);
      const press = { starred, at: new Date().toISOString(), seq };
      update(
        (current) => ({
          ...current,
          presses: pressed(current.presses, factory.id, press),
          failure: null,
        }),
        'press',
      );

      const send = async () => {
        const answer = await factoriesService.setStar({ id: workspaceId }, factory.id, starred);
        if (answer.kind === 'done' && onScreen.current === workspaceId) await reload();
        const last = latestOf.current.get(key) === seq;
        update(
          (current) => ({
            ...current,
            presses: settled(current.presses, factory.id, seq),
            failure:
              answer.kind !== 'done' && last
                ? {
                    line: starFailureLine(factory.name, starred, answer),
                    retry: () => pressStar(factory, starred),
                  }
                : current.failure,
          }),
          'answer',
        );
      };
      const after = (sending.current.get(key) ?? Promise.resolve()).then(send, send);
      sending.current.set(key, after);
    },
    [workspaceId, reload, update],
  );

  const shown = held.workspaceId === workspaceId ? held : null;
  return { presses: shown?.presses ?? NO_PRESSES, failure: shown?.failure ?? null, setStar };
}
