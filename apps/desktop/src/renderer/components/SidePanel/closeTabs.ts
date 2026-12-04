import type { ShellProcess } from '../../../shared/shell';
import { shellBridge } from '../../services/shellBridge';
import { groupsOf } from '../../sidePanel/layout';
import type { GroupId, TabId } from '../../sidePanel/layout';
import { tabKindOf, terminalIdOf, titleOfTab } from '../../sidePanel/tabKinds';
import type { TabFacts } from '../../sidePanel/tabKinds';
import { useSettingsStore } from '../../stores/settingsStore';
import { layoutOf, useSidePanelStore } from '../../stores/sidePanelStore';
import { askToCloseTerminals } from '../../stores/terminalCloseStore';
import type { BusyTerminal } from '../../stores/terminalCloseStore';
import { keyboardToConversation } from './keyboardAfterClose';

/** Where the keyboard goes once a close is over. */
export interface KeyboardPlan {
  /**
   * Places the keyboard once the close has rendered, when it was in what
   * closes (`keyboardAfterClose`, `keyboardToConversation`); null leaves it.
   */
  handOn: (() => boolean) | null;
  /** Where the keyboard was when the person asked: a question's Cancel gives it back there. */
  before: Element | null;
}

export interface CloseRequest {
  /** The session whose side panel it is, and what its tabs read for their titles. */
  facts: TabFacts;
  groupId: GroupId;
  /** One tab of the group, or all of them (Close group). */
  tabs: TabId | 'group';
  keyboard: KeyboardPlan;
}

/**
 * Closes side panel tabs: the one path the tab's ✕ and Delete, its menu's
 * Close, Close group, a view's own close and ⌘W all take, so a tab closes
 * the same way whichever the person used.
 *
 * Closing a terminal's tab ends its shell (main's `close`), and the tab
 * goes once it has. While "Ask before closing a terminal with running
 * processes" is on, a terminal running something besides its shell asks
 * first, once for every busy terminal the close takes (Close group's
 * included), listing what runs; an idle one closes at once. Main ends a
 * shell only while what runs in it is what the person was shown, so one
 * that started something since is asked about again. Cancel closes nothing
 * the person was asked about and hands the keyboard back. Every other tab
 * closes at once, before this returns.
 *
 * Hiding the side panel, switching sessions, Maximize and dragging never
 * come here: they only hide a terminal's view, and its shell runs on.
 *
 * Answers whether everything asked for closed.
 */
export async function closeSidePanelTabs(request: CloseRequest): Promise<boolean> {
  const { facts, groupId, keyboard } = request;
  const sessionId = facts.session.id;
  const group = groupsOf(layoutOf(useSidePanelStore.getState(), sessionId)).find(
    (each) => each.id === groupId,
  );
  if (!group) return false;
  const tabs =
    request.tabs === 'group' ? group.tabs : group.tabs.filter((each) => each === request.tabs);
  if (tabs.length === 0) return false;

  const terminals = tabs.filter((tab) => terminalIdOf(tab) !== undefined);
  if (terminals.length === 0) {
    closeInLayout(sessionId, groupId, request.tabs);
    placeAfterClose(keyboard);
    return true;
  }

  const ended = await endShells(facts, terminals, keyboard.before);
  const kept = terminals.filter((tab) => !ended.has(tab));
  if (kept.length === 0) {
    closeInLayout(sessionId, groupId, request.tabs);
    placeAfterClose(keyboard);
    return true;
  }
  // Cancelled: the terminals still running stay, and so does the group. A
  // tab whose shell ended on the way goes, or showing it would start a new
  // shell; every other tab Close group took goes once the person has said
  // yes to anything.
  const closing = ended.size > 0 ? tabs.filter((tab) => !kept.includes(tab)) : [];
  const store = useSidePanelStore.getState();
  for (const tab of closing) store.closeTab(sessionId, groupId, tab);
  return false;
}

function closeInLayout(sessionId: string, groupId: GroupId, tabs: TabId | 'group'): void {
  const store = useSidePanelStore.getState();
  if (tabs === 'group') store.closeGroup(sessionId, groupId);
  else store.closeTab(sessionId, groupId, tabs);
}

/**
 * Hands the keyboard on once the close has rendered: where `handOn` puts
 * it, else back where it was, should a question have taken it and left it
 * on the body. Never the body.
 */
function placeAfterClose({ handOn, before }: KeyboardPlan): void {
  requestAnimationFrame(() => {
    if (handOn) {
      handOn();
      return;
    }
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body) return;
    if (before instanceof HTMLElement && before.isConnected) before.focus();
    if (document.activeElement === document.body || document.activeElement === null) {
      keyboardToConversation();
    }
  });
}

/**
 * Ends the shells of `terminals`, asking first about the busy ones while the
 * setting says to, and again about any whose processes changed before main
 * could end it. Answers the terminals whose shells ended (every one, unless
 * the person cancelled).
 */
async function endShells(
  facts: TabFacts,
  terminals: readonly TabId[],
  before: Element | null,
): Promise<Set<TabId>> {
  const instanceId = facts.session.instanceId;
  const ended = new Set<TabId>();
  let ask = useSettingsStore.getState().askBeforeClosingTerminal;
  // What the person was shown running in each terminal, which main must
  // still find there to end it: none for an idle one, null when unread.
  const shown = new Map<TabId, ShellProcess[] | null>();
  if (ask) {
    await Promise.all(
      terminals.map(async (tab) => shown.set(tab, await processesOf(instanceId, tab))),
    );
  }
  let pending = [...terminals];
  for (;;) {
    const busy = ask ? pending.filter((tab) => shown.get(tab)?.length !== 0) : [];
    if (busy.length > 0) {
      const answer = await askToCloseTerminals(
        busy.map(
          (tab): BusyTerminal => ({
            tab,
            title: titleOf(facts, tab),
            processes: shown.get(tab) ?? null,
          }),
        ),
        before,
      );
      if (!answer.close) return ended;
      if (answer.dontAskAgain) {
        useSettingsStore.getState().setAskBeforeClosingTerminal(false);
        ask = false;
      }
    }
    const refused: TabId[] = [];
    await Promise.all(
      pending.map(async (tab) => {
        const expected = ask ? expectedOf(shown.get(tab)) : null;
        const result = await closeShell(instanceId, tab, expected);
        if (result === 'closed') ended.add(tab);
        else {
          shown.set(tab, result);
          refused.push(tab);
        }
      }),
    );
    if (refused.length === 0) return ended;
    pending = refused;
  }
}

/** What runs in a terminal's shell; null when main could not say. */
async function processesOf(instanceId: string, tab: TabId): Promise<ShellProcess[] | null> {
  try {
    return await shellBridge.processes(instanceId, terminalIdOf(tab) ?? '');
  } catch (error) {
    console.warn('Could not read what runs in a terminal:', error);
    return null;
  }
}

/** The pids a close must still find: those shown, or any at all when none could be read. */
function expectedOf(processes: ShellProcess[] | null | undefined): number[] | null {
  if (processes === null) return null;
  return (processes ?? []).map((each) => each.pid);
}

/**
 * Ends a terminal's shell: 'closed', or what runs in it now, when that is no
 * longer what the person was shown. A shell main cannot end (the session went
 * on the way) counts as closed, so its tab does not outlive it.
 */
async function closeShell(
  instanceId: string,
  tab: TabId,
  expected: number[] | null,
): Promise<'closed' | ShellProcess[]> {
  try {
    const result = await shellBridge.close(instanceId, terminalIdOf(tab) ?? '', expected);
    return result.closed ? 'closed' : result.processes;
  } catch (error) {
    console.warn('Could not end a terminal’s shell:', error);
    return 'closed';
  }
}

function titleOf(facts: TabFacts, tab: TabId): string {
  const kind = tabKindOf(tab);
  return kind ? titleOfTab(kind, tab, facts) : 'Terminal';
}
