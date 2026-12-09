import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browserProfilePartition } from '../../shared/browserProfiles';
import type { BrowserProfile } from '../../shared/browserProfiles';
import { IPC_CHANNELS } from '../../shared/constants';
import type { Preferences } from '../../shared/preferences';
import { DEFAULT_PREFERENCES } from '../../shared/preferences';
import { registerBrowserProfileHandlers } from './browserProfileIpc';
import type { BrowserProfileIpcDeps } from './browserProfileIpc';

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const work: BrowserProfile = { id: 'work-1', name: 'Work', kind: 'persistent' };

let handlers: Map<string, Handler>;
let preferences: Preferences;
let events: string[];
let failing: Set<string>;
let deps: BrowserProfileIpcDeps;

const call = (channel: string, ...args: unknown[]) => handlers.get(channel)?.({}, ...args);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  handlers = new Map();
  preferences = { ...DEFAULT_PREFERENCES, browserProfiles: [work] };
  events = [];
  failing = new Set();
  deps = {
    ipc: {
      handle: (channel, listener) => handlers.set(channel, listener as Handler),
      removeHandler: (channel) => handlers.delete(channel),
    },
    preferences: {
      get: () => preferences,
      addBrowserProfile: vi.fn(
        (): BrowserProfile => ({ id: 'new-1', name: 'New profile', kind: 'persistent' }),
      ),
      renameBrowserProfile: vi.fn(),
      setBrowserDefaultProfile: vi.fn(),
      removeBrowserProfile: vi.fn((id: unknown) => {
        events.push(`forget ${String(id)}`);
        preferences = { ...preferences, browserProfiles: [] };
      }),
    },
    browser: {
      closeProfileTabs: vi.fn((gone: (profileId: string) => boolean) => {
        events.push(`close tabs of work-1: ${gone('work-1')}, default: ${gone('default')}`);
      }),
    },
    workspaceIds: () => ['ws-a', 'ws-b'],
    clearPartition: vi.fn(async (partition: string) => {
      events.push(`clear ${partition}`);
      if (failing.has(partition)) throw new Error('disk full');
    }),
  };
  registerBrowserProfileHandlers(deps);
});

describe('removing a profile', () => {
  it('closes its tabs, clears its partition in every workspace, then forgets it', async () => {
    await call(IPC_CHANNELS.PREFERENCES_REMOVE_BROWSER_PROFILE, 'work-1');
    expect(events).toEqual([
      'close tabs of work-1: true, default: false',
      `clear ${browserProfilePartition('ws-a', 'work-1')}`,
      `clear ${browserProfilePartition('ws-b', 'work-1')}`,
      'forget work-1',
      // A tab opened in it meanwhile goes too.
      'close tabs of work-1: true, default: false',
    ]);
  });

  it('keeps the profile when its data could not be cleared, so it can be tried again', async () => {
    failing.add(browserProfilePartition('ws-b', 'work-1'));
    await expect(call(IPC_CHANNELS.PREFERENCES_REMOVE_BROWSER_PROFILE, 'work-1')).rejects.toThrow(
      'could not be cleared',
    );
    // Every workspace was tried, and the profile stays.
    expect(deps.clearPartition).toHaveBeenCalledTimes(2);
    expect(deps.preferences.removeBrowserProfile).not.toHaveBeenCalled();
  });

  it('removes neither a built-in profile nor one that does not exist', async () => {
    for (const id of ['default', 'incognito', 'gone', 7]) {
      await call(IPC_CHANNELS.PREFERENCES_REMOVE_BROWSER_PROFILE, id);
    }
    expect(events).toEqual([]);
  });
});

describe("clearing a profile's data", () => {
  it('clears it in every workspace, the built-in ones too, and closes nothing', async () => {
    await call(IPC_CHANNELS.PREFERENCES_CLEAR_BROWSER_PROFILE_DATA, 'incognito');
    await call(IPC_CHANNELS.PREFERENCES_CLEAR_BROWSER_PROFILE_DATA, 'work-1');
    expect(events).toEqual([
      `clear ${browserProfilePartition('ws-a', 'incognito')}`,
      `clear ${browserProfilePartition('ws-b', 'incognito')}`,
      `clear ${browserProfilePartition('ws-a', 'work-1')}`,
      `clear ${browserProfilePartition('ws-b', 'work-1')}`,
    ]);
  });

  it('rejects when a workspace’s data stayed, and ignores a profile that does not exist', async () => {
    failing.add(browserProfilePartition('ws-a', 'default'));
    await expect(
      call(IPC_CHANNELS.PREFERENCES_CLEAR_BROWSER_PROFILE_DATA, 'default'),
    ).rejects.toThrow();
    events = [];
    await call(IPC_CHANNELS.PREFERENCES_CLEAR_BROWSER_PROFILE_DATA, 'gone');
    expect(events).toEqual([]);
  });
});

it('adds, renames and sets the default through the preferences, which check what they are sent', () => {
  expect(call(IPC_CHANNELS.PREFERENCES_ADD_BROWSER_PROFILE)).toEqual({
    id: 'new-1',
    name: 'New profile',
    kind: 'persistent',
  });
  call(IPC_CHANNELS.PREFERENCES_RENAME_BROWSER_PROFILE, 'work-1', 'Clients');
  call(IPC_CHANNELS.PREFERENCES_SET_BROWSER_DEFAULT_PROFILE, 'work-1');
  expect(deps.preferences.renameBrowserProfile).toHaveBeenCalledWith('work-1', 'Clients');
  expect(deps.preferences.setBrowserDefaultProfile).toHaveBeenCalledWith('work-1');
});

it('remove() unregisters every channel', () => {
  const { remove } = registerBrowserProfileHandlers(deps);
  remove();
  expect(handlers.size).toBe(0);
});
