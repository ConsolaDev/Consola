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
      conversationRuntimeMode: 'approval-required',
      agentBrowserAccess: true,
      browserSearchEngine: 'duckduckgo',
      browserCustomSearchUrl: '',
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
      conversationRuntimeMode: 'approval-required',
      agentBrowserAccess: true,
      browserSearchEngine: 'duckduckgo',
      browserCustomSearchUrl: '',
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
