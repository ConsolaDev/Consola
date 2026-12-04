import { useLayoutEffect } from 'react';
import type { RefObject } from 'react';
import { create } from 'zustand';
import {
  conversationKeepsRoom,
  infoPanelShown,
  keepAfter,
  toggledInfoPanel,
} from '../infoPanel/stepAside';
import type { InfoPanelRoom } from '../infoPanel/stepAside';
import { layoutOf, useSidePanelStore } from './sidePanelStore';

/**
 * What decides, beside the person's own setting, whether the info panel is on
 * screen (`infoPanel/stepAside.ts`): the session pane's width and whether
 * the person kept the panel while it had stepped aside. Held in memory only,
 * apart from `sidePanelStore`, which stores what it holds, and must never
 * hear of a resize.
 *
 * The keep is per session, as the side panel's layout is: the person keeps
 * the panel beside one session's side panel. Each keep is judged by its own
 * session's side panel, so hiding another session's side panel, or switching
 * to a session whose side panel is hidden, leaves it as it was. The pane is
 * one, so it growing past the room ends every keep, and so is the person's
 * setting, so hiding the info panel ends every keep too. A keep goes with
 * its session (`forgetInfoPanelKeep`).
 */
interface InfoPanelRoomState {
  /** The width of `ContentView`'s `Group`, or null before it is measured. */
  contentWidth: number | null;
  /** The sessions whose info panel the person kept while it would step aside. */
  keptIn: ReadonlySet<string>;
  setContentWidth(width: number): void;
}

const NO_KEEPS: ReadonlySet<string> = new Set();

function roomNow(sessionId: string): InfoPanelRoom {
  const sidePanel = useSidePanelStore.getState();
  const { contentWidth, keptIn } = useInfoPanelRoomStore.getState();
  return {
    infoVisible: sidePanel.infoVisible,
    sidePanelVisible: layoutOf(sidePanel, sessionId).visible,
    contentWidth,
    keptByPerson: keptIn.has(sessionId),
  };
}

/** The keeps that last once the room has changed, as `keepAfter` judges each by its own session. */
function keepsAfter(contentWidth: number | null): ReadonlySet<string> {
  const { keptIn } = useInfoPanelRoomStore.getState();
  const kept = [...keptIn].filter((sessionId) =>
    keepAfter({ ...roomNow(sessionId), contentWidth }),
  );
  return kept.length === keptIn.size ? keptIn : new Set(kept);
}

/** Keeps the info panel in `sessionId`, or ends its keep, writing nothing when that is so already. */
function setKept(sessionId: string, kept: boolean): void {
  const { keptIn } = useInfoPanelRoomStore.getState();
  if (keptIn.has(sessionId) === kept) return;
  const next = new Set(keptIn);
  if (kept) next.add(sessionId);
  else next.delete(sessionId);
  useInfoPanelRoomStore.setState({ keptIn: next });
}

export const useInfoPanelRoomStore = create<InfoPanelRoomState>()((set, get) => ({
  contentWidth: null,
  keptIn: NO_KEEPS,
  setContentWidth: (contentWidth) => {
    if (contentWidth === get().contentWidth) return;
    set({ contentWidth, keptIn: keepsAfter(contentWidth) });
  },
}));

// A session's side panel hiding ends the keep made there, as the pane
// growing past the room does (`setContentWidth`): the next squeeze steps
// aside again. Every other session's keep stays.
useSidePanelStore.subscribe((state, previous) => {
  if (state.layouts === previous.layouts) return;
  const keptIn = keepsAfter(useInfoPanelRoomStore.getState().contentWidth);
  if (keptIn !== useInfoPanelRoomStore.getState().keptIn) {
    useInfoPanelRoomStore.setState({ keptIn });
  }
});

/** Whether the info panel is on screen beside a session, for callers outside a component. */
export function infoPanelShownNow(sessionId: string): boolean {
  return infoPanelShown(roomNow(sessionId));
}

/** Forgets the keep made in a session that no longer exists. */
export function forgetInfoPanelKeep(sessionId: string): void {
  setKept(sessionId, false);
}

/**
 * One answer about the room beside a session, or beside none (a session's
 * side panel is hidden when there is no session). Renders again only when
 * the answer changes, never per resize.
 */
function useRoomAnswer(
  sessionId: string | null,
  answer: (room: InfoPanelRoom) => boolean,
): boolean {
  const infoVisible = useSidePanelStore((state) => state.infoVisible);
  const sidePanelVisible = useSidePanelStore((state) => layoutOf(state, sessionId).visible);
  return useInfoPanelRoomStore((state) =>
    answer({
      infoVisible,
      sidePanelVisible,
      contentWidth: state.contentWidth,
      keptByPerson: sessionId !== null && state.keptIn.has(sessionId),
    }),
  );
}

/** Whether the info panel is on screen beside a session; renders again only when that changes. */
export function useInfoPanelShown(sessionId: string | null): boolean {
  return useRoomAnswer(sessionId, infoPanelShown);
}

/** Whether the conversation keeps 60 columns beside both panels (`conversationKeepsRoom`). */
export function useConversationKeepsRoom(sessionId: string): boolean {
  return useRoomAnswer(sessionId, conversationKeepsRoom);
}

/**
 * What the info panel's toggle does in a session, from its button, its chord
 * and the palette: hides a panel on screen, and shows one that is not, the
 * person keeping it in that session when it had stepped aside
 * (`toggledInfoPanel`). Hiding it hides it in every session, as the person's
 * setting is the window's, and ends every session's keep: the person does
 * not want the panel, so showing it later brings back none of the keeps made
 * before. The setting is written only when it changes, so showing a panel
 * that only stepped aside saves nothing.
 */
export function toggleInfoPanel(sessionId: string): void {
  const { infoVisible, keptByPerson } = toggledInfoPanel(roomNow(sessionId));
  if (infoVisible) setKept(sessionId, keptByPerson);
  else if (useInfoPanelRoomStore.getState().keptIn.size > 0) {
    useInfoPanelRoomStore.setState({ keptIn: NO_KEEPS });
  }
  useSidePanelStore.getState().setInfoVisible(infoVisible);
}

/**
 * Measures `ref`'s element, the session pane's `Group`, into the store: at
 * once as it mounts, before the first paint, and on every resize after.
 * `mounted` names when the element can be there, so the measure starts once
 * it is. On unmount the width is forgotten, so a pane mounted later is never
 * judged by a width it no longer has.
 */
export function useContentWidth(ref: RefObject<HTMLElement | null>, mounted: boolean): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!mounted || !element) return undefined;
    const { setContentWidth } = useInfoPanelRoomStore.getState();
    const measure = () => setContentWidth(element.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      useInfoPanelRoomStore.setState({ contentWidth: null });
    };
  }, [ref, mounted]);
}
