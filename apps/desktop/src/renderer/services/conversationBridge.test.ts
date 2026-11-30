import { MessageChannel } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATION_PORT_MESSAGE } from '../../shared/machineConversation';
import { PORT_ARRIVAL_MS, awaitPort } from './conversationBridge';
import type { PortMessageEvent, PortTarget } from './conversationBridge';

/** A window stand-in: it hands every listener the events a test posts. */
function target(): PortTarget & { post(event: PortMessageEvent): void; listening(): number } {
  const listeners = new Set<(event: PortMessageEvent) => void>();
  return {
    addEventListener: (_type, listener) => listeners.add(listener),
    removeEventListener: (_type, listener) => listeners.delete(listener),
    post: (event) => {
      for (const listener of [...listeners]) listener(event);
    },
    listening: () => listeners.size,
  };
}

const self = { window: 'itself' };
const frame = { window: 'an MCP app' };

/** A port, standing in for a page's `MessagePort`, that says when it is closed. */
function port() {
  const { port1 } = new MessageChannel();
  const close = vi.spyOn(port1, 'close');
  return { port: port1 as unknown as MessagePort, closed: () => close.mock.calls.length > 0 };
}

const message = (requestId: string, type = CONVERSATION_PORT_MESSAGE) => ({ type, requestId });

afterEach(() => {
  vi.useRealTimers();
});

describe('awaitPort', () => {
  it("takes only the window's own message, of the preload's type and the ask's id", async () => {
    const window = target();
    const waiting = awaitPort(window, self, 'ask-1');
    const posted = port();
    // A frame in the page posing as the preload, another ask's port, and messages it ignores.
    window.post({ source: frame, data: message('ask-1'), ports: [port().port] });
    window.post({ source: self, data: message('ask-2'), ports: [port().port] });
    window.post({ source: self, data: message('ask-1', 'other'), ports: [port().port] });
    window.post({ source: self, data: message('ask-1'), ports: [] });
    expect(window.listening()).toBe(1);
    window.post({ source: self, data: message('ask-1'), ports: [posted.port] });
    await expect(waiting.port).resolves.toBe(posted.port);
    expect(window.listening()).toBe(0);
    expect(posted.closed()).toBe(false);
  });

  it('closes a port that comes after the ask was given up, and stops listening in time', () => {
    vi.useFakeTimers();
    const window = target();
    const waiting = awaitPort(window, self, 'ask-1');
    waiting.abandon();
    const late = port();
    window.post({ source: self, data: message('ask-1'), ports: [late.port] });
    expect(late.closed()).toBe(true);
    expect(window.listening()).toBe(0);

    const never = awaitPort(window, self, 'ask-2');
    never.abandon();
    expect(window.listening()).toBe(1);
    vi.advanceTimersByTime(PORT_ARRIVAL_MS);
    expect(window.listening()).toBe(0);
  });

  it('closes a port that came before the ask was given up', async () => {
    const window = target();
    const waiting = awaitPort(window, self, 'ask-1');
    const early = port();
    window.post({ source: self, data: message('ask-1'), ports: [early.port] });
    await waiting.port;
    waiting.abandon();
    expect(early.closed()).toBe(true);
  });
});
