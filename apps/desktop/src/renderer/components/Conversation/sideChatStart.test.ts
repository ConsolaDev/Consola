import { beforeEach, describe, expect, it, vi } from 'vitest';

// The workspace store reaches main through windowBridge, which reads
// `window.windowAPI` at load: mocked, as in sessionActions.test.ts. Node runs
// these with web storage off (vitest.config.ts): a Map stands in for
// localStorage, as in sidePanelStore.test.ts, so what is stored can be read
// back.
vi.mock('../../services/windowBridge', () => ({
  windowBridge: {
    context: { workspaceId: null, activeSessionId: null, overlay: null },
    activateWorkspace: vi.fn(),
    openWindow: vi.fn(),
    setView: vi.fn(),
    onWorkspaceChanged: vi.fn(() => () => {}),
    onActivateSession: vi.fn(() => () => {}),
  },
}));
const { storage } = vi.hoisted(() => {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    get length() {
      return data.size;
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  return { storage: data };
});

import { createSessionRecord, createWorkspaceRecord } from '../../../shared/workspace';
import type { SessionConversation } from '../../services/sessionConversation';
import { isInFront } from '../../sidePanel/layout';
import { layoutKey } from '../../sidePanel/sidePanelStorage';
import { layoutOf, useSidePanelStore, writeLayoutsOnlyFor } from '../../stores/sidePanelStore';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { startSideChatIn } from './sideChatStart';

type Start = Awaited<ReturnType<SessionConversation['startSideChat']>>;

const workspace = createWorkspaceRecord('catalog-portal', '/repos/catalog-portal', true);
const sessionOf = (name: string, instanceId: string) =>
  createSessionRecord({
    name,
    workspaceId: workspace.id,
    instanceId,
    harnessId: 'default',
    scopeId: workspace.scopes[0].id,
  });
/** Two sessions of the window: the side chat is A's, and the person moves to B. */
const sessionA = sessionOf('Paginate the catalog search', 'i1');
const sessionB = sessionOf('Fix flaky upload test', 'i2');
const A = sessionA.id;
const B = sessionB.id;

const sidePanel = () => useSidePanelStore.getState();
const input = {
  message: undefined,
  runtimeMode: 'approval-required' as const,
  modelSelection: undefined,
};

/** A conversation whose host answers the start only when the test says so. */
function slowHost() {
  let answer: (start: Start) => void = () => {};
  const conversation = {
    startSideChat: () =>
      new Promise<Start>((resolve) => {
        answer = resolve;
      }),
  };
  return { conversation, answer: (start: Start) => answer(start) };
}

beforeEach(() => {
  useWorkspaceStore.setState({ workspaces: [{ ...workspace, sessions: [sessionA, sessionB] }] });
  writeLayoutsOnlyFor(() => true);
  useSidePanelStore.setState(useSidePanelStore.getInitialState(), true);
  storage.clear();
});

describe('startSideChatIn', () => {
  it('opens the Side chats tab in its own session, though the person moved to another meanwhile', async () => {
    const host = slowHost();
    const starting = startSideChatIn(A, host.conversation, input);

    // While the host answers, the person is on B and opens its side panel.
    sidePanel().openKind(B, 'files');
    const b = layoutOf(sidePanel(), B);

    host.answer({ started: true, threadId: 'thread-side' } as Start);
    expect((await starting).started).toBe(true);
    expect(isInFront(layoutOf(sidePanel(), A), 'side-chats')).toBe(true);
    expect(layoutOf(sidePanel(), B)).toBe(b);
  });

  it('opens nothing when the host does not start it', async () => {
    const host = slowHost();
    const starting = startSideChatIn(A, host.conversation, input);
    host.answer({ started: false, reason: 'The conversation was closed.' });
    expect(await starting).toEqual({ started: false, reason: 'The conversation was closed.' });
    expect(sidePanel().layouts).toEqual({});
  });

  it('opens nothing for a session deleted while the host answered', async () => {
    const host = slowHost();
    const starting = startSideChatIn(A, host.conversation, input);
    useWorkspaceStore.setState({ workspaces: [{ ...workspace, sessions: [sessionB] }] });
    host.answer({ started: true, threadId: 'thread-side' } as Start);
    expect((await starting).started).toBe(true);
    expect(sidePanel().layouts).toEqual({});
    expect(storage.has(layoutKey(A))).toBe(false);
  });
});
