/**
 * MCP apps for the browser tests: each a document that speaks the MCP Apps protocol to its host as
 * a real app does (JSON-RPC over `postMessage` to its parent, answers through the bootstrap's
 * port), running a scenario and saying what happened as `key: value` lines: written into its own
 * page, and told its host as its context for the model (`ui/update-model-context`, which runs
 * unasked), so a test reads them from the commands its runner saw (the frame is on another origin,
 * where the page's locators cannot read). The replay host's stand-in server is `replayApp.ts`.
 */
/**
 * The app's runtime, then `scenario` (a script's body, run once the host has initialised it):
 * `send(method, params)` asks the host and resolves with its result (or rejects with its error),
 * `notify(method, params)` tells it, `report(key, value)` writes a line, and `onToolResult(f)`
 * runs `f` with the tool call's result once the host sends it. `markup` goes at the top of its
 * body, before its script.
 */
export function appDocument(scenario: string, markup = ''): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0">${markup}
<button id="press" style="display:block;width:100%;height:240px">Press me</button>
<script>
(() => {
  const pending = new Map();
  let next = 1;
  let toolResult = [];
  const report = (key, value) => {
    const text = key + ': ' + (typeof value === 'string' ? value : JSON.stringify(value));
    const line = document.createElement('pre');
    line.textContent = text;
    document.body.append(line);
    send('ui/update-model-context', { content: [{ type: 'text', text }] }).catch(() => {});
  };
  const send = (method, params) => new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, { resolve, reject });
    parent.postMessage({ jsonrpc: '2.0', id, method, params }, '*');
  });
  const notify = (method, params) => parent.postMessage({ jsonrpc: '2.0', method, params }, '*');
  const onToolResult = (run) => toolResult.push(run);
  addEventListener('message', (event) => {
    const message = event.data;
    if (!message || message.jsonrpc !== '2.0') return;
    if (message.method === undefined && pending.has(message.id)) {
      const waiting = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiting.reject(message.error);
      else waiting.resolve(message.result);
      return;
    }
    if (message.method === 'ui/notifications/tool-result') {
      for (const run of toolResult) run(message.params);
      toolResult = [];
    }
  });
  window.__app = { send, notify, report, onToolResult };
  send('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'sprocket-test-app', version: '1.0.0' },
    appCapabilities: {},
  }).then((result) => {
    report('host', result.hostInfo.name);
    notify('ui/notifications/initialized', {});
    (async () => {
${scenario}
    })().catch((error) => report('scenario failed', String(error && error.message || error)));
  });
})();
</script></body></html>`;
}

/** The scrape's app in the replay: it calls a read-only tool and reports what came back. */
export const REPLAY_APP_SCENARIO = `
      const { send, report, onToolResult } = window.__app;
      onToolResult(async (result) => {
        report('tool result', result.content.length > 0 ? 'received' : 'empty');
        try {
          const mapped = await send('tools/call', {
            name: 'firecrawl_map',
            arguments: { url: 'https://catalog-portal.sprocket.test' },
          });
          report('map', mapped.structuredContent.called);
        } catch (error) {
          report('map failed', error.message);
        }
        try {
          await send('tools/call', { name: 'firecrawl_agent_only', arguments: {} });
          report('hidden', 'ran');
        } catch (error) {
          report('hidden refused', error.message);
        }
      });
`;
