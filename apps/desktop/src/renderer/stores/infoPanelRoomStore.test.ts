import { beforeEach, describe, expect, it, vi } from 'vitest';

// Node runs these with web storage off (vitest.config.ts): a Map stands in
// for the side panel's localStorage, as in sidePanelStore.test.ts, so what is
// written can be read back.
const { storage } = vi.hoisted(() => {
  const data = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
  return { storage: data };
});

import { INFO_PANEL_ROOM_PX } from '../infoPanel/stepAside';
import { SIDE_PANEL_STORAGE_KEY } from '../sidePanel/sidePanelStorage';
import {
  forgetInfoPanelKeep,
  infoPanelShownNow,
  toggleInfoPanel,
  useInfoPanelRoomStore,
} from './infoPanelRoomStore';
import { useSidePanelStore } from './sidePanelStore';

const NARROW = 704;
const WIDE = INFO_PANEL_ROOM_PX + 100;

/** Two sessions of the window: a keep made in one is that session's alone. */
const A = 'session-a';
const B = 'session-b';

const sidePanel = () => useSidePanelStore.getState();
const kept = (sessionId = A) => useInfoPanelRoomStore.getState().keptIn.has(sessionId);
const stored = () => JSON.parse(storage.get(SIDE_PANEL_STORAGE_KEY) ?? '{}').state;

beforeEach(() => {
  useSidePanelStore.setState(useSidePanelStore.getInitialState(), true);
  useInfoPanelRoomStore.setState(useInfoPanelRoomStore.getInitialState(), true);
  storage.clear();
});

describe('the info panel steps aside', () => {
  it('while the side panel is open on a narrow pane, and is back when it hides', () => {
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    expect(infoPanelShownNow(A)).toBe(true);
    sidePanel().setVisible(A, true);
    expect(infoPanelShownNow(A)).toBe(false);
    sidePanel().setVisible(A, false);
    expect(infoPanelShownNow(A)).toBe(true);
  });

  it('and is back when the pane grows past the room it needs', () => {
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    sidePanel().setVisible(A, true);
    expect(infoPanelShownNow(A)).toBe(false);
    useInfoPanelRoomStore.getState().setContentWidth(WIDE);
    expect(infoPanelShownNow(A)).toBe(true);
  });

  it('never writes the person’s setting', () => {
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    sidePanel().setVisible(A, true);
    expect(infoPanelShownNow(A)).toBe(false);
    expect(sidePanel().infoVisible).toBe(true);
    expect(storage.has(SIDE_PANEL_STORAGE_KEY)).toBe(false);
  });

  it('only beside a session whose own side panel is open', () => {
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    sidePanel().setVisible(A, true);
    expect(infoPanelShownNow(A)).toBe(false);
    expect(infoPanelShownNow(B)).toBe(true);
  });
});

describe('toggleInfoPanel', () => {
  it('hides and shows the panel as ever when there is room', () => {
    useInfoPanelRoomStore.getState().setContentWidth(WIDE);
    sidePanel().setVisible(A, true);
    toggleInfoPanel(A);
    expect(sidePanel().infoVisible).toBe(false);
    expect(infoPanelShownNow(A)).toBe(false);
    toggleInfoPanel(A);
    expect(sidePanel().infoVisible).toBe(true);
    expect(infoPanelShownNow(A)).toBe(true);
    expect(kept()).toBe(false);
  });

  it('shows a panel that stepped aside, kept by the person, and pressed again hides it', () => {
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    sidePanel().setVisible(A, true);
    toggleInfoPanel(A);
    expect(infoPanelShownNow(A)).toBe(true);
    expect(kept()).toBe(true);
    expect(sidePanel().infoVisible).toBe(true);

    toggleInfoPanel(A);
    expect(infoPanelShownNow(A)).toBe(false);
    expect(sidePanel().infoVisible).toBe(false);
    expect(stored().infoVisible).toBe(false);
  });

  it('keeps it until the side panel next hides, then steps aside again', () => {
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    sidePanel().setVisible(A, true);
    toggleInfoPanel(A);
    expect(infoPanelShownNow(A)).toBe(true);

    // Opening another kind keeps it: the side panel never hid.
    sidePanel().openKind(A, 'files');
    expect(infoPanelShownNow(A)).toBe(true);

    sidePanel().setVisible(A, false);
    expect(kept()).toBe(false);
    sidePanel().setVisible(A, true);
    expect(infoPanelShownNow(A)).toBe(false);
  });

  it('keeps it until the pane grows past the room, then steps aside at the next squeeze', () => {
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    sidePanel().setVisible(A, true);
    toggleInfoPanel(A);
    useInfoPanelRoomStore.getState().setContentWidth(NARROW + 20);
    expect(kept()).toBe(true);
    useInfoPanelRoomStore.getState().setContentWidth(WIDE);
    expect(kept()).toBe(false);
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    expect(infoPanelShownNow(A)).toBe(false);
  });

  it('writes nothing when it only shows a panel that stepped aside', () => {
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    sidePanel().setVisible(A, true);
    const before = storage.get(SIDE_PANEL_STORAGE_KEY);
    toggleInfoPanel(A);
    expect(storage.get(SIDE_PANEL_STORAGE_KEY)).toBe(before);
  });

  it('counts nothing and asks for no focus', () => {
    sidePanel().openKind(A, 'changes');
    sidePanel().takeFocusRequest(A, 'changes');
    const { uses, layouts } = sidePanel();
    toggleInfoPanel(A);
    toggleInfoPanel(A);
    expect(sidePanel().uses).toBe(uses);
    expect(sidePanel().layouts).toBe(layouts);
    expect(sidePanel().focusRequest).toBeNull();
  });
});

describe('the person’s keep belongs to the session it was made in', () => {
  /** A keeps the info panel beside its side panel on a narrow pane. */
  function keepInA() {
    useInfoPanelRoomStore.getState().setContentWidth(NARROW);
    sidePanel().setVisible(A, true);
    toggleInfoPanel(A);
    expect(infoPanelShownNow(A)).toBe(true);
  }

  it('lasts through a switch to a session whose side panel is hidden', () => {
    keepInA();
    // B is on screen: its side panel was never shown, so the info panel shows there anyway.
    expect(infoPanelShownNow(B)).toBe(true);
    expect(kept(A)).toBe(true);
    expect(infoPanelShownNow(A)).toBe(true);
  });

  it('lasts while another session’s side panel opens and hides', () => {
    keepInA();
    sidePanel().setVisible(B, true);
    expect(infoPanelShownNow(B)).toBe(false);
    expect(kept(B)).toBe(false);
    sidePanel().setVisible(B, false);
    expect(kept(A)).toBe(true);
    expect(infoPanelShownNow(A)).toBe(true);
  });

  it('ends when that session’s own side panel hides', () => {
    keepInA();
    sidePanel().setVisible(B, true);
    toggleInfoPanel(B);
    sidePanel().setVisible(A, false);
    expect(kept(A)).toBe(false);
    expect(kept(B)).toBe(true);
  });

  it('ends for every session once the pane has room', () => {
    keepInA();
    sidePanel().setVisible(B, true);
    toggleInfoPanel(B);
    useInfoPanelRoomStore.getState().setContentWidth(WIDE);
    expect(kept(A)).toBe(false);
    expect(kept(B)).toBe(false);
  });

  it('hiding the info panel, from any session, ends every session’s keep', () => {
    keepInA();
    sidePanel().setVisible(B, true);
    toggleInfoPanel(B);
    expect(kept(B)).toBe(true);

    // The person does not want the panel: one setting for the whole window.
    toggleInfoPanel(B);
    expect(sidePanel().infoVisible).toBe(false);
    expect(kept(A)).toBe(false);
    expect(kept(B)).toBe(false);

    // Shown again from B, it is kept there, and steps aside beside A's side panel.
    toggleInfoPanel(B);
    expect(sidePanel().infoVisible).toBe(true);
    expect(infoPanelShownNow(B)).toBe(true);
    expect(infoPanelShownNow(A)).toBe(false);
  });

  it('is forgotten with its session', () => {
    keepInA();
    forgetInfoPanelKeep(A);
    expect(kept(A)).toBe(false);
    expect(infoPanelShownNow(A)).toBe(false);
    const before = useInfoPanelRoomStore.getState();
    forgetInfoPanelKeep(A);
    expect(useInfoPanelRoomStore.getState()).toBe(before);
  });
});
