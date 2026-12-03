import { beforeEach, describe, expect, it, vi } from 'vitest';

// Node runs these with web storage off (vitest.config.ts): a Map stands in.
const { storage } = vi.hoisted(() => {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  return { storage: data };
});

import {
  mergeNewSessionPicks,
  NEW_SESSION_PICKS_STORAGE_KEY,
  newSessionHarnessId,
  useNewSessionPicksStore,
} from './newSessionPicksStore';

const state = () => useNewSessionPicksStore.getState();
const HIGH = [{ id: 'effort', value: 'high' }];

beforeEach(() => {
  storage.clear();
  useNewSessionPicksStore.setState(useNewSessionPicksStore.getInitialState(), true);
});

describe('what the person last picked for a session', () => {
  it('keeps the model and its options per harness, across a restart', async () => {
    state().pickModel('work', { model: 'claude-opus-5-5', options: HIGH });
    const written = storage.get(NEW_SESSION_PICKS_STORAGE_KEY) ?? '';
    useNewSessionPicksStore.setState(useNewSessionPicksStore.getInitialState(), true);
    storage.set(NEW_SESSION_PICKS_STORAGE_KEY, written);
    await useNewSessionPicksStore.persist.rehydrate();
    expect(state().models).toEqual({ work: { model: 'claude-opus-5-5', options: HIGH } });
  });

  it('keeps the options as the dialog changes the model, or goes back to the default', () => {
    state().pickModel('work', { model: 'claude-opus-5-5', options: HIGH });
    state().pickDialogModel('work', 'claude-sonnet-5-5');
    expect(state().models.work).toEqual({ model: 'claude-sonnet-5-5', options: HIGH });
    state().pickDialogModel('work', undefined);
    expect(state().models.work).toEqual({ options: HIGH });
  });

  it('keeps a workspace’s harness until its default changes or the harness goes', () => {
    const workspace = { id: 'ws', defaultHarnessId: 'work' };
    const both = [{ id: 'work' }, { id: 'codex' }];
    expect(newSessionHarnessId(workspace, both)).toBe('work');
    state().pickHarness('ws', 'codex', 'work');
    expect(newSessionHarnessId(workspace, both)).toBe('codex');
    expect(newSessionHarnessId({ id: 'other', defaultHarnessId: 'work' }, both)).toBe('work');
    expect(newSessionHarnessId(workspace, [{ id: 'work' }])).toBe('work');
    expect(newSessionHarnessId({ ...workspace, defaultHarnessId: 'third' }, both)).toBe('third');
  });

  it('reads back only what is well formed', () => {
    const merged = mergeNewSessionPicks(
      {
        models: { a: 1, b: { model: 2, options: [null, { id: 'x', value: 3 }, ...HIGH] } },
        harnesses: { ws: { harnessId: 'codex' } },
      },
      state(),
    );
    expect(merged.models).toEqual({ b: { options: HIGH } });
    expect(merged.harnesses).toEqual({});
    expect(mergeNewSessionPicks('junk', state()).models).toEqual({});
  });
});
