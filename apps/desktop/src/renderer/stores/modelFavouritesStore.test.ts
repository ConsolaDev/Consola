import { beforeEach, describe, expect, it, vi } from 'vitest';

// Node runs these with web storage off (vitest.config.ts), so the store would persist nowhere. A
// Map stands in, as in sidePanelStore.test.ts, so what the store writes can be read back.
const { storage } = vi.hoisted(() => {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  return { storage: data };
});

import { FAVOURITES_KEPT } from '@consola/conversation-ui';
import {
  MODEL_FAVOURITES_STORAGE_KEY,
  mergeModelFavourites,
  partializeModelFavourites,
  useModelFavouritesStore,
} from './modelFavouritesStore';

const state = () => useModelFavouritesStore.getState();

beforeEach(() => {
  storage.clear();
  useModelFavouritesStore.setState(useModelFavouritesStore.getInitialState(), true);
});

describe("the models starred in a conversation's picker", () => {
  it('are none at first, and kept in this window’s storage as they change', () => {
    expect(state().favourites).toEqual([]);
    state().setFavourites([{ driver: 'claudeAgent', model: 'claude-opus-5-5' }]);
    expect(state().favourites).toEqual([{ driver: 'claudeAgent', model: 'claude-opus-5-5' }]);
    const written = JSON.parse(storage.get(MODEL_FAVOURITES_STORAGE_KEY) ?? 'null') as {
      state: unknown;
    };
    expect(written.state).toEqual({
      favourites: [{ driver: 'claudeAgent', model: 'claude-opus-5-5' }],
    });
  });

  it('write the favourites alone', () => {
    expect(partializeModelFavourites(state())).toEqual({ favourites: [] });
  });

  it('read back only what is well formed, each once, the newest past the cap', () => {
    const current = state();
    expect(mergeModelFavourites(undefined, current).favourites).toEqual([]);
    expect(mergeModelFavourites('junk', current).favourites).toEqual([]);
    expect(mergeModelFavourites({ favourites: 'claude' }, current).favourites).toEqual([]);
    expect(
      mergeModelFavourites(
        {
          favourites: [
            { driver: 'codex', model: 'gpt-6-astra' },
            { driver: 'codex', model: 'gpt-6-astra' },
            { driver: 'codex' },
            { driver: '', model: 'x' },
            null,
            { driver: 'claudeAgent', model: 'claude-opus-5-5', extra: true },
          ],
        },
        current,
      ).favourites,
    ).toEqual([
      { driver: 'codex', model: 'gpt-6-astra' },
      { driver: 'claudeAgent', model: 'claude-opus-5-5' },
    ]);
    const many = Array.from({ length: FAVOURITES_KEPT + 2 }, (_, index) => ({
      driver: 'claudeAgent',
      model: `model-${index}`,
    }));
    const kept = mergeModelFavourites({ favourites: many }, current).favourites;
    expect(kept).toHaveLength(FAVOURITES_KEPT);
    expect(kept[0]?.model).toBe('model-2');
  });

  it('take the picker’s list through the same reading', () => {
    state().setFavourites([
      { driver: 'codex', model: 'gpt-6-astra' },
      { driver: 'codex', model: 'gpt-6-astra' },
    ]);
    expect(state().favourites).toEqual([{ driver: 'codex', model: 'gpt-6-astra' }]);
  });
});
