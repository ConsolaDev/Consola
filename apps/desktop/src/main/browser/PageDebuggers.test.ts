import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  colorSchemeCommand,
  MAX_REATTACHES,
  PageDebuggers,
  REATTACH_WINDOW_MS,
} from './PageDebuggers';
import type { DebuggedPage } from './PageDebuggers';

/** A stand-in for `webContents.debugger`: it records what main sends. */
class FakeDebugger extends EventEmitter {
  attached = false;
  versions: string[] = [];
  detachCalls = 0;
  attachError: string | undefined;
  readonly sent: Array<{ method: string; params: unknown }> = [];

  attach(version: string) {
    if (this.attachError) throw new Error(this.attachError);
    this.attached = true;
    this.versions.push(version);
  }

  detach() {
    this.attached = false;
    this.detachCalls += 1;
  }

  isAttached() {
    return this.attached;
  }

  sendCommand(method: string, params: unknown): Promise<unknown> {
    if (!this.attached) return Promise.reject(new Error('Debugger is not attached'));
    this.sent.push({ method, params });
    return Promise.resolve({});
  }

  /** Chromium ends the attachment, as Electron reports it. */
  drop(reason = 'target closed') {
    this.attached = false;
    this.emit('detach', {}, reason);
  }

  /** The colour schemes sent, in order: '' lifts the emulation. */
  schemes() {
    return this.sent.map(
      (command) => (command.params as { features: Array<{ value: string }> }).features[0].value,
    );
  }
}

/** A stand-in for the page; like Electron's, a destroyed one throws on `.debugger`. */
class FakePage extends EventEmitter {
  destroyed = false;
  readonly pageDebugger = new FakeDebugger();
  get debugger() {
    if (this.destroyed) throw new Error('Object has been destroyed');
    return this.pageDebugger;
  }
  isDestroyed() {
    return this.destroyed;
  }
  destroy() {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

function setup() {
  const queued: Array<() => void> = [];
  let now = 1_000_000;
  const warn = vi.fn();
  const debuggers = new PageDebuggers({
    later: (fn) => queued.push(fn),
    warn,
    now: () => now,
  });
  const page = new FakePage();
  const asPage = page as unknown as DebuggedPage;
  const flush = () => {
    while (queued.length > 0) queued.shift()?.();
  };
  const advance = (ms: number) => {
    now += ms;
  };
  return { debuggers, page, asPage, flush, advance, warn, dbg: page.pageDebugger };
}

describe('colorSchemeCommand', () => {
  it('names the scheme, and lifts the emulation for the computer’s own', () => {
    expect(colorSchemeCommand('dark')).toEqual({
      method: 'Emulation.setEmulatedMedia',
      params: { features: [{ name: 'prefers-color-scheme', value: 'dark' }] },
    });
    expect(colorSchemeCommand('system').params.features[0].value).toBe('');
  });
});

describe('PageDebuggers', () => {
  it('attaches as the page attaches, at protocol 1.3, and tells it the scheme', () => {
    const { debuggers, asPage, dbg } = setup();
    debuggers.hold(asPage, 7, 'dark');
    expect(dbg.versions).toEqual(['1.3']);
    expect(dbg.schemes()).toEqual(['dark']);
    expect(debuggers.isHeld(7)).toBe(true);
  });

  it('sends nothing for the computer’s own scheme on a fresh attachment', () => {
    const { debuggers, asPage, dbg } = setup();
    debuggers.hold(asPage, 7, 'system');
    expect(dbg.attached).toBe(true);
    expect(dbg.sent).toEqual([]);
  });

  it('tells the page its tab’s scheme as it binds, and lifts it back to the computer’s', () => {
    const { debuggers, asPage, dbg } = setup();
    debuggers.hold(asPage, 7, 'system');
    debuggers.setAppearance(7, 'light');
    debuggers.setAppearance(7, 'light');
    debuggers.setAppearance(7, 'system');
    expect(dbg.schemes()).toEqual(['light', '']);
    // A page it does not hold is nothing to it.
    expect(() => debuggers.setAppearance(8, 'dark')).not.toThrow();
  });

  it('keeps one hold per page: a second hold only sets the scheme', () => {
    const { debuggers, asPage, dbg } = setup();
    debuggers.hold(asPage, 7, 'dark');
    debuggers.hold(asPage, 7, 'light');
    expect(dbg.versions).toEqual(['1.3']);
    expect(dbg.schemes()).toEqual(['dark', 'light']);
    expect(dbg.listenerCount('detach')).toBe(1);
  });

  it('attaches again once Chromium let go, and sets the scheme again', () => {
    const { debuggers, asPage, dbg, flush } = setup();
    debuggers.hold(asPage, 7, 'dark');
    dbg.drop();
    expect(dbg.attached).toBe(false);
    // Not inside Chromium's own handling of the detach.
    expect(dbg.versions).toEqual(['1.3']);
    flush();
    expect(dbg.versions).toEqual(['1.3', '1.3']);
    expect(dbg.schemes()).toEqual(['dark', 'dark']);
  });

  it('sets the scheme again after the person’s DevTools close', () => {
    const { debuggers, page, asPage, dbg } = setup();
    debuggers.hold(asPage, 7, 'light');
    page.emit('devtools-closed');
    expect(dbg.schemes()).toEqual(['light', 'light']);
  });

  it('stops attaching again to a page whose attachment keeps ending', () => {
    const { debuggers, asPage, dbg, flush, warn, advance } = setup();
    debuggers.hold(asPage, 7, 'dark');
    for (let i = 0; i < MAX_REATTACHES; i++) {
      dbg.drop();
      flush();
    }
    expect(dbg.versions).toHaveLength(MAX_REATTACHES + 1);
    dbg.drop();
    flush();
    expect(dbg.versions).toHaveLength(MAX_REATTACHES + 1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('keeps detaching'));
    // A while later, the page is attached to again.
    advance(REATTACH_WINDOW_MS);
    dbg.drop();
    flush();
    expect(dbg.versions).toHaveLength(MAX_REATTACHES + 2);
  });

  it('lets a destroyed page go, reading nothing off it and attaching nothing again', () => {
    const { debuggers, page, asPage, dbg, flush } = setup();
    debuggers.hold(asPage, 7, 'dark');
    page.destroy();
    expect(debuggers.isHeld(7)).toBe(false);
    dbg.drop();
    flush();
    expect(dbg.versions).toEqual(['1.3']);
    expect(dbg.listenerCount('detach')).toBe(0);
    expect(debuggers.attachAgain(7)).toBe(false);
  });

  it('holds nothing of a page destroyed as it attached', () => {
    const { debuggers, page, asPage, dbg } = setup();
    page.destroyed = true;
    debuggers.hold(asPage, 7, 'dark');
    expect(dbg.attached).toBe(false);
    expect(debuggers.isHeld(7)).toBe(false);
  });

  it('attaches again for the agent’s relay, only when it has to', () => {
    const { debuggers, asPage, dbg } = setup();
    expect(debuggers.attachAgain(7)).toBe(false);
    debuggers.hold(asPage, 7, 'dark');
    expect(debuggers.attachAgain(7)).toBe(true);
    expect(dbg.versions).toEqual(['1.3']);
    dbg.attached = false;
    expect(debuggers.attachAgain(7)).toBe(true);
    expect(dbg.versions).toEqual(['1.3', '1.3']);
    expect(dbg.schemes()).toEqual(['dark', 'dark']);
  });

  it('reports a page it cannot attach to, and holds no attachment', () => {
    const { debuggers, asPage, dbg, warn } = setup();
    dbg.attachError = 'Another debugger is already attached to this target';
    debuggers.hold(asPage, 7, 'dark');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Another debugger'));
    expect(debuggers.isHeld(7)).toBe(false);
    expect(dbg.sent).toEqual([]);
  });

  it('detaches from every page as the app quits', () => {
    const { debuggers, asPage, dbg, flush } = setup();
    debuggers.hold(asPage, 7, 'dark');
    debuggers.releaseAll();
    expect(dbg.detachCalls).toBe(1);
    expect(dbg.listenerCount('detach')).toBe(0);
    flush();
    expect(dbg.attached).toBe(false);
  });
});
