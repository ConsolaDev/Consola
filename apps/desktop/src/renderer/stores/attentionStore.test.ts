import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AttentionChange } from '../../shared/attention';
import type { Session } from '../../shared/workspace';
import { sessionEntries } from '../sidebar/entries';

vi.mock('../services/attentionBridge', () => ({
  attentionBridge: {
    getSnapshot: vi.fn(),
    onChanged: vi.fn(() => () => {}),
  },
}));

import { attentionBridge } from '../services/attentionBridge';
import {
  applyAttentionChange,
  attentionOf,
  hydrateAttention,
  subscribeToAttention,
  useAttentionStore,
} from './attentionStore';

const store = () => useAttentionStore.getState();

beforeEach(() => {
  useAttentionStore.setState({ records: {}, attention: {} });
  vi.clearAllMocks();
});

describe('applyAttentionChange', () => {
  it('applies a delta without clobbering entries it does not name', () => {
    useAttentionStore.setState({ attention: { a: 'working', b: 'ready', c: 'done' } });

    applyAttentionChange({ changed: { a: 'needs-attention', d: 'working' }, removed: ['c'] });

    expect(store().attention).toEqual({ a: 'needs-attention', b: 'ready', d: 'working' });
  });

  it('leaves an unchanged entry the same object-level value, so only its own selector moves', () => {
    useAttentionStore.setState({ attention: { a: 'working', b: 'ready' } });
    const seen: string[] = [];
    const unsubscribe = useAttentionStore.subscribe((state, previous) => {
      if (state.attention.b !== previous.attention.b) seen.push('b');
    });

    applyAttentionChange({ changed: { a: 'done' }, removed: [] });
    unsubscribe();

    expect(seen).toEqual([]);
  });
});

describe('a pushed change with records', () => {
  it('keeps each record it carries and drops one said gone, leaving the rest', () => {
    useAttentionStore.setState({
      records: {
        a: { sessionId: 'a', workspaceId: 'w', lastActiveAt: 1 },
        b: { sessionId: 'b', workspaceId: 'w', lastActiveAt: 2 },
        c: { sessionId: 'c', workspaceId: 'w', lastActiveAt: 3 },
      },
      attention: { a: 'ready', b: 'ready', c: 'ready' },
    });

    applyAttentionChange({
      changed: { a: 'working' },
      removed: ['b'],
      records: { a: { sessionId: 'a', workspaceId: 'w', lastActiveAt: 50 }, b: null },
    });

    expect(store().records).toEqual({
      a: { sessionId: 'a', workspaceId: 'w', lastActiveAt: 50 },
      c: { sessionId: 'c', workspaceId: 'w', lastActiveAt: 3 },
    });
  });

  it("counts a session made after the window opened from its turn's start, not its making", () => {
    const session = { id: 's-new', lastActiveAt: 1_000, scopeId: 'scope' } as Session;
    // Main's snapshot came before the session was made: no record of it.
    useAttentionStore.setState({ records: {}, attention: {} });
    expect(sessionEntries([session], store(), [])[0]?.activityAt).toBe(1_000);

    // Twenty seconds later its first message starts a turn: the broadcast carries the ledger.
    applyAttentionChange({
      changed: { 's-new': 'working' },
      removed: [],
      records: { 's-new': { sessionId: 's-new', workspaceId: 'w', lastActiveAt: 21_000 } },
    });
    const [entry] = sessionEntries([session], store(), []);
    expect(entry?.attention).toBe('working');
    expect(entry?.activityAt).toBe(21_000);
  });

  it('leaves the records alone when a change carries none', () => {
    useAttentionStore.setState({
      records: { a: { sessionId: 'a', workspaceId: 'w', lastActiveAt: 1 } },
      attention: { a: 'ready' },
    });
    const before = store().records;
    applyAttentionChange({ changed: { a: 'working' }, removed: [] });
    expect(store().records).toBe(before);
  });
});

describe('attentionOf', () => {
  it('is ready for a session main has said nothing about', () => {
    expect(attentionOf({}, 'x')).toBe('ready');
  });
});

describe('hydrateAttention', () => {
  it('reads derived attention beside the records, so a late window agrees with a long-lived one', async () => {
    vi.mocked(attentionBridge.getSnapshot).mockResolvedValue({
      records: { a: { sessionId: 'a', workspaceId: 'w', lastActiveAt: 1, finishedAt: 5 } },
      attention: { a: 'done' },
      snoozes: {},
    });

    await hydrateAttention();

    expect(store().attention).toEqual({ a: 'done' });
    expect(store().records.a.finishedAt).toBe(5);
  });
});

describe('subscribeToAttention', () => {
  it('routes pushed changes into the store', () => {
    let push: (change: AttentionChange) => void = () => {};
    vi.mocked(attentionBridge.onChanged).mockImplementation((callback) => {
      push = callback;
      return () => {};
    });

    subscribeToAttention();
    push({ changed: { a: 'needs-attention' }, removed: [] });

    expect(store().attention.a).toBe('needs-attention');
  });
});
