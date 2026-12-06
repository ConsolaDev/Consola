/**
 * The browser project's setup (`setup.ts`): the page runs as macOS, every
 * bridge is faked and counted, and nothing one test leaves behind reaches the
 * next. The two tests run in order; the second reads what the first left.
 */
import { describe, expect, it } from 'vitest';
import { layoutOf, useSidePanelStore } from '../stores/sidePanelStore';
import { isMac } from '../utils/platform';
import { fake } from './bridge';
import { workspaceFixture } from './builders';
import { storeCount } from './stores';

/** A session whose side panel one test shows, which the next must find hidden again. */
const LEFT_BEHIND = 'left-behind-session';

describe('the browser tests’ page', () => {
  it('runs as macOS, with every bridge faked and counted', async () => {
    expect(isMac).toBe(true);
    await window.gitAPI.getStatus('/work/sprocket/catalog-portal');
    expect(fake.calls('gitAPI', 'getStatus')).toEqual([['/work/sprocket/catalog-portal']]);
  });

  it('hears a push the way main sends one', () => {
    const heard: string[] = [];
    const stop = window.workspaceAPI.onChanged((workspaces) =>
      heard.push(...workspaces.map((workspace) => workspace.id)),
    );
    fake.world.workspaces = [workspaceFixture()];
    fake.publishWorkspaces();
    stop();
    fake.publishWorkspaces();
    expect(heard).toEqual(['sprocket']);
  });

  it('finds every store to reset', () => {
    expect(storeCount).toBeGreaterThan(30);
  });

  it('leaves a test something to undo', () => {
    window.terminalAPI.onData(() => {});
    useSidePanelStore.getState().toggleVisible(LEFT_BEHIND);
    localStorage.setItem('left-behind', 'yes');
    expect(layoutOf(useSidePanelStore.getState(), LEFT_BEHIND).visible).toBe(true);
  });

  it('starts the next test afresh', () => {
    expect(fake.calls('gitAPI', 'getStatus')).toEqual([]);
    expect(fake.listeners('terminalAPI', 'onData')).toBe(0);
    expect(layoutOf(useSidePanelStore.getState(), LEFT_BEHIND).visible).toBe(false);
    expect(localStorage.getItem('left-behind')).toBeNull();
  });
});
