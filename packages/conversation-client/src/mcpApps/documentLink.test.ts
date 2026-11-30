import { MCP_APP_DOCUMENT_MESSAGE } from '@consola/conversation/mcpApp';
import { describe, expect, it } from 'vite-plus/test';

import { attachMcpAppDocumentLink } from './documentLink.ts';
import type { McpAppDocumentPort } from './documentLink.ts';
import { decideMcpAppToolCall } from './host.ts';

/** A document's port: what the link sends it, and a way to answer as the document. */
const documentPort = () => {
  const sent: unknown[] = [];
  const port: McpAppDocumentPort = {
    postMessage: (message) => sent.push(message),
    onmessage: null,
  };
  return { port, sent, answer: (data: unknown) => port.onmessage?.({ data }) };
};

const frameWindow = { name: "the app's frame" };
const otherWindow = { name: 'another frame' };

describe('attachMcpAppDocumentLink', () => {
  it("delivers only what the frame's own document sent, confirmed over its port", () => {
    const frame = { contentWindow: frameWindow };
    const delivered: unknown[] = [];
    const link = attachMcpAppDocumentLink(
      frame,
      'http://localhost:5177',
      (data) => delivered.push(data),
      () => {
        throw new Error('The bridge is there.');
      },
      () => {
        throw new Error('The document is still there.');
      },
    );
    const { port, sent, answer } = documentPort();
    link.receive({ source: frameWindow, data: { t3: MCP_APP_DOCUMENT_MESSAGE }, ports: [port] });

    // Another frame, or the page itself, cannot speak as the app.
    link.receive({
      source: otherWindow,
      data: { jsonrpc: '2.0', id: 1, method: 'tools/call' },
      ports: [],
    });
    link.receive({
      source: null,
      data: { jsonrpc: '2.0', id: 2, method: 'tools/call' },
      ports: [],
    });
    expect(sent).toEqual([]);

    // The frame's message waits for its document to confirm it.
    const call = { jsonrpc: '2.0', id: 3, method: 'tools/call' };
    link.receive({ source: frameWindow, data: call, ports: [] });
    expect(sent).toEqual([{ alive: 0 }]);
    expect(delivered).toEqual([]);
    answer({ alive: 0 });
    expect(delivered).toEqual([call]);
    // A forged confirmation of a probe never sent delivers nothing.
    answer({ alive: 7 });
    expect(delivered).toEqual([call]);

    // Answers go over the port alone, with the page's origin.
    link.post({ jsonrpc: '2.0', id: 3, result: {} });
    expect(sent.at(-1)).toEqual({
      message: { jsonrpc: '2.0', id: 3, result: {} },
      origin: 'http://localhost:5177',
    });
  });

  it("gives no bridge to a frame whose first message is not its document's port", () => {
    const frame = { contentWindow: frameWindow };
    let missing = 0;
    const delivered: unknown[] = [];
    const link = attachMcpAppDocumentLink(
      frame,
      'http://localhost:5177',
      (data) => delivered.push(data),
      () => {
        missing += 1;
      },
      () => undefined,
    );
    link.receive({
      source: frameWindow,
      data: { jsonrpc: '2.0', id: 1, method: 'ui/initialize' },
      ports: [],
    });
    const { port, sent } = documentPort();
    // A port handed over later is not taken.
    link.receive({ source: frameWindow, data: { t3: MCP_APP_DOCUMENT_MESSAGE }, ports: [port] });
    link.post({ jsonrpc: '2.0', method: 'ui/notifications/tool-input' });
    expect(missing).toBe(1);
    expect(link.status()).toBe('missing');
    expect(sent).toEqual([]);
    expect(delivered).toEqual([]);
  });
});

describe("a frame's document leaving", () => {
  const attach = () => {
    const frame = { contentWindow: frameWindow };
    const delivered: unknown[] = [];
    let left = 0;
    const link = attachMcpAppDocumentLink(
      frame,
      'http://localhost:5177',
      (data) => delivered.push(data),
      () => {
        throw new Error('The bridge is there.');
      },
      () => {
        left += 1;
      },
    );
    return { link, delivered, left: () => left };
  };

  it('ends the link when its document says it left: nothing is delivered or sent after', () => {
    const { link, delivered, left } = attach();
    const { port, sent, answer } = documentPort();
    expect(link.status()).toBe('waiting');
    link.receive({ source: frameWindow, data: { t3: MCP_APP_DOCUMENT_MESSAGE }, ports: [port] });
    expect(link.status()).toBe('linked');
    link.receive({
      source: frameWindow,
      data: { jsonrpc: '2.0', id: 1, method: 'tools/call' },
      ports: [],
    });
    expect(sent).toEqual([{ alive: 0 }]);
    answer({ left: true });
    expect(left()).toBe(1);
    expect(link.status()).toBe('left');
    // The probe the document sent before it left no longer delivers anything.
    answer({ alive: 0 });
    link.receive({
      source: frameWindow,
      data: { jsonrpc: '2.0', id: 2, method: 'tools/call' },
      ports: [],
    });
    link.post({ jsonrpc: '2.0', method: 'ui/notifications/tool-input' });
    answer({ left: true });
    expect(delivered).toEqual([]);
    expect(sent).toEqual([{ alive: 0 }]);
    expect(left()).toBe(1);
  });

  it('confirms its document only when the document that holds the port answers', () => {
    const { link, delivered } = attach();
    const confirmed: string[] = [];
    // A check asked before the port came is sent once it comes.
    link.confirmDocument(() => confirmed.push('first'));
    const { port, sent, answer } = documentPort();
    link.receive({ source: frameWindow, data: { t3: MCP_APP_DOCUMENT_MESSAGE }, ports: [port] });
    expect(sent).toEqual([{ alive: 0 }]);
    answer({ alive: 0 });
    expect(confirmed).toEqual(['first']);
    // A cancelled check is never answered, and a check's answer delivers no message.
    const cancel = link.confirmDocument(() => confirmed.push('cancelled'));
    cancel();
    answer({ alive: 1 });
    link.confirmDocument(() => confirmed.push('later'));
    answer({ alive: 2 });
    answer({ alive: 2 });
    expect(confirmed).toEqual(['first', 'later']);
    expect(delivered).toEqual([]);
  });
});

describe('decideMcpAppToolCall', () => {
  it.each([
    [{ callable: false, readOnly: true }, 'refuse'],
    [{ callable: true, readOnly: true }, 'run'],
    [{ callable: true, readOnly: false }, 'ask'],
  ] as const)('decides %j: %s', (info, expected) => {
    expect(decideMcpAppToolCall(info)).toBe(expected);
  });
});
