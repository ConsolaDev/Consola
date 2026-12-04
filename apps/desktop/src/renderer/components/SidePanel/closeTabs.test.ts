import { beforeEach, describe, expect, it, vi } from 'vitest';

// The stores read and write localStorage, and the side panel's listens for
// other windows' writes; the close places the keyboard on the next frame.
// None of that has a node equivalent, so each stands in, as in
// sidePanelStore.test.ts.
const { shell } = vi.hoisted(() => {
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
  (globalThis as { window?: unknown }).window = { addEventListener: () => {} };
  (globalThis as { HTMLElement?: unknown }).HTMLElement = class {};
  (globalThis as { document?: unknown }).document = {
    activeElement: null,
    body: {},
    querySelector: () => null,
  };
  (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (
    callback: () => void,
  ) => callback();
  return {
    shell: {
      processes: vi.fn<(instanceId: string, terminalId: string) => Promise<ShellProcess[]>>(),
      close:
        vi.fn<
          (
            instanceId: string,
            terminalId: string,
            expected: readonly string[] | null,
          ) => Promise<ShellCloseResult>
        >(),
    },
  };
});
vi.mock('../../services/shellBridge', () => ({ shellBridge: shell }));

import { createSessionRecord, createWorkspaceRecord } from '../../../shared/workspace';
import { commandOf } from '../../../shared/shell';
import type { ShellCloseResult, ShellProcess } from '../../../shared/shell';
import { groupsOf } from '../../sidePanel/layout';
import { tabFactsFor } from '../../sidePanel/tabKinds';
import { useSettingsStore } from '../../stores/settingsStore';
import { layoutOf, useSidePanelStore } from '../../stores/sidePanelStore';
import { useTerminalCloseStore } from '../../stores/terminalCloseStore';
import { useToastStore } from '../../stores/toastStore';
import { closeSidePanelTabs } from './closeTabs';

const workspace = createWorkspaceRecord('catalog-portal', '/repos/catalog-portal', true, 'default');
const session = createSessionRecord({
  name: 'Paginate the catalog search',
  workspaceId: workspace.id,
  instanceId: 'shell-i1',
  harnessId: 'default',
  scopeId: workspace.scopes[0].id,
});
const facts = tabFactsFor(workspace, session, undefined);
const sessionId = session.id;

const sleeping = (...pids: number[]): ShellProcess[] =>
  pids.map((pid) => ({ pid, name: 'sleep', command: 'sleep 600' }));
/** A command the person had not been shown. */
const serving = (pid: number): ShellProcess => ({ pid, name: 'node', command: 'node server.js' });

/** What each terminal runs, by terminal id; main's close compares against it. */
let running: Record<string, ShellProcess[]>;
const ended: string[] = [];

const tabsOf = () => groupsOf(layoutOf(useSidePanelStore.getState(), sessionId)).map((g) => g.tabs);
const question = () => useTerminalCloseStore.getState().question;
/** Lets the close's awaits run. */
const settle = () => new Promise((done) => setTimeout(done, 0));
const keyboard = { handOn: null, before: null };

beforeEach(() => {
  useSidePanelStore.setState(useSidePanelStore.getInitialState(), true);
  useTerminalCloseStore.setState({ question: null });
  useToastStore.setState({ toasts: [] });
  useSettingsStore.getState().setAskBeforeClosingTerminal(true);
  running = {};
  ended.length = 0;
  shell.processes.mockReset();
  shell.close.mockReset();
  shell.processes.mockImplementation(async (_instanceId, terminalId) => running[terminalId] ?? []);
  // As main's close: refused while anything runs whose command was not shown.
  shell.close.mockImplementation(async (_instanceId, terminalId, expected) => {
    const now = running[terminalId] ?? [];
    const shownOnly = expected === null || now.every((each) => expected.includes(commandOf(each)));
    if (!shownOnly) return { closed: false, processes: now };
    ended.push(terminalId);
    return { closed: true };
  });
  const store = useSidePanelStore.getState();
  store.openKind(sessionId, 'terminal');
  store.openNewTab(sessionId, 'terminal');
  store.openKind(sessionId, 'files');
});

describe('closeSidePanelTabs', () => {
  it('closes an idle terminal at once: its shell ends, then its tab', async () => {
    expect(tabsOf()).toEqual([['terminal:1', 'terminal:2', 'files']]);
    const closed = await closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:2', keyboard });
    expect(closed).toBe(true);
    expect(question()).toBeNull();
    expect(shell.close).toHaveBeenCalledWith('shell-i1', '2', []);
    expect(ended).toEqual(['2']);
    expect(tabsOf()).toEqual([['terminal:1', 'files']]);
  });

  it('closes any other tab without a word to main', async () => {
    expect(await closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'files', keyboard })).toBe(true);
    expect(shell.processes).not.toHaveBeenCalled();
    expect(shell.close).not.toHaveBeenCalled();
    expect(tabsOf()).toEqual([['terminal:1', 'terminal:2']]);
  });

  it('asks about a busy terminal; Cancel keeps it and its shell', async () => {
    running['2'] = sleeping(901);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:2', keyboard });
    await settle();
    expect(question()?.terminals).toEqual([
      { tab: 'terminal:2', title: 'Terminal 2', processes: sleeping(901) },
    ]);
    question()!.answer({ close: false, dontAskAgain: true });
    expect(await closing).toBe(false);
    expect(shell.close).not.toHaveBeenCalled();
    expect(tabsOf()).toEqual([['terminal:1', 'terminal:2', 'files']]);
    // "Don't ask again" counts only with Close.
    expect(useSettingsStore.getState().askBeforeClosingTerminal).toBe(true);
  });

  it('Close ends it with the commands the person saw', async () => {
    running['2'] = sleeping(901);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:2', keyboard });
    await settle();
    question()!.answer({ close: true, dontAskAgain: false });
    expect(await closing).toBe(true);
    expect(shell.close).toHaveBeenCalledWith('shell-i1', '2', ['sleep 600']);
    expect(tabsOf()).toEqual([['terminal:1', 'files']]);
  });

  it('a command shown under a pid that came and went since still closes on the first Close', async () => {
    // A loop's `sleep 1` is a new process every second, under a new pid.
    running['2'] = sleeping(901, 902);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:2', keyboard });
    await settle();
    running['2'] = sleeping(901, 950);
    question()!.answer({ close: true, dontAskAgain: false });
    expect(await closing).toBe(true);
    expect(shell.close).toHaveBeenCalledTimes(1);
    expect(shell.close).toHaveBeenCalledWith('shell-i1', '2', ['sleep 600']);
    expect(tabsOf()).toEqual([['terminal:1', 'files']]);
  });

  it('asks once more when something new started before main could end it, and that Close ends whatever runs', async () => {
    running['2'] = sleeping(901);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:2', keyboard });
    await settle();
    running['2'] = [...sleeping(901), serving(902)];
    question()!.answer({ close: true, dontAskAgain: false });
    await settle();
    expect(question()?.terminals[0].processes).toEqual([...sleeping(901), serving(902)]);
    expect(tabsOf()).toEqual([['terminal:1', 'terminal:2', 'files']]);
    question()!.answer({ close: true, dontAskAgain: false });
    expect(await closing).toBe(true);
    expect(shell.close).toHaveBeenLastCalledWith('shell-i1', '2', null);
    expect(tabsOf()).toEqual([['terminal:1', 'files']]);
  });

  it('asks at most twice, however often main refuses, and then closes with null', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    running['2'] = sleeping(901);
    // A main that refuses every close, null included: what runs never settles.
    let next = 9000;
    shell.close.mockImplementation(async (_instanceId, terminalId) => {
      next += 1;
      return { closed: false, processes: [...(running[terminalId] ?? []), serving(next)] };
    });
    let questions = 0;
    const unsubscribe = useTerminalCloseStore.subscribe((state, prior) => {
      if (state.question && state.question !== prior.question) questions += 1;
    });
    try {
      const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:2', keyboard });
      await settle();
      expect(questions).toBe(1);
      question()!.answer({ close: true, dontAskAgain: true });
      await settle();
      expect(questions).toBe(2);
      question()!.answer({ close: true, dontAskAgain: false });
      expect(await closing).toBe(false);
      expect(question()).toBeNull();
      expect(questions).toBe(2);
      expect(shell.close.mock.calls.map((call) => call[2])).toEqual([['sleep 600'], null]);
      // Nothing ended, so the tab stays, and a toast says why.
      expect(tabsOf()).toEqual([['terminal:1', 'terminal:2', 'files']]);
      expect(useToastStore.getState().toasts.map((toast) => toast.message)).toEqual([
        'Couldn’t close Terminal 2, so its shell is still running: What runs in it kept changing.',
      ]);
    } finally {
      unsubscribe();
    }
  });

  it('an idle terminal that started something since asks then', async () => {
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:1', keyboard });
    running['1'] = sleeping(903);
    await settle();
    expect(question()?.terminals.map((each) => each.title)).toEqual(['Terminal']);
    question()!.answer({ close: false, dontAskAgain: false });
    expect(await closing).toBe(false);
    expect(tabsOf()).toEqual([['terminal:1', 'terminal:2', 'files']]);
  });

  it('Close group asks once more, in one question, about every terminal main refused', async () => {
    running['1'] = sleeping(901);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'group', keyboard });
    await settle();
    expect(question()?.terminals.map((each) => each.tab)).toEqual(['terminal:1']);
    // Both start something new: the busy one, and the idle one nobody asked about.
    running['1'] = [...sleeping(901), serving(902)];
    running['2'] = [serving(903)];
    question()!.answer({ close: true, dontAskAgain: false });
    await settle();
    expect(question()?.terminals.map((each) => each.tab)).toEqual(['terminal:1', 'terminal:2']);
    question()!.answer({ close: true, dontAskAgain: false });
    expect(await closing).toBe(true);
    expect(shell.close.mock.calls.map(([, id, expected]) => [id, expected])).toEqual([
      ['1', ['sleep 600']],
      ['2', []],
      ['1', null],
      ['2', null],
    ]);
    expect(ended.sort()).toEqual(['1', '2']);
    expect(layoutOf(useSidePanelStore.getState(), sessionId).visible).toBe(false);
  });

  it('Close group asks once for every busy terminal, and Cancel closes nothing', async () => {
    running['1'] = sleeping(901);
    running['2'] = sleeping(902);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'group', keyboard });
    await settle();
    expect(question()?.terminals.map((each) => each.tab)).toEqual(['terminal:1', 'terminal:2']);
    question()!.answer({ close: false, dontAskAgain: false });
    expect(await closing).toBe(false);
    expect(ended).toEqual([]);
    expect(tabsOf()).toEqual([['terminal:1', 'terminal:2', 'files']]);
  });

  it('Close group with one busy terminal closes the idle one and the rest once the person says yes', async () => {
    running['2'] = sleeping(902);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'group', keyboard });
    await settle();
    expect(question()?.terminals.map((each) => each.tab)).toEqual(['terminal:2']);
    question()!.answer({ close: true, dontAskAgain: false });
    expect(await closing).toBe(true);
    expect(ended.sort()).toEqual(['1', '2']);
    expect(layoutOf(useSidePanelStore.getState(), sessionId).visible).toBe(false);
  });

  it('Close group asked again, then cancelled, keeps only the terminal still running', async () => {
    running['1'] = sleeping(901);
    running['2'] = sleeping(902);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'group', keyboard });
    await settle();
    running['2'] = [...sleeping(902), serving(903)];
    question()!.answer({ close: true, dontAskAgain: false });
    await settle();
    expect(question()?.terminals).toEqual([
      { tab: 'terminal:2', title: 'Terminal 2', processes: [...sleeping(902), serving(903)] },
    ]);
    question()!.answer({ close: false, dontAskAgain: false });
    expect(await closing).toBe(false);
    expect(ended).toEqual(['1']);
    // The person said yes once: the ended terminal and the other tabs go.
    expect(tabsOf()).toEqual([['terminal:2']]);
  });

  it('Close group leaves a terminal made while its question was up, and its shell', async () => {
    running['1'] = sleeping(901);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'group', keyboard });
    await settle();
    useSidePanelStore.getState().openNewTab(sessionId, 'terminal');
    expect(tabsOf()[0]).toContain('terminal:3');
    question()!.answer({ close: true, dontAskAgain: false });
    expect(await closing).toBe(true);
    expect(ended.sort()).toEqual(['1', '2']);
    expect(shell.close).not.toHaveBeenCalledWith('shell-i1', '3', expect.anything());
    expect(tabsOf()).toEqual([['terminal:3']]);
  });

  it('"Don’t ask again" with Close turns the asking off, and then nothing asks', async () => {
    running['2'] = sleeping(902);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:2', keyboard });
    await settle();
    question()!.answer({ close: true, dontAskAgain: true });
    expect(await closing).toBe(true);
    expect(useSettingsStore.getState().askBeforeClosingTerminal).toBe(false);
    // This close still ends only what the person was shown.
    expect(shell.close).toHaveBeenCalledWith('shell-i1', '2', ['sleep 600']);

    running['1'] = sleeping(901);
    expect(await closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:1', keyboard })).toBe(
      true,
    );
    expect(shell.processes).toHaveBeenCalledTimes(1);
    expect(shell.close).toHaveBeenLastCalledWith('shell-i1', '1', null);
    expect(tabsOf()).toEqual([['files']]);
  });

  it('"Don’t ask again" still asks this close once more when something new started', async () => {
    running['2'] = sleeping(902);
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:2', keyboard });
    await settle();
    running['2'] = [...sleeping(902), serving(904)];
    question()!.answer({ close: true, dontAskAgain: true });
    await settle();
    expect(shell.close).toHaveBeenLastCalledWith('shell-i1', '2', ['sleep 600']);
    expect(ended).toEqual([]);
    expect(question()?.terminals[0].processes).toEqual([...sleeping(902), serving(904)]);
    question()!.answer({ close: false, dontAskAgain: false });
    expect(await closing).toBe(false);
    expect(tabsOf()).toEqual([['terminal:1', 'terminal:2', 'files']]);
    // The setting is off for the closes after it.
    expect(useSettingsStore.getState().askBeforeClosingTerminal).toBe(false);
  });

  it('a terminal main could not read asks, and closes whatever runs on Close', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    shell.processes.mockRejectedValueOnce(new Error('ps failed'));
    const closing = closeSidePanelTabs({ facts, groupId: 'g1', tabs: 'terminal:1', keyboard });
    await settle();
    expect(question()?.terminals[0].processes).toBeNull();
    question()!.answer({ close: true, dontAskAgain: false });
    expect(await closing).toBe(true);
    expect(shell.close).toHaveBeenCalledWith('shell-i1', '1', null);
  });

  it('keeps the tab of a shell main could not end, and says why, trying nothing more', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    running['2'] = sleeping(901);
    shell.close.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'shell:close': Error: Consola could not see what is running in the terminal.",
      ),
    );
    const handOn = vi.fn(() => true);
    const closing = closeSidePanelTabs({
      facts,
      groupId: 'g1',
      tabs: 'terminal:2',
      keyboard: { handOn, before: null },
    });
    await settle();
    question()!.answer({ close: true, dontAskAgain: false });
    expect(await closing).toBe(false);
    expect(shell.close).toHaveBeenCalledTimes(1);
    expect(ended).toEqual([]);
    expect(tabsOf()).toEqual([['terminal:1', 'terminal:2', 'files']]);
    expect(handOn).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toEqual([
      'Couldn’t close Terminal 2, so its shell is still running: Consola could not see what is running in the terminal.',
    ]);
  });

  it('Close group closes what it could and keeps a terminal main could not end', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const close = shell.close.getMockImplementation()!;
    shell.close.mockImplementation(async (instanceId, terminalId, expected) => {
      if (terminalId === '1') throw new Error('This window does not show that session.');
      return close(instanceId, terminalId, expected);
    });
    const handOn = vi.fn(() => true);
    expect(
      await closeSidePanelTabs({
        facts,
        groupId: 'g1',
        tabs: 'group',
        keyboard: { handOn, before: null },
      }),
    ).toBe(false);
    expect(ended).toEqual(['2']);
    expect(tabsOf()).toEqual([['terminal:1']]);
    // Tabs closed, so the keyboard is handed on, never left on the body.
    expect(handOn).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts.map((toast) => toast.message)).toEqual([
      'Couldn’t close Terminal, so its shell is still running: This window does not show that session.',
    ]);
  });

  it('places the keyboard once the tab is gone', async () => {
    const handOn = vi.fn(() => true);
    await closeSidePanelTabs({
      facts,
      groupId: 'g1',
      tabs: 'terminal:2',
      keyboard: { handOn, before: null },
    });
    expect(handOn).toHaveBeenCalledTimes(1);
  });
});
