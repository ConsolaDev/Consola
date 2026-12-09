import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SNOOZE_PRESETS } from '../../shared/snooze';
import { JsonStateFile } from './JsonStateFile';
import { PreferencesService } from './PreferencesService';

let dir: string;
const file = () => path.join(dir, 'preferences.json');
const build = () => new PreferencesService(new JsonStateFile<unknown>(file()));

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-prefs-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('PreferencesService', () => {
  it('starts with auto-settle on at 7 days and nothing explained', () => {
    const service = build();
    service.load();
    expect(service.get()).toEqual({
      autoSettleDays: 7,
      hasExplainedAutoSettle: false,
      pendingAutoSettle: [],
      worktreeCleanup: {
        prFinished: false,
        sessionDeleted: false,
        settledDays: 0,
        runFinished: { enabled: false, afterMinutes: 60 },
      },
      snoozePresets: DEFAULT_SNOOZE_PRESETS,
      snoozeAtUsageLimit: false,
      linkTarget: 'system',
      autoShowBrowser: true,
      conversationRuntimeMode: 'approval-required',
      browserDefaultViewport: { kind: 'fill' },
      browserProfiles: [],
      browserDefaultProfileId: 'default',
      agentBrowserAccess: true,
      browserSearchEngine: 'duckduckgo',
      browserCustomSearchUrl: '',
      browserDefaultZoom: 1,
      browserDefaultAppearance: 'system',
      appZoomLevel: null,
    });
  });

  it('loads non-fatally from a corrupt file', () => {
    fs.writeFileSync(file(), '{not json');
    fs.writeFileSync(`${file()}.bak`, 'also {not json');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = build();
    expect(() => service.load()).not.toThrow();
    expect(service.get().autoSettleDays).toBe(7);
    error.mockRestore();
  });

  it('falls back per field when a value is malformed', () => {
    fs.writeFileSync(
      file(),
      JSON.stringify({
        autoSettleDays: 'soon',
        hasExplainedAutoSettle: true,
        pendingAutoSettle: ['a', 3],
        snoozePresets: [
          { kind: 'after', minutes: 30 },
          { kind: 'after', minutes: -1 },
        ],
        snoozeAtUsageLimit: 'yes',
        agentBrowserAccess: 'no',
        browserSearchEngine: 'yahoo',
        browserCustomSearchUrl: 42,
      }),
    );
    const service = build();
    service.load();
    expect(service.get()).toEqual({
      autoSettleDays: 7,
      hasExplainedAutoSettle: true,
      pendingAutoSettle: ['a'],
      worktreeCleanup: {
        prFinished: false,
        sessionDeleted: false,
        settledDays: 0,
        runFinished: { enabled: false, afterMinutes: 60 },
      },
      snoozePresets: [{ kind: 'after', minutes: 30 }],
      snoozeAtUsageLimit: false,
      linkTarget: 'system',
      autoShowBrowser: true,
      conversationRuntimeMode: 'approval-required',
      browserDefaultViewport: { kind: 'fill' },
      browserProfiles: [],
      browserDefaultProfileId: 'default',
      agentBrowserAccess: true,
      browserSearchEngine: 'duckduckgo',
      browserCustomSearchUrl: '',
      browserDefaultZoom: 1,
      browserDefaultAppearance: 'system',
      appZoomLevel: null,
    });
  });

  it('reads worktree cleanup rules field by field, every one off by default', () => {
    fs.writeFileSync(
      file(),
      JSON.stringify({
        worktreeCleanup: {
          prFinished: true,
          sessionDeleted: 'yes',
          settledDays: -3,
          runFinished: { enabled: true, afterMinutes: 'later' },
          extra: 'dropped',
        },
      }),
    );
    const service = build();
    service.load();
    expect(service.get().worktreeCleanup).toEqual({
      prFinished: true,
      sessionDeleted: false,
      settledDays: 0,
      runFinished: { enabled: true, afterMinutes: 60 },
    });
  });

  it('sets the rules from known keys and hands out copies', () => {
    const service = build();
    service.load();
    const listener = vi.fn();
    service.onChange(listener);
    service.setWorktreeCleanup({
      settledDays: 7,
      runFinished: { enabled: true, afterMinutes: 15 },
    });
    const rules = service.get().worktreeCleanup;
    expect(rules).toEqual({
      prFinished: false,
      sessionDeleted: false,
      settledDays: 7,
      runFinished: { enabled: true, afterMinutes: 15 },
    });
    rules.runFinished.afterMinutes = 999;
    expect(service.get().worktreeCleanup.runFinished.afterMinutes).toBe(15);
    expect(listener).toHaveBeenCalledTimes(1);
    const reloaded = build();
    reloaded.load();
    expect(reloaded.get().worktreeCleanup.settledDays).toBe(7);
  });

  it('keeps a stored link target, and falls back to the default browser for anything else', () => {
    const service = build();
    fs.writeFileSync(file(), JSON.stringify({ linkTarget: 'consola' }));
    service.load();
    expect(service.get().linkTarget).toBe('consola');
    fs.writeFileSync(file(), JSON.stringify({ linkTarget: 'everywhere' }));
    service.load();
    expect(service.get().linkTarget).toBe('system');
  });

  it('carries the old terminal link rule over: only "every link in Consola" stays in Consola', () => {
    const service = build();
    const read = (stored: { linkTarget?: unknown; terminalLinks?: unknown }) => {
      fs.writeFileSync(file(), JSON.stringify(stored));
      service.load();
      return service.get().linkTarget;
    };
    expect(read({ terminalLinks: 'all' })).toBe('consola');
    expect(read({ terminalLinks: 'local' })).toBe('system');
    expect(read({ terminalLinks: 'never' })).toBe('system');
    expect(read({ terminalLinks: 'sometimes' })).toBe('system');
    expect(read({})).toBe('system');
    // A link target the person chose since wins over the old rule still in the file.
    expect(read({ linkTarget: 'system', terminalLinks: 'all' })).toBe('system');
    expect(read({ linkTarget: 'consola', terminalLinks: 'never' })).toBe('consola');
    // A broken link target falls back to the old rule, not past it.
    expect(read({ linkTarget: 7, terminalLinks: 'all' })).toBe('consola');
    expect(service.get()).not.toHaveProperty('terminalLinks');
  });

  it('sets the link target, persists it, and ignores a value that is no target', () => {
    const service = build();
    service.load();
    const listener = vi.fn();
    service.onChange(listener);
    service.setLinkTarget('consola');
    service.setLinkTarget('all');
    service.setLinkTarget(undefined);
    expect(service.get().linkTarget).toBe('consola');
    expect(listener).toHaveBeenCalledTimes(1);
    const next = build();
    next.load();
    expect(next.get().linkTarget).toBe('consola');
  });

  it('shows the browser when an agent opens a page unless a stored false says not to', () => {
    const service = build();
    const read = (stored: unknown) => {
      fs.writeFileSync(file(), JSON.stringify(stored));
      service.load();
      return service.get().autoShowBrowser;
    };
    expect(read({})).toBe(true);
    expect(read({ autoShowBrowser: false })).toBe(false);
    expect(read({ autoShowBrowser: true })).toBe(true);
    // Anything that is not a boolean is the default, never off.
    expect(read({ autoShowBrowser: 'no' })).toBe(true);
    expect(read({ autoShowBrowser: 0 })).toBe(true);
  });

  it('sets whether the browser shows for an agent, persists it, and ignores anything not a boolean', () => {
    const service = build();
    service.load();
    const listener = vi.fn();
    service.onChange(listener);
    service.setAutoShowBrowser(false);
    service.setAutoShowBrowser('true');
    service.setAutoShowBrowser(undefined);
    service.setAutoShowBrowser(1);
    expect(service.get().autoShowBrowser).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    const next = build();
    next.load();
    expect(next.get().autoShowBrowser).toBe(false);
    next.setAutoShowBrowser(true);
    expect(next.get().autoShowBrowser).toBe(true);
  });

  it("keeps the person's last access mode for new conversations, persists it, and ignores one that is no mode", () => {
    const service = build();
    service.load();
    expect(service.get().conversationRuntimeMode).toBe('approval-required');
    const listener = vi.fn();
    service.onChange(listener);
    service.setConversationRuntimeMode('auto-accept-edits');
    service.setConversationRuntimeMode('bypassPermissions');
    expect(service.get().conversationRuntimeMode).toBe('auto-accept-edits');
    expect(listener).toHaveBeenCalledTimes(1);
    const next = build();
    next.load();
    expect(next.get().conversationRuntimeMode).toBe('auto-accept-edits');
    fs.writeFileSync(file(), JSON.stringify({ conversationRuntimeMode: 'yolo' }));
    next.load();
    expect(next.get().conversationRuntimeMode).toBe('approval-required');
  });

  it('reads the default browser viewport, starting new tabs filling the panel when it is none', () => {
    const read = (stored: unknown) => {
      fs.writeFileSync(file(), JSON.stringify({ browserDefaultViewport: stored }));
      const service = build();
      service.load();
      return service.get().browserDefaultViewport;
    };
    expect(read(undefined)).toEqual({ kind: 'fill' });
    expect(read({ kind: 'preset', width: 375, height: 667, presetId: 'iphone-se' })).toEqual({
      kind: 'preset',
      width: 375,
      height: 667,
      presetId: 'iphone-se',
    });
    expect(read({ kind: 'freeform', width: 1280, height: 800 })).toEqual({
      kind: 'freeform',
      width: 1280,
      height: 800,
    });
    // A size out of bounds, or a device this build does not know, costs only itself.
    expect(read({ kind: 'freeform', width: 100, height: 800 })).toEqual({ kind: 'fill' });
    expect(read({ kind: 'preset', width: 375, height: 667, presetId: 'nokia' })).toEqual({
      kind: 'fill',
    });
  });

  it('sets the default browser viewport, persists it, hands out copies, and ignores what is none', () => {
    const service = build();
    service.load();
    const listener = vi.fn();
    service.onChange(listener);
    service.setBrowserDefaultViewport({ kind: 'freeform', width: 1280, height: 800 });
    service.setBrowserDefaultViewport({ kind: 'freeform', width: 3840, height: 3840 });
    service.setBrowserDefaultViewport('iphone-se');
    service.setBrowserDefaultViewport(undefined);
    expect(service.get().browserDefaultViewport).toEqual({
      kind: 'freeform',
      width: 1280,
      height: 800,
    });
    expect(listener).toHaveBeenCalledTimes(1);
    const copy = service.get().browserDefaultViewport;
    if (copy.kind === 'freeform') copy.width = 999;
    expect(service.get().browserDefaultViewport).toMatchObject({ width: 1280 });
    const next = build();
    next.load();
    expect(next.get().browserDefaultViewport).toEqual({
      kind: 'freeform',
      width: 1280,
      height: 800,
    });
    service.setBrowserDefaultViewport({ kind: 'fill' });
    expect(service.get().browserDefaultViewport).toEqual({ kind: 'fill' });
  });

  it('keeps agent browser access on until the person turns it off, persists it, and ignores anything but a boolean', () => {
    const service = build();
    service.load();
    expect(service.get().agentBrowserAccess).toBe(true);
    const listener = vi.fn();
    service.onChange(listener);
    service.setAgentBrowserAccess(false);
    service.setAgentBrowserAccess('true');
    service.setAgentBrowserAccess(undefined);
    expect(service.get().agentBrowserAccess).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentBrowserAccess: false }),
    );
    const next = build();
    next.load();
    expect(next.get().agentBrowserAccess).toBe(false);
    next.setAgentBrowserAccess(true);
    expect(next.get().agentBrowserAccess).toBe(true);
  });

  it('sets the search engine, persists it, and ignores one it does not know', () => {
    const service = build();
    service.load();
    const listener = vi.fn();
    service.onChange(listener);
    service.setBrowserSearchEngine('kagi');
    service.setBrowserSearchEngine('yahoo');
    service.setBrowserSearchEngine(null);
    expect(service.get().browserSearchEngine).toBe('kagi');
    expect(listener).toHaveBeenCalledTimes(1);
    const next = build();
    next.load();
    expect(next.get().browserSearchEngine).toBe('kagi');
  });

  it('keeps the custom search URL trimmed, even one not valid yet and across engines, up to 2048 characters', () => {
    const service = build();
    service.load();
    service.setBrowserSearchEngine('custom');
    service.setBrowserCustomSearchUrl('  https://search.sprocket.test/?q=%s  ');
    expect(service.get().browserCustomSearchUrl).toBe('https://search.sprocket.test/?q=%s');
    // Switching away keeps it, so switching back restores it.
    service.setBrowserSearchEngine('google');
    service.setBrowserSearchEngine('custom');
    expect(service.get().browserCustomSearchUrl).toBe('https://search.sprocket.test/?q=%s');
    // One not valid yet is kept too: searches use DuckDuckGo until it is.
    service.setBrowserCustomSearchUrl('https://search.sprocket.test/');
    expect(service.get().browserCustomSearchUrl).toBe('https://search.sprocket.test/');
    // Too long, or not a string: ignored.
    service.setBrowserCustomSearchUrl(`https://search.sprocket.test/?q=%s&pad=${'x'.repeat(2048)}`);
    service.setBrowserCustomSearchUrl(7);
    expect(service.get().browserCustomSearchUrl).toBe('https://search.sprocket.test/');
    const longest = `https://s.test/?q=%s${'x'.repeat(2048 - 20)}`;
    expect(longest).toHaveLength(2048);
    service.setBrowserCustomSearchUrl(longest);
    expect(service.get().browserCustomSearchUrl).toBe(longest);
    const next = build();
    next.load();
    expect(next.get().browserCustomSearchUrl).toBe(longest);
    fs.writeFileSync(file(), JSON.stringify({ browserCustomSearchUrl: `${longest}x` }));
    next.load();
    expect(next.get().browserCustomSearchUrl).toBe('');
  });

  it("keeps new browser tabs' zoom and appearance, persists them, and ignores what is neither", () => {
    const service = build();
    service.load();
    const listener = vi.fn();
    service.onChange(listener);
    service.setBrowserDefaultZoom(1.5);
    // Not a level, not a number: both ignored.
    service.setBrowserDefaultZoom(1.2);
    service.setBrowserDefaultZoom('2');
    service.setBrowserDefaultAppearance('dark');
    service.setBrowserDefaultAppearance('sepia');
    expect(service.get()).toMatchObject({
      browserDefaultZoom: 1.5,
      browserDefaultAppearance: 'dark',
    });
    expect(listener).toHaveBeenCalledTimes(2);
    const next = build();
    next.load();
    expect(next.get()).toMatchObject({
      browserDefaultZoom: 1.5,
      browserDefaultAppearance: 'dark',
    });
  });

  it('reads a stored browser zoom as the nearest level, and a broken one as the default', () => {
    const read = (stored: Record<string, unknown>) => {
      fs.writeFileSync(file(), JSON.stringify(stored));
      const service = build();
      service.load();
      const { browserDefaultZoom, browserDefaultAppearance } = service.get();
      return { browserDefaultZoom, browserDefaultAppearance };
    };
    expect(read({ browserDefaultZoom: 0.66, browserDefaultAppearance: 'light' })).toEqual({
      browserDefaultZoom: 0.67,
      browserDefaultAppearance: 'light',
    });
    expect(read({ browserDefaultZoom: 'huge', browserDefaultAppearance: 'Dark' })).toEqual({
      browserDefaultZoom: 1,
      browserDefaultAppearance: 'system',
    });
  });

  it("keeps the windows' zoom level, persists it, and ignores what is no level", () => {
    const service = build();
    service.load();
    expect(service.get().appZoomLevel).toBeNull();
    service.setAppZoomLevel(1.5);
    service.setAppZoomLevel(Number.NaN);
    service.setAppZoomLevel(40);
    service.setAppZoomLevel('2');
    expect(service.get().appZoomLevel).toBe(1.5);
    const next = build();
    next.load();
    expect(next.get().appZoomLevel).toBe(1.5);
    fs.writeFileSync(file(), JSON.stringify({ appZoomLevel: 'big' }));
    next.load();
    expect(next.get().appZoomLevel).toBeNull();
  });

  it('persists a changed threshold, and 0 means off', () => {
    const service = build();
    service.load();
    service.setAutoSettleDays(0);
    const next = build();
    next.load();
    expect(next.get().autoSettleDays).toBe(0);
  });

  it('ignores a nonsense threshold', () => {
    const service = build();
    service.load();
    service.setAutoSettleDays(-3);
    service.setAutoSettleDays(Number.NaN);
    expect(service.get().autoSettleDays).toBe(7);
  });

  it('reads a file from before browser profiles as none, with Default the default', () => {
    fs.writeFileSync(file(), JSON.stringify({ linkTarget: 'consola' }));
    const service = build();
    service.load();
    expect(service.get()).toMatchObject({
      browserProfiles: [],
      browserDefaultProfileId: 'default',
    });
  });

  it('reads stored browser profiles one by one, and a default that is gone as Default', () => {
    fs.writeFileSync(
      file(),
      JSON.stringify({
        browserProfiles: [
          { id: 'work', name: 'Work', kind: 'persistent' },
          { id: 'default', name: 'Mine', kind: 'persistent' },
          { id: 'bad id', name: 'Bad', kind: 'persistent' },
        ],
        browserDefaultProfileId: 'gone',
      }),
    );
    const service = build();
    service.load();
    expect(service.get()).toMatchObject({
      browserProfiles: [{ id: 'work', name: 'Work', kind: 'persistent' }],
      browserDefaultProfileId: 'default',
    });
  });

  it('adds, renames, makes default and removes a browser profile, persisting each', () => {
    const service = build();
    service.load();
    const listener = vi.fn();
    service.onChange(listener);
    let next = 0;
    const newId = () => `profile-${++next}`;

    expect(service.addBrowserProfile(newId)).toEqual({
      id: 'profile-1',
      name: 'New profile',
      kind: 'persistent',
    });
    expect(service.addBrowserProfile(newId)?.name).toBe('New profile 2');
    service.renameBrowserProfile('profile-1', '  Work  ');
    service.renameBrowserProfile('profile-1', '');
    service.renameBrowserProfile('default', 'Mine');
    service.setBrowserDefaultProfile('profile-1');
    service.setBrowserDefaultProfile('incognito');
    expect(listener).toHaveBeenCalledTimes(4);

    const reloaded = build();
    reloaded.load();
    expect(reloaded.get()).toMatchObject({
      browserProfiles: [
        { id: 'profile-1', name: 'Work', kind: 'persistent' },
        { id: 'profile-2', name: 'New profile 2', kind: 'persistent' },
      ],
      browserDefaultProfileId: 'profile-1',
    });

    // Removing the default profile opens new tabs in Default again.
    reloaded.removeBrowserProfile('profile-1');
    expect(reloaded.get()).toMatchObject({
      browserProfiles: [{ id: 'profile-2', name: 'New profile 2', kind: 'persistent' }],
      browserDefaultProfileId: 'default',
    });
  });

  it('adds no browser profile past 24, and hands out copies', () => {
    const service = build();
    service.load();
    let next = 0;
    for (let index = 0; index < 24; index += 1) {
      expect(service.addBrowserProfile(() => `profile-${++next}`)).not.toBeNull();
    }
    expect(service.addBrowserProfile(() => `profile-${++next}`)).toBeNull();
    expect(service.get().browserProfiles).toHaveLength(24);
    service.get().browserProfiles[0].name = 'Changed';
    expect(service.get().browserProfiles[0].name).toBe('New profile');
  });

  it('acknowledging is permanent and clears what was pending', () => {
    const service = build();
    service.load();
    service.addPendingAutoSettle(['a']);
    service.acknowledgeAutoSettle();
    service.addPendingAutoSettle(['b']);
    const next = build();
    next.load();
    expect(next.get()).toMatchObject({ hasExplainedAutoSettle: true, pendingAutoSettle: [] });
  });
});
