import { beforeEach, describe, expect, it, vi } from 'vitest';
import { guardedIpc } from './guardedIpc';

/**
 * `guardedIpc` as Electron calls it: the handler it registers on `ipcMain`, handed an event from
 * a Consola window's main frame, or from a frame inside the window (an MCP app's, 42.43,
 * CON-211), which it refuses before the handler runs.
 */
const registered = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  listeners: new Map<string, (event: unknown, ...args: unknown[]) => void>(),
}));

vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
      registered.handlers.set(channel, handler),
    on: (channel: string, listener: (event: unknown, ...args: unknown[]) => void) =>
      registered.listeners.set(channel, listener),
    removeHandler: (channel: string) => registered.handlers.delete(channel),
    removeAllListeners: () => registered.listeners.clear(),
  },
}));

vi.mock('./windowRegistry', () => ({ isConsolaContents: (id: number) => id === 7 }));

const mainFrame = { name: 'main frame' };
const appFrame = { name: "an MCP app's frame" };
const eventFrom = (senderFrame: unknown, id = 7) => ({
  sender: { id, getType: () => 'window', mainFrame },
  senderFrame,
});

describe('guardedIpc', () => {
  beforeEach(() => {
    registered.handlers.clear();
    registered.listeners.clear();
  });

  it("answers a Consola window's main frame", async () => {
    const handler = vi.fn(() => 'the address');
    guardedIpc.handle('conversation:app-document-address', handler);
    const registeredHandler = registered.handlers.get('conversation:app-document-address');
    const event = eventFrom(mainFrame);
    await expect(
      Promise.resolve(registeredHandler?.(event, 'session-1', 'thread-html-1')),
    ).resolves.toBe('the address');
    expect(handler).toHaveBeenCalledWith(event, 'session-1', 'thread-html-1');
  });

  it('refuses a frame inside the window, and contents that are no Consola window', () => {
    const handler = vi.fn();
    guardedIpc.handle('conversation:open-port', handler);
    const registeredHandler = registered.handlers.get('conversation:open-port');
    expect(() => registeredHandler?.(eventFrom(appFrame), 'session-1', 'ask-1')).toThrow(
      /Refused conversation:open-port/,
    );
    expect(() => registeredHandler?.(eventFrom(mainFrame, 8), 'session-1', 'ask-1')).toThrow(
      /not a Consola window/,
    );
    expect(handler).not.toHaveBeenCalled();
  });

  it('drops a message sent from a frame inside the window, unheard', () => {
    const listener = vi.fn();
    guardedIpc.on('terminal:input', listener);
    registered.listeners.get('terminal:input')?.(eventFrom(appFrame), 'rm -rf ~\n');
    expect(listener).not.toHaveBeenCalled();
    registered.listeners.get('terminal:input')?.(eventFrom(mainFrame), 'ls\n');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
