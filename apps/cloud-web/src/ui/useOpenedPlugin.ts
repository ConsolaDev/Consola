import { useCallback, useRef, useState } from 'react';
import { askAgainIn, openedOf, previewAgainIn } from '../domain/pluginReading';
import type { OpenedPlugin } from '../domain/pluginReading';
import type { PluginFailure, PluginPreview } from '../domain/plugins';
import { pluginsService } from '../services/plugins';
import { usePoll } from './usePoll';

const READING: OpenedPlugin<never> = { kind: 'reading' };
/** Nothing asked yet, of one that is read first or is not. */
const unasked = (readsFirst: boolean) => ({
  ...{ times: 0, unfollowed: 0, settled: false },
  reads: readsFirst,
});

/**
 * A plugin someone opened: what `load` answers of it, once it was read from GitHub. It is asked to
 * be read first (`readsFirst`), or only when `load` says it was not. While it is being read, or
 * waits for a limit, the page asks again by itself (`askAgainIn`), as long as it is open and in
 * view; nothing goes on without a page asking. One that is said to be ready and then is not stops
 * after a few asks (`previewAgainIn`). `again` starts over, as the person asked, and `replace` shows
 * what a change answered.
 */
export function useOpenedPlugin<Held>({
  id,
  asks,
  readsFirst,
  at,
  load,
}: {
  /** One name for what is opened: another starts over. */
  id: string;
  /** Whether there is anything to ask: the person may look, and it can be read by opening it. */
  asks: boolean;
  readsFirst: boolean;
  at: { workspaceId: string; sourceId: string; name: string };
  load: () => Promise<{ kind: 'loaded'; held: Held } | PluginFailure>;
}): { opened: OpenedPlugin<Held>; again: () => void; replace: (held: Held) => void } {
  const [opened, setOpened] = useState<OpenedPlugin<Held>>(READING);
  const asked = useRef({ id, ...unasked(readsFirst) });

  const readNow = usePoll(`${id} ${asks}`, async (current) => {
    if (!asks) return null;
    if (asked.current.id !== id) {
      asked.current = { id, ...unasked(readsFirst) };
      setOpened(READING);
    }
    const state = asked.current;
    if (state.settled) return null;

    const settle = (next: OpenedPlugin<Held>) => {
      state.settled = true;
      setOpened(next);
      return null;
    };
    /** Loads it; null when it has to be read first. */
    const loaded = async (): Promise<OpenedPlugin<Held> | null> => {
      const answer = await load();
      if (answer.kind === 'loaded') return { kind: 'loaded', held: answer.held };
      return answer.kind === 'plugin-not-read' ? null : { kind: 'failed', failure: answer };
    };

    if (!state.reads) {
      const held = await loaded();
      if (!current()) return null;
      if (held !== null) return settle(held);
      state.reads = true;
    }
    const answer = await pluginsService.read({ id: at.workspaceId }, at.sourceId, at.name);
    if (!current()) return null;
    if (answer.kind !== 'asked') return settle({ kind: 'failed', failure: answer });
    const next = openedOf(answer.reading);
    const again = askAgainIn(answer.reading, state.times, new Date());
    state.times += 1;
    if (next !== null) {
      state.unfollowed = 0;
      if (again === null) return settle(next);
      setOpened(next);
      return again;
    }
    const held = await loaded();
    if (!current()) return null;
    if (held !== null) return settle(held);
    // It moved between the two: it is read again, a few times.
    const wait = previewAgainIn(state.unfollowed);
    state.unfollowed += 1;
    if (wait === null) return settle({ kind: 'failed', failure: { kind: 'plugin-not-read' } });
    setOpened(READING);
    return wait;
  });

  const again = useCallback(() => {
    asked.current = { ...asked.current, times: 0, unfollowed: 0, settled: false };
    setOpened(READING);
    readNow();
  }, [readNow]);
  const replace = useCallback((held: Held) => {
    asked.current = { ...asked.current, settled: true };
    setOpened({ kind: 'loaded', held });
  }, []);
  return { opened, again, replace };
}

/** A listed plugin's preview, read from GitHub first when nobody has read it lately. */
export function usePluginPreview({
  workspaceId,
  sourceId,
  name,
  asks,
}: {
  workspaceId: string;
  sourceId: string;
  name: string;
  asks: boolean;
}) {
  const load = async (): Promise<{ kind: 'loaded'; held: PluginPreview } | PluginFailure> => {
    const answer = await pluginsService.preview({ id: workspaceId }, sourceId, name);
    return answer.kind === 'loaded' ? { kind: 'loaded', held: answer.preview } : answer;
  };
  return useOpenedPlugin({
    id: `${workspaceId} ${sourceId} ${name}`,
    asks,
    readsFirst: true,
    at: { workspaceId, sourceId, name },
    load,
  });
}
