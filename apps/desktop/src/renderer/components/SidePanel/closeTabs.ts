import { commandOf, SHOWN_COMMANDS_MAX } from '../../../shared/shell';
import type { ShellCloseResult, ShellProcess } from '../../../shared/shell';
import { shellBridge } from '../../services/shellBridge';
import { groupOfTab, groupsOf } from '../../sidePanel/layout';
import type { GroupId, TabId } from '../../sidePanel/layout';
import { tabKindOf, terminalIdOf, titleOfTab } from '../../sidePanel/tabKinds';
import type { TabFacts } from '../../sidePanel/tabKinds';
import { useSettingsStore } from '../../stores/settingsStore';
import { layoutOf, useSidePanelStore } from '../../stores/sidePanelStore';
import { askToCloseTerminals } from '../../stores/terminalCloseStore';
import type { BusyTerminal } from '../../stores/terminalCloseStore';
import { showToast } from '../../stores/toastStore';
import { ipcErrorMessage } from '../../utils/ipcErrorMessage';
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
 * shell only while everything that runs in it runs a command the person
 * was shown, so one that started something new since is asked about once
 * more, and that question's Close ends whatever runs: a close asks at most
 * twice, however fast what runs changes. Cancel closes nothing the person
 * was asked about and hands the keyboard back. A shell main could not end
 * (it could not read what runs, say) keeps its tab and runs on, a toast
 * says why, and nothing tries again by itself. Every other tab closes at
 * once, before this returns.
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
  const wholeGroup = request.tabs === 'group';
  if (terminals.length === 0) {
    closeInLayout(sessionId, groupId, tabs, wholeGroup);
    placeAfterClose(keyboard);
    return true;
  }

  const { ended, failed, agreed } = await endShells(facts, terminals, keyboard.before);
  if (failed.size > 0) tellNotClosed(facts, failed);
  const kept = terminals.filter((tab) => !ended.has(tab));
  if (kept.length === 0) {
    closeInLayout(sessionId, groupId, tabs, wholeGroup);
    placeAfterClose(keyboard);
    return true;
  }
  // Cancelled, or a shell main could not end: the terminals still running
  // stay, and so does the group. A tab whose shell ended on the way goes, or
  // showing it would start a new shell; every other tab Close group took
  // goes once the person has said yes to anything.
  const closing = agreed ? tabs.filter((tab) => !kept.includes(tab)) : [];
  if (closing.length > 0) {
    closeInLayout(sessionId, groupId, closing, false);
    placeAfterClose(keyboard);
  }
  return false;
}

/**
 * Closes `tabs`, the ones the close took as it began, wherever each is now.
 * Close group closes the group whole only while it still holds exactly
 * those: a tab that joined it while a question was up is no part of the
 * close, and stays, its shell with it.
 */
function closeInLayout(
  sessionId: string,
  groupId: GroupId,
  tabs: readonly TabId[],
  wholeGroup: boolean,
): void {
  const store = useSidePanelStore.getState();
  const group = groupsOf(layoutOf(store, sessionId)).find((each) => each.id === groupId);
  if (wholeGroup && group && sameTabs(group.tabs, tabs)) {
    store.closeGroup(sessionId, groupId);
    return;
  }
  for (const tab of tabs) {
    const now = groupOfTab(layoutOf(useSidePanelStore.getState(), sessionId), tab);
    if (now) store.closeTab(sessionId, now.id, tab);
  }
}

function sameTabs(a: readonly TabId[], b: readonly TabId[]): boolean {
  return a.length === b.length && a.every((tab) => b.includes(tab));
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

/** What came of ending a close's shells. */
interface ShellsEnded {
  /** The terminals whose shells ended. */
  ended: Set<TabId>;
  /** Those main could not end, each with why; their shells run on. */
  failed: Map<TabId, string>;
  /** Whether any close went to main: nothing asked, or the person said yes once. */
  agreed: boolean;
}

/**
 * Ends the shells of `terminals`, asking first about the busy ones while the
 * setting says to. Main refuses a close when something runs that the person
 * was not shown; every terminal it refused is asked about once more, in one
 * question, with what runs now, and that question's Close ends whatever runs
 * (`expected` null), so nothing is asked a third time. Every terminal's shell
 * ends, unless the person cancels or main cannot end it; one main fails on is
 * not tried again.
 */
async function endShells(
  facts: TabFacts,
  terminals: readonly TabId[],
  before: Element | null,
): Promise<ShellsEnded> {
  const instanceId = facts.session.instanceId;
  const ended = new Set<TabId>();
  const failed = new Map<TabId, string>();
  let agreed = false;
  const ask = useSettingsStore.getState().askBeforeClosingTerminal;
  // What the person was shown running in each terminal, beyond which main
  // must find nothing there to end it: none for an idle one, null when
  // unread.
  const shown = new Map<TabId, ShellProcess[] | null>();
  if (ask) {
    await Promise.all(
      terminals.map(async (tab) => shown.set(tab, await processesOf(instanceId, tab))),
    );
  }
  let pending = [...terminals];
  // The first round closes with what each terminal was shown; the second,
  // only for the terminals main refused, after asking once more, closes
  // with null. There is no third.
  for (let round = 1; ; round++) {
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
      if (!answer.close) return { ended, failed, agreed };
      // For later closes: this one still ends only what the person was
      // shown, and asks once more should something new have started.
      if (answer.dontAskAgain) useSettingsStore.getState().setAskBeforeClosingTerminal(false);
    }
    agreed = true;
    const refused: TabId[] = [];
    await Promise.all(
      pending.map(async (tab) => {
        const expected = ask && round === 1 ? expectedOf(shown.get(tab)) : null;
        const result = await closeShell(instanceId, tab, expected);
        if ('failed' in result) failed.set(tab, result.failed);
        else if (result.closed) ended.add(tab);
        else {
          shown.set(tab, result.processes);
          refused.push(tab);
        }
      }),
    );
    if (refused.length === 0) return { ended, failed, agreed };
    if (round === 2) {
      // Main never refuses null, so this should not happen; should it, the
      // tab stays and a toast says so, rather than a third question.
      for (const tab of refused) failed.set(tab, 'What runs in it kept changing.');
      return { ended, failed, agreed };
    }
    // In the order the close took them, as the first question listed them.
    pending = pending.filter((tab) => refused.includes(tab));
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

/**
 * The commands a close may still find running (`commandOf`): those shown,
 * once each. Null, which ends whatever runs, when none could be read, or
 * when more were shown than main compares: the person saw them and said yes.
 */
function expectedOf(processes: ShellProcess[] | null | undefined): string[] | null {
  if (processes === null) return null;
  const commands = [...new Set((processes ?? []).map(commandOf))];
  return commands.length <= SHOWN_COMMANDS_MAX ? commands : null;
}

/**
 * Ends a terminal's shell, as main answers (closed, or what runs in it now,
 * when something runs that the person was not shown), or why main could not:
 * it could not read what runs, or the window no longer shows the session. A
 * session that went on the way is no failure: main answers its shell closed.
 */
async function closeShell(
  instanceId: string,
  tab: TabId,
  expected: string[] | null,
): Promise<ShellCloseResult | { failed: string }> {
  try {
    return await shellBridge.close(instanceId, terminalIdOf(tab) ?? '', expected);
  } catch (error) {
    console.warn('Could not end a terminal’s shell:', error);
    return { failed: ipcErrorMessage(error) };
  }
}

/** Says which terminals stayed open because main could not end their shells, and why. */
function tellNotClosed(facts: TabFacts, failed: ReadonlyMap<TabId, string>): void {
  const [[tab, reason]] = failed;
  showToast(
    failed.size === 1
      ? `Couldn’t close ${titleOf(facts, tab)}, so its shell is still running: ${reason}`
      : `Couldn’t close ${failed.size} terminals, so their shells are still running: ${reason}`,
  );
}

function titleOf(facts: TabFacts, tab: TabId): string {
  const kind = tabKindOf(tab);
  return kind ? titleOfTab(kind, tab, facts) : 'Terminal';
}
