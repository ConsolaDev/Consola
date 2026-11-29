import { MCP_APP_DOCUMENT_MESSAGE } from "@consola/conversation/mcpApp";
import { describe, expect, it } from "vite-plus/test";

import { attachMcpAppDocumentLink, type McpAppDocumentPort } from "./documentLink.ts";
import { decideMcpAppToolCall } from "./host.ts";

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
const otherWindow = { name: "another frame" };

describe("attachMcpAppDocumentLink", () => {
  it("delivers only what the frame's own document sent, confirmed over its port", () => {
    const frame = { contentWindow: frameWindow };
    const delivered: unknown[] = [];
    const link = attachMcpAppDocumentLink(frame, "http://localhost:5177", (data) => delivered.push(data), () => {
      throw new Error("The bridge is there.");
    });
    const { port, sent, answer } = documentPort();
    link.receive({ source: frameWindow, data: { t3: MCP_APP_DOCUMENT_MESSAGE }, ports: [port] });

    // Another frame, or the page itself, cannot speak as the app.
    link.receive({ source: otherWindow, data: { jsonrpc: "2.0", id: 1, method: "tools/call" }, ports: [] });
    link.receive({ source: null, data: { jsonrpc: "2.0", id: 2, method: "tools/call" }, ports: [] });
    expect(sent).toEqual([]);

    // The frame's message waits for its document to confirm it.
    const call = { jsonrpc: "2.0", id: 3, method: "tools/call" };
    link.receive({ source: frameWindow, data: call, ports: [] });
    expect(sent).toEqual([{ alive: 0 }]);
    expect(delivered).toEqual([]);
    answer({ alive: 0 });
    expect(delivered).toEqual([call]);
    // A forged confirmation of a probe never sent delivers nothing.
    answer({ alive: 7 });
    expect(delivered).toEqual([call]);

    // Answers go over the port alone, with the page's origin.
    link.post({ jsonrpc: "2.0", id: 3, result: {} });
    expect(sent.at(-1)).toEqual({
      message: { jsonrpc: "2.0", id: 3, result: {} },
      origin: "http://localhost:5177",
    });
  });

  it("gives no bridge to a frame whose first message is not its document's port", () => {
    const frame = { contentWindow: frameWindow };
    let missing = 0;
    const delivered: unknown[] = [];
    const link = attachMcpAppDocumentLink(frame, "http://localhost:5177", (data) => delivered.push(data), () => {
      missing += 1;
    });
    link.receive({ source: frameWindow, data: { jsonrpc: "2.0", id: 1, method: "ui/initialize" }, ports: [] });
    const { port, sent } = documentPort();
    // A port handed over later is not taken.
    link.receive({ source: frameWindow, data: { t3: MCP_APP_DOCUMENT_MESSAGE }, ports: [port] });
    link.post({ jsonrpc: "2.0", method: "ui/notifications/tool-input" });
    expect(missing).toBe(1);
    expect(sent).toEqual([]);
    expect(delivered).toEqual([]);
  });
});

describe("decideMcpAppToolCall", () => {
  it.each([
    [{ callable: false, readOnly: true }, "refuse"],
    [{ callable: true, readOnly: true }, "run"],
    [{ callable: true, readOnly: false }, "ask"],
  ] as const)("decides %j: %s", (info, expected) => {
    expect(decideMcpAppToolCall(info)).toBe(expected);
  });
});
