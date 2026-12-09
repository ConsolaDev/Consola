import { useCallback, useEffect, useRef, useState } from 'react';
import type { FactoriesState } from '../domain/factories';
import { factoriesService } from '../services/factories';

/**
 * The factories the person sees in the workspace, and the teams the API lists for them, read
 * once for the dashboard: the panel lists them and a factory's page shows one, so the two
 * always agree. `reload` reads them again, after any create, rename, move or star. Only the
 * latest read's answer is shown, and a list read for another workspace never is.
 *
 * `reload` resolves once the list on screen is one read after it began: its own read's, or, when
 * a later read took its place, that one's, which began later and so holds as much. So a change
 * that waits for it (a star's press, `useFactoryStars`) never lets go before the list shows it.
 */
export function useFactories(workspaceId: string): {
  state: FactoriesState | null;
  reload: () => Promise<void>;
} {
  const [loaded, setLoaded] = useState<{ workspaceId: string; state: FactoriesState } | null>(null);
  const latest = useRef(0);
  const newestRead = useRef<Promise<void>>(Promise.resolve());

  const reload = useCallback(async () => {
    const asked = ++latest.current;
    const read = factoriesService.loadFactories({ id: workspaceId }).then((state) => {
      if (asked === latest.current) setLoaded({ workspaceId, state });
    });
    newestRead.current = read;
    let waited: Promise<void> = read;
    await waited;
    // A read begun since took this one's place: the list shows once that one lands.
    while (newestRead.current !== waited) {
      waited = newestRead.current;
      await waited;
    }
  }, [workspaceId]);

  useEffect(() => {
    void reload();
    return () => {
      latest.current++;
    };
  }, [reload]);

  return { state: loaded?.workspaceId === workspaceId ? loaded.state : null, reload };
}
