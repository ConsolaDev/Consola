import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CdpRelay, DEVTOOLS_OPEN_MESSAGE, NOT_HELD_MESSAGE } from './CdpRelay';
import type { CdpRelayOptions, RelayGuest } from './CdpRelay';
import { PAGE_SESSION_ID } from './cdpRelayProtocol';

type Message = Record<string, unknown>;

/** The session Chromium gives the relay on the page, through main's attachment. */
const AGENT_SESSION = 'AGENT-SESSION';

/**
 * A stand-in for `webContents.debugger`, attached by main (`PageDebuggers`):
 * one page, answering every command with `{}`. Main's own session is the one
 * with no id; the relay's is `AGENT_SESSION`.
 */
class FakeDebugger extends EventEmitter {
  attached = true;
  attachCalls = 0;
  detachCalls = 0;
  /** Sessions the relay asked to open on the page, by target. */
  readonly opened: string[] = [];
  /** Sessions the relay ended. */
  readonly ended: string[] = [];
  /** Why opening a session fails, if it does. */
  openError: string | undefined;
  /** Holds the answer to opening a session until called, when set. */
  holdOpen: ((release: () => void) => void) | undefined;
  readonly commands: Array<{ method: string; params: unknown; sessionId?: string }> = [];
  answer: (method: string, params: unknown) => Promise<unknown> = async () => ({});

  attach() {
    this.attached = true;
    this.attachCalls += 1;
  }

  detach() {
    this.attached = false;
    this.detachCalls += 1;
  }

  isAttached() {
    return this.attached;
  }

  sendCommand(method: string, params?: unknown, sessionId?: string): Promise<unknown> {
    if (!this.attached) return Promise.reject(new Error('Debugger is not attached'));
    if (method === 'Target.getTargetInfo') {
      return Promise.resolve({
        targetInfo: { targetId: 'GUEST-TARGET', type: 'webview', url: 'http://x/', title: 'X' },
      });
    }
    if (method === 'Target.attachToTarget' && sessionId === undefined) {
      const { targetId, flatten } = params as { targetId: string; flatten: boolean };
      if (this.openError) return Promise.reject(new Error(this.openError));
      this.opened.push(`${targetId}${flatten ? ' (flat)' : ''}`);
      const answer = { sessionId: AGENT_SESSION };
      const hold = this.holdOpen;
      if (!hold) return Promise.resolve(answer);
      return new Promise((resolve) => hold(() => resolve(answer)));
    }
    if (method === 'Target.detachFromTarget' && sessionId === undefined) {
      this.ended.push((params as { sessionId: string }).sessionId);
      return Promise.resolve({});
    }
    this.commands.push(
      sessionId === undefined ? { method, params } : { method, params, sessionId },
    );
    return this.answer(method, params);
  }

  /** What Electron emits for an event; `sessionId` is empty for main's own session. */
  emitEvent(method: string, params: unknown, sessionId = AGENT_SESSION) {
    this.emit('message', {}, method, params, sessionId);
  }
}

const relays: CdpRelay[] = [];
afterEach(() => {
  for (const relay of relays.splice(0)) relay.close();
});

/**
 * A stand-in for the guest's `WebContents`. Like Electron's, a destroyed one
 * throws on everything read from it but `isDestroyed`.
 */
class FakeGuest extends EventEmitter {
  devToolsOpen = false;
  destroyed = false;
  constructor(private readonly pageDebugger: FakeDebugger) {
    super();
  }
  get debugger() {
    if (this.destroyed) throw new Error('Object has been destroyed');
    return this.pageDebugger;
  }
  getUserAgent() {
    return 'Mozilla/5.0 Consola';
  }
  isDevToolsOpened() {
    return this.devToolsOpen;
  }
  isDestroyed() {
    return this.destroyed;
  }
  /** As Electron destroys it: marked first, then its `destroyed` event. */
  destroy() {
    this.destroyed = true;
    this.emit('destroyed');
  }
}

const guestOf = (fake: FakeDebugger) => new FakeGuest(fake) as unknown as RelayGuest & FakeGuest;

/** A relay with Playwright's side played by the test, as CRConnection wires a transport. */
function open(options: CdpRelayOptions = {}) {
  const fake = new FakeDebugger();
  const guest = guestOf(fake);
  const onClose = vi.fn();
  const relay = CdpRelay.open(guest, { onClose, ...options });
  relays.push(relay);
  const received: Message[] = [];
  const onclose = vi.fn();
  relay.onmessage = (message) => received.push(message as Message);
  relay.onclose = onclose;
  const until = async (match: (message: Message) => boolean): Promise<Message> => {
    await vi.waitFor(() => expect(received.find(match)).toBeDefined());
    return received.find(match) as Message;
  };
  const call = (id: number, method: string, params?: Message, sessionId?: string) => {
    relay.send(
      sessionId === undefined ? { id, method, params } : { id, method, params, sessionId },
    );
    return until((message) => message.id === id);
  };
  const announce = async () => {
    await call(1, 'Target.setAutoAttach', { autoAttach: true, flatten: true });
    await until((message) => message.method === 'Target.attachedToTarget');
  };
  return { fake, guest, relay, onClose, onclose, received, until, call, announce };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('CdpRelay as Playwright’s transport', () => {
  it('shares main’s attachment through a session of its own on the page, never attaching itself', async () => {
    const ensureAttached = vi.fn();
    const { fake } = open({ ensureAttached });
    expect(ensureAttached).toHaveBeenCalledOnce();
    await settle();
    expect(fake.opened).toEqual(['GUEST-TARGET (flat)']);
    expect(fake.attachCalls).toBe(0);
    expect(fake.detachCalls).toBe(0);
  });

  it('answers through onmessage, never inside send', async () => {
    const { relay, received } = open();
    relay.send({ id: 1, method: 'Browser.getVersion' });
    expect(received).toEqual([]);
    await settle();
    expect(received).toEqual([
      { id: 1, result: expect.objectContaining({ userAgent: 'Mozilla/5.0 Consola' }) },
    ]);
  });

  it('announces the page under its real target id, as a page', async () => {
    const { call, until } = open();
    await call(1, 'Target.setAutoAttach', { autoAttach: true, flatten: true });
    expect(await until((message) => message.method === 'Target.attachedToTarget')).toEqual({
      method: 'Target.attachedToTarget',
      params: expect.objectContaining({
        sessionId: PAGE_SESSION_ID,
        targetInfo: expect.objectContaining({ targetId: 'GUEST-TARGET', type: 'page' }),
      }),
    });
  });

  it('forwards a page command to the debugger and routes the answer back', async () => {
    const { fake, call, announce } = open();
    fake.answer = async () => ({ result: { type: 'number', value: 2 } });
    await announce();
    const reply = await call(2, 'Runtime.evaluate', { expression: '1+1' }, PAGE_SESSION_ID);
    expect(reply).toEqual({
      id: 2,
      result: { result: { type: 'number', value: 2 } },
      sessionId: PAGE_SESSION_ID,
    });
    // On the relay's own session, with its user gesture taken off: an agent's
    // script opens no chooser.
    expect(fake.commands).toEqual([
      {
        method: 'Runtime.evaluate',
        params: { expression: '1+1', userGesture: false },
        sessionId: AGENT_SESSION,
      },
    ]);
  });

  it('refuses a new page, or any other unknown browser-level command, with a CDP error', async () => {
    const { fake, call } = open();
    expect(await call(1, 'Target.createTarget', { url: 'about:blank' })).toEqual({
      id: 1,
      error: { code: -32_000, message: expect.stringContaining('Target.createTarget') },
    });
    expect(await call(2, 'Storage.getCookies', {})).toHaveProperty('error');
    expect(fake.commands).toEqual([]);
  });

  it('swallows Playwright’s focus emulation, while main can still set it itself', async () => {
    const { relay, fake, call, announce } = open();
    await announce();
    const reply = await call(
      2,
      'Emulation.setFocusEmulationEnabled',
      { enabled: true },
      PAGE_SESSION_ID,
    );
    expect(reply).toEqual({ id: 2, result: {}, sessionId: PAGE_SESSION_ID });
    expect(fake.commands).toEqual([]);
    await relay.setFocusEmulation(true);
    await relay.setFocusEmulation(false);
    // On the relay's session, so it ends with the agent's connection whatever happens.
    expect(fake.commands).toEqual([
      {
        method: 'Emulation.setFocusEmulationEnabled',
        params: { enabled: true },
        sessionId: AGENT_SESSION,
      },
      {
        method: 'Emulation.setFocusEmulationEnabled',
        params: { enabled: false },
        sessionId: AGENT_SESSION,
      },
    ]);
  });

  it('answers Playwright’s media emulation itself: main’s colour scheme stays', async () => {
    const { fake, call, announce } = open();
    await announce();
    const reply = await call(
      2,
      'Emulation.setEmulatedMedia',
      { features: [{ name: 'prefers-color-scheme', value: 'light' }] },
      PAGE_SESSION_ID,
    );
    expect(reply).toEqual({ id: 2, result: {}, sessionId: PAGE_SESSION_ID });
    expect(fake.commands).toEqual([]);
  });

  it('never lets main’s own session reach Playwright', async () => {
    const { fake, announce, received } = open();
    await announce();
    received.length = 0;
    // What main's session hears: its own events, and the relay's session opening.
    fake.emitEvent('Page.loadEventFired', { timestamp: 1 }, '');
    fake.emitEvent(
      'Target.attachedToTarget',
      { sessionId: AGENT_SESSION, targetInfo: { targetId: 'GUEST-TARGET', type: 'webview' } },
      '',
    );
    // Main's colour scheme reaches no session of the agent's.
    fake.emitEvent('Runtime.executionContextCreated', { context: { id: 9 } }, 'MAIN-OTHER');
    await settle();
    expect(received).toEqual([]);
  });

  it('delivers the relay session’s events, under the page session or the child’s own', async () => {
    const { fake, announce, until } = open();
    await announce();
    fake.emitEvent('Target.attachedToTarget', {
      sessionId: 'IFRAME-SESSION',
      targetInfo: { targetId: 'IFRAME', type: 'iframe' },
      waitingForDebugger: true,
    });
    fake.emitEvent('Page.loadEventFired', { timestamp: 1 });
    fake.emitEvent('Runtime.executionContextCreated', { context: { id: 2 } }, 'IFRAME-SESSION');
    expect(await until((message) => message.method === 'Page.loadEventFired')).toEqual({
      method: 'Page.loadEventFired',
      params: { timestamp: 1 },
      sessionId: PAGE_SESSION_ID,
    });
    expect(
      await until((message) => message.method === 'Runtime.executionContextCreated'),
    ).toHaveProperty('sessionId', 'IFRAME-SESSION');
  });

  // What a page's session could otherwise reach (other targets, downloads,
  // files), against the fake: none of it may reach the debugger.
  it('keeps the page’s session to the page: no other target, no downloads, no files', async () => {
    const { fake, call, announce } = open();
    await announce();
    const attempts: Array<[string, Message]> = [
      ['Target.getTargets', {}],
      ['Target.attachToTarget', { targetId: 'HOST-WINDOW', flatten: true }],
      ['Page.setDownloadBehavior', { behavior: 'allow', downloadPath: '/tmp/anywhere' }],
      ['DOM.setFileInputFiles', { files: ['/etc/hosts'], nodeId: 7 }],
      ['Page.navigate', { url: 'file:///etc/hosts' }],
      ['Page.bringToFront', {}],
    ];
    let id = 10;
    for (const [method, params] of attempts) {
      expect(await call(id++, method, params, PAGE_SESSION_ID)).toHaveProperty('error');
    }
    // Answered by the relay itself, so it changes nothing either.
    const downloads = await call(
      id++,
      'Browser.setDownloadBehavior',
      {
        behavior: 'allow',
        downloadPath: '/tmp/anywhere',
      },
      PAGE_SESSION_ID,
    );
    expect(downloads).toHaveProperty('result', {});
    // A session id the page never announced gets nowhere.
    expect(await call(id, 'Runtime.evaluate', { expression: '1' }, 'HOST-SESSION')).toHaveProperty(
      'error',
    );
    expect(fake.commands).toEqual([]);
  });
});

describe('CdpRelay lifetime', () => {
  it('refuses a page whose debugger main does not hold, and attaches nothing itself', () => {
    const fake = new FakeDebugger();
    fake.attached = false;
    expect(() => CdpRelay.open(guestOf(fake))).toThrow(NOT_HELD_MESSAGE);
    expect(fake.attachCalls).toBe(0);
    expect(fake.listenerCount('message')).toBe(0);
    expect(fake.listenerCount('detach')).toBe(0);
  });

  it('asks main to hold the debugger first, then shares what main attached', async () => {
    const fake = new FakeDebugger();
    fake.attached = false;
    const relay = CdpRelay.open(guestOf(fake), { ensureAttached: () => fake.attach() });
    relays.push(relay);
    await settle();
    expect(fake.opened).toEqual(['GUEST-TARGET (flat)']);
    expect(relay.isClosed).toBe(false);
  });

  it('closes, with the reason, when its session cannot be opened', async () => {
    const fake = new FakeDebugger();
    fake.openError = 'No target with given id found';
    const onClose = vi.fn();
    const relay = CdpRelay.open(guestOf(fake), { onClose });
    relays.push(relay);
    await settle();
    expect(relay.isClosed).toBe(true);
    expect(onClose).toHaveBeenCalledWith(
      'Could not attach to the page: No target with given id found',
    );
    expect(fake.detachCalls).toBe(0);
  });

  it('ends a session that arrives after it closed, as it arrives', async () => {
    const fake = new FakeDebugger();
    let release = () => {};
    fake.holdOpen = (go) => (release = go);
    const relay = CdpRelay.open(guestOf(fake));
    await settle();
    relay.close();
    expect(fake.ended).toEqual([]);
    release();
    await settle();
    expect(fake.ended).toEqual([AGENT_SESSION]);
    expect(fake.detachCalls).toBe(0);
  });

  // Electron 43 lets DevTools and the debugger share a guest, so the relay
  // has to step aside on its own: the person comes first.
  it('will not open while DevTools is open on the page', () => {
    const fake = new FakeDebugger();
    const guest = guestOf(fake);
    guest.devToolsOpen = true;
    expect(() => CdpRelay.open(guest)).toThrow(DEVTOOLS_OPEN_MESSAGE);
    expect(fake.opened).toEqual([]);
    expect(guest.listenerCount('devtools-opened')).toBe(0);
  });

  it('closes when the person opens DevTools on the page, ending its session and nothing of main’s', async () => {
    const { relay, guest, fake, onclose, onClose } = open();
    await settle();
    guest.emit('devtools-opened');
    expect(relay.isClosed).toBe(true);
    expect(fake.ended).toEqual([AGENT_SESSION]);
    expect(fake.detachCalls).toBe(0);
    expect(fake.attached).toBe(true);
    expect(onclose).toHaveBeenCalledWith(DEVTOOLS_OPEN_MESSAGE);
    expect(onClose).toHaveBeenCalledWith(DEVTOOLS_OPEN_MESSAGE);
  });

  it('close() ends its session once, never main’s attachment, and tells Playwright and main, once', async () => {
    const { relay, guest, fake, onClose, onclose, received } = open();
    await settle();
    relay.close('The tab was closed.');
    relay.close();
    expect(fake.ended).toEqual([AGENT_SESSION]);
    expect(fake.detachCalls).toBe(0);
    expect(fake.listenerCount('message')).toBe(0);
    expect(fake.listenerCount('detach')).toBe(0);
    expect(guest.listenerCount('devtools-opened')).toBe(0);
    expect(onclose).toHaveBeenCalledExactlyOnceWith('The tab was closed.');
    expect(onClose).toHaveBeenCalledExactlyOnceWith('The tab was closed.');
    expect(relay.isClosed).toBe(true);
    relay.send({ id: 9, method: 'Browser.getVersion' });
    await settle();
    expect(received).toEqual([]);
    await expect(relay.setFocusEmulation(true)).rejects.toThrow(/closed/);
  });

  it('tells main before Playwright, and one listener failing does not silence the other', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const order: string[] = [];
    const fake = new FakeDebugger();
    const relay = CdpRelay.open(guestOf(fake), {
      onClose: () => {
        order.push('main');
        throw new Error('main failed');
      },
    });
    relay.onclose = () => {
      order.push('playwright');
      throw new Error('playwright failed');
    };
    await settle();
    expect(() => relay.close('The tab was closed.')).not.toThrow();
    expect(order).toEqual(['main', 'playwright']);
    expect(fake.ended).toEqual([AGENT_SESSION]);
    expect(fake.detachCalls).toBe(0);
    warn.mockRestore();
  });

  it('drops answers still in flight when it closes', async () => {
    const { relay, fake, received, announce } = open();
    await announce();
    received.length = 0;
    let finish: (value: unknown) => void = () => {};
    fake.answer = () => new Promise((resolve) => (finish = resolve));
    relay.send({ id: 2, method: 'Page.getFrameTree', params: {}, sessionId: PAGE_SESSION_ID });
    await settle();
    relay.close();
    finish({ root: {} });
    await settle();
    expect(received).toEqual([]);
  });

  it('closes when its page is destroyed, reading nothing off it', async () => {
    const { guest, relay, onClose, onclose, fake } = open();
    await settle();
    expect(() => guest.destroy()).not.toThrow();
    expect(relay.isClosed).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
    expect(onclose).toHaveBeenCalledOnce();
    // The attachment and the session ended with the page.
    expect(fake.ended).toEqual([]);
    expect(fake.detachCalls).toBe(0);
    expect(fake.listenerCount('message')).toBe(0);
  });

  it('closes without touching a page destroyed before it heard, when main closes it first', () => {
    // As a page-gone watcher runs before the relay's own `destroyed` listener.
    const { guest, relay, onClose, onclose, fake } = open();
    guest.destroyed = true;
    expect(() => relay.close('The tab’s page went away.')).not.toThrow();
    expect(onClose).toHaveBeenCalledWith('The tab’s page went away.');
    expect(onclose).toHaveBeenCalledOnce();
    expect(fake.listenerCount('message')).toBe(0);
    expect(fake.detachCalls).toBe(0);
    expect(() => guest.emit('destroyed')).not.toThrow();
  });

  it('closes when main’s attachment ends on its own, ending nothing more', async () => {
    const { relay, fake, onclose, onClose } = open();
    await settle();
    fake.emit('detach', {}, 'Replaced by DevTools');
    expect(relay.isClosed).toBe(true);
    expect(fake.detachCalls).toBe(0);
    expect(fake.ended).toEqual([]);
    expect(onclose).toHaveBeenCalledWith(expect.stringContaining('Replaced by DevTools'));
    expect(onClose).toHaveBeenCalledWith(expect.stringContaining('Replaced by DevTools'));
  });

  it('closes when Chromium ends its session, and not when another session ends', async () => {
    const { relay, fake, onclose } = open();
    await settle();
    fake.emitEvent('Target.detachedFromTarget', { sessionId: 'SOMEONE-ELSE' }, '');
    expect(relay.isClosed).toBe(false);
    fake.emitEvent('Target.detachedFromTarget', { sessionId: AGENT_SESSION }, '');
    expect(relay.isClosed).toBe(true);
    expect(fake.ended).toEqual([]);
    expect(onclose).toHaveBeenCalledWith("The agent's session on the page ended.");
  });

  it('closes, rather than letting callbacks pile up, when the page stops answering', async () => {
    const { relay, fake, onclose, announce } = open({ maxCommandsInFlight: 3 });
    await announce();
    fake.answer = () => new Promise(() => {});
    for (let id = 10; id < 13; id++) {
      relay.send({ id, method: 'Runtime.releaseObject', params: {}, sessionId: PAGE_SESSION_ID });
    }
    expect(relay.isClosed).toBe(false);
    relay.send({ id: 13, method: 'Runtime.releaseObject', params: {}, sessionId: PAGE_SESSION_ID });
    expect(relay.isClosed).toBe(true);
    expect(fake.ended).toEqual([AGENT_SESSION]);
    expect(fake.detachCalls).toBe(0);
    expect(onclose).toHaveBeenCalledWith(expect.stringContaining('stopped answering'));
  });
});
