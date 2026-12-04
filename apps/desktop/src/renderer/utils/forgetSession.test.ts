import { beforeEach, describe, expect, it, vi } from 'vitest';

// The stores below reach main through bridges that read `window.*API` at
// load: mocked, as in sessionActions.test.ts. Node runs these with web
// storage off (vitest.config.ts), so a Map stands in for localStorage, as in
// sidePanelStore.test.ts, so what is stored can be read back.
vi.mock('../services/windowBridge', () => ({
  windowBridge: {
    context: { workspaceId: null, activeSessionId: null, overlay: null },
    activateWorkspace: vi.fn(),
    openWindow: vi.fn(),
    setView: vi.fn(),
    onWorkspaceChanged: vi.fn(() => () => {}),
    onActivateSession: vi.fn(() => () => {}),
  },
}));
vi.mock('../services/terminalBridge', () => ({ terminalBridge: {} }));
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

import { createSessionRecord, createWorkspaceRecord } from '../../shared/workspace';
import { INFO_PANEL_ROOM_PX } from '../infoPanel/stepAside';
import { layoutKey } from '../sidePanel/sidePanelStorage';
import { toggleInfoPanel, useInfoPanelRoomStore } from '../stores/infoPanelRoomStore';
import { useNavigationStore } from '../stores/navigationStore';
import { useSidePanelStore, writeLayoutsOnlyFor } from '../stores/sidePanelStore';
import { sessionShownHere, useWorkspaceStore } from '../stores/workspaceStore';
import { forgetSessionLocally, keepOnlySessionsOf } from './forgetSession';

const workspace = createWorkspaceRecord('catalog-portal', '/repos/catalog-portal', true);
const sessionOf = (name: string, instanceId: string) =>
  createSessionRecord({
    name,
    workspaceId: workspace.id,
    instanceId,
    harnessId: 'default',
    scopeId: workspace.scopes[0].id,
  });
const kept = sessionOf('Paginate the catalog search', 'i1');
const gone = sessionOf('Fix flaky upload test', 'i2');

const sidePanel = () => useSidePanelStore.getState();

/** This window shows the workspace, so it writes its sessions' layouts, as a launch sets it up. */
function showWorkspace() {
  useWorkspaceStore.setState({ workspaces: [{ ...workspace, sessions: [kept, gone] }] });
  useNavigationStore.setState({ activeWorkspaceId: workspace.id, activeSessionId: kept.id });
  writeLayoutsOnlyFor(sessionShownHere);
}

beforeEach(() => {
  showWorkspace();
  useSidePanelStore.setState(useSidePanelStore.getInitialState(), true);
  useInfoPanelRoomStore.setState(useInfoPanelRoomStore.getInitialState(), true);
  storage.clear();
});

describe('forgetSessionLocally', () => {
  it('drops the session’s side panel layout, stored one included, and its info panel keep', () => {
    sidePanel().openKind(kept.id, 'changes');
    sidePanel().openKind(gone.id, 'files');
    useInfoPanelRoomStore.getState().setContentWidth(INFO_PANEL_ROOM_PX - 300);
    toggleInfoPanel(gone.id);
    expect(useInfoPanelRoomStore.getState().keptIn.has(gone.id)).toBe(true);

    forgetSessionLocally(gone);
    expect(sidePanel().layouts).not.toHaveProperty(gone.id);
    expect(storage.has(layoutKey(gone.id))).toBe(false);
    expect(useInfoPanelRoomStore.getState().keptIn.has(gone.id)).toBe(false);
    // Every other session's stays.
    expect(sidePanel().layouts).toHaveProperty(kept.id);
    expect(storage.has(layoutKey(kept.id))).toBe(true);
  });
});

describe('keepOnlySessionsOf', () => {
  it('drops the stored layout of every session in none of the workspaces', () => {
    sidePanel().openKind(kept.id, 'changes');
    sidePanel().openKind(gone.id, 'files');
    keepOnlySessionsOf([{ ...workspace, sessions: [kept] }]);
    expect(Object.keys(sidePanel().layouts)).toEqual([kept.id]);
    expect(storage.has(layoutKey(kept.id))).toBe(true);
    expect(storage.has(layoutKey(gone.id))).toBe(false);
  });

  it('drops them all for a snapshot with no sessions at all', () => {
    sidePanel().openKind(kept.id, 'changes');
    keepOnlySessionsOf([]);
    expect(sidePanel().layouts).toEqual({});
    expect(storage.has(layoutKey(kept.id))).toBe(false);
  });
});

describe('sessionShownHere', () => {
  it('is true for a session of the workspace this window shows, and only for one', () => {
    expect(sessionShownHere(kept.id)).toBe(true);
    expect(sessionShownHere('session-elsewhere')).toBe(false);

    const other = createWorkspaceRecord('notes', '/repos/notes', false);
    const theirs = { ...sessionOf('Write the notes', 'i3'), workspaceId: other.id };
    useWorkspaceStore.setState({
      workspaces: [
        { ...workspace, sessions: [kept, gone] },
        { ...other, sessions: [theirs] },
      ],
    });
    expect(sessionShownHere(theirs.id)).toBe(false);
    useNavigationStore.setState({ activeWorkspaceId: other.id, activeSessionId: null });
    expect(sessionShownHere(theirs.id)).toBe(true);
    expect(sessionShownHere(kept.id)).toBe(false);
    useNavigationStore.setState({ activeWorkspaceId: null, activeSessionId: null });
    expect(sessionShownHere(theirs.id)).toBe(false);
  });

  it('decides which layouts this window writes', () => {
    useNavigationStore.setState({ activeWorkspaceId: null, activeSessionId: null });
    sidePanel().openKind(kept.id, 'changes');
    expect(storage.has(layoutKey(kept.id))).toBe(false);
    useNavigationStore.setState({ activeWorkspaceId: workspace.id, activeSessionId: kept.id });
    sidePanel().openKind(kept.id, 'files');
    expect(storage.has(layoutKey(kept.id))).toBe(true);
  });
});
