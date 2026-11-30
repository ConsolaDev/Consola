/**
 * The `ui://` documents of Consola's own MCP apps (`consolaApps.ts`): one HTML file each, its
 * script and style inline, since a document runs under the strictest policy an app can have
 * (`@consola/conversation/mcpApp`'s `mcpAppContentSecurityPolicy` with no domain declared: no
 * connection, no other origin's script, style, image or font, no form sent anywhere), at an opaque
 * origin, in a frame without `allow-same-origin`.
 *
 * Each speaks the MCP Apps bridge as any app does (`ui/initialize`, then
 * `ui/notifications/initialized`, its size as it changes), hears only its parent window, and draws
 * only what its tool returned (`ui/notifications/tool-result`: the structured content, else the
 * text). It calls no tool, reads no resource and sends the model nothing. What it draws is
 * untrusted (an agent's words, a file's lines): every piece goes in as a text node
 * (`textContent`), never as markup, so nothing in it is parsed as HTML or runs.
 *
 * Pure strings, written for the browsers the conversation draws in (Electron's Chromium, a
 * current browser). They hold no backtick and no `${`, so they read the same in this file as in
 * the frame.
 */

/** The style both documents share: the system's colours in either scheme, and nothing fetched. */
const STYLE = `
:root { color-scheme: light dark; --fg: light-dark(#1f2328, #e6edf3); --muted: light-dark(#59636e, #9198a1);
  --border: light-dark(#d1d9e0, #3d444d); --bg: light-dark(#ffffff, #0d1117); --soft: light-dark(#f6f8fa, #151b23);
  --add: light-dark(#dafbe1, #12261e); --add-fg: light-dark(#116329, #3fb950); --del: light-dark(#ffebe9, #25171c);
  --del-fg: light-dark(#a40e26, #f85149); --hunk: light-dark(#ddf4ff, #121d2f); }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: var(--bg); color: var(--fg); }
body { font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; overflow: auto; }
#app { padding: 10px 12px; }
h1 { font-size: 13px; font-weight: 600; margin: 0 0 2px; overflow-wrap: anywhere; }
.meta, .note { color: var(--muted); margin: 0 0 8px; overflow-wrap: anywhere; }
.error { color: var(--del-fg); white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
pre, .code { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
`;

/**
 * The bridge both documents share, which calls `show(result)` with each tool result its host
 * hands it. Answers every request of the host's with an empty result (it has nothing to clean up
 * or tell), and reports its height so its frame fits it.
 */
const bridge = (appName: string) => `
  var host = window.parent;
  var INIT = 'consola-app-initialize';
  var root = document.getElementById('app');
  function post(message) { host.postMessage(message, '*'); }
  function isObject(value) { return typeof value === 'object' && value !== null && !Array.isArray(value); }
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function textOf(result) {
    var parts = [];
    var content = Array.isArray(result.content) ? result.content : [];
    for (var i = 0; i < content.length; i++) {
      var block = content[i];
      if (isObject(block) && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    }
    return parts.join('\\n');
  }
  function reportSize() {
    var height = Math.ceil(root.getBoundingClientRect().height);
    post({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height: height } });
  }
  window.addEventListener('message', function (event) {
    if (event.source !== host) return;
    var message = event.data;
    if (!isObject(message) || message.jsonrpc !== '2.0') return;
    if (typeof message.method !== 'string') {
      if (message.id === INIT) post({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
      return;
    }
    if (message.id !== undefined) {
      post({ jsonrpc: '2.0', id: message.id, result: {} });
      return;
    }
    if (message.method === 'ui/notifications/tool-result') {
      show(isObject(message.params) ? message.params : {});
      reportSize();
    }
  });
  if (typeof ResizeObserver === 'function') new ResizeObserver(reportSize).observe(root);
  post({
    jsonrpc: '2.0',
    id: INIT,
    method: 'ui/initialize',
    params: {
      protocolVersion: '2026-01-26',
      appInfo: { name: '${appName}', version: '1.0.0' },
      appCapabilities: { availableDisplayModes: ['inline'] }
    }
  });
`;

const documentOf = (title: string, style: string, script: string): string =>
  `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}${style}</style>
</head>
<body>
<main id="app"><p class="note">Waiting for the tool's result…</p></main>
<script>
(function () {
  'use strict';
${script}
})();
</script>
</body>
</html>
`;

const CHANGES_STYLE = `
.summary { display: flex; flex-wrap: wrap; gap: 4px 12px; align-items: baseline; margin: 0 0 8px; }
.count-add { color: var(--add-fg); } .count-del { color: var(--del-fg); }
.file { border: 1px solid var(--border); border-radius: 6px; margin: 0 0 10px; overflow: hidden; }
.file-head { display: flex; gap: 8px; align-items: baseline; padding: 6px 10px; background: var(--soft);
  border-bottom: 1px solid var(--border); }
.file-head .path { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-weight: 600;
  overflow-wrap: anywhere; }
.file-head .tag { color: var(--muted); font-size: 12px; }
.lines { overflow-x: auto; }
.row { display: grid; grid-template-columns: 3.5em 3.5em max-content; min-width: 100%; width: max-content; }
.row .no { color: var(--muted); text-align: right; padding: 0 8px 0 0; user-select: none; }
.row .text { white-space: pre; padding: 0 10px 0 4px; }
.row.add { background: var(--add); } .row.add .text { color: var(--add-fg); }
.row.del { background: var(--del); } .row.del .text { color: var(--del-fg); }
.row.hunk { background: var(--hunk); color: var(--muted); }
.row.meta .text { color: var(--muted); font-style: italic; }
ul.untracked { margin: 0 0 8px; padding-left: 18px; }
ul.untracked li { font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
`;

const CHANGES_SCRIPT = `
  var MAX_LINES = 10000;
  var HEADER = /^(index |--- |\\+\\+\\+ |similarity index |dissimilarity index |old mode |new mode |copy from |copy to )/;
  function pathOfHeader(line) {
    var rest = line.slice('diff --git '.length);
    var cut = rest.lastIndexOf(' b/');
    if (rest.indexOf('a/') === 0 && cut > 0) return rest.slice(cut + 3);
    return rest;
  }
  function row(kind, oldNo, newNo, text) {
    var node = el('div', 'row code ' + kind);
    node.appendChild(el('span', 'no', oldNo === null ? '' : String(oldNo)));
    node.appendChild(el('span', 'no', newNo === null ? '' : String(newNo)));
    node.appendChild(el('span', 'text', text));
    return node;
  }
  function drawDiff(container, diff) {
    var lines = diff.split('\\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    var drawn = 0;
    var file = null;
    var path = null;
    var tag = null;
    var body = null;
    var oldNo = 0;
    var newNo = 0;
    var preamble = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (drawn >= MAX_LINES) {
        container.appendChild(el('p', 'note', (lines.length - i) + ' more lines are not drawn here; the tool\\u2019s text holds them.'));
        break;
      }
      if (line.indexOf('diff --git ') === 0) {
        file = el('section', 'file');
        var head = el('div', 'file-head');
        path = el('span', 'path', pathOfHeader(line));
        tag = el('span', 'tag');
        head.appendChild(path);
        head.appendChild(tag);
        file.appendChild(head);
        body = el('div', 'lines');
        file.appendChild(body);
        container.appendChild(file);
        continue;
      }
      if (file === null) {
        preamble.push(line);
        continue;
      }
      if (line.indexOf('+++ b/') === 0) { path.textContent = line.slice(6); continue; }
      if (line.indexOf('rename to ') === 0) { path.textContent = line.slice(10); tag.textContent = 'renamed'; continue; }
      if (line.indexOf('rename from ') === 0) continue;
      if (line.indexOf('new file mode') === 0) { tag.textContent = 'added'; continue; }
      if (line.indexOf('deleted file mode') === 0) { tag.textContent = 'deleted'; continue; }
      if (HEADER.test(line)) continue;
      if (line.indexOf('@@') === 0) {
        var numbers = /^@@ -(\\d+)(?:,\\d+)? \\+(\\d+)(?:,\\d+)? @@/.exec(line);
        oldNo = numbers ? Number(numbers[1]) : 0;
        newNo = numbers ? Number(numbers[2]) : 0;
        body.appendChild(row('hunk', null, null, line));
      } else if (line.charAt(0) === '+') {
        body.appendChild(row('add', null, newNo++, line.slice(1)));
      } else if (line.charAt(0) === '-') {
        body.appendChild(row('del', oldNo++, null, line.slice(1)));
      } else if (line.charAt(0) === ' ') {
        body.appendChild(row('ctx', oldNo++, newNo++, line.slice(1)));
      } else {
        body.appendChild(row('meta', null, null, line));
      }
      drawn++;
    }
    var text = preamble.join('\\n').trim();
    if (text !== '') container.insertBefore(el('p', 'meta', text), container.firstChild);
  }
  function show(result) {
    root.replaceChildren();
    if (result.isError === true) {
      root.appendChild(el('h1', '', 'The changes could not be read'));
      root.appendChild(el('p', 'error', textOf(result)));
      return;
    }
    var data = isObject(result.structuredContent) ? result.structuredContent : null;
    var diff = data !== null && typeof data.diff === 'string' ? data.diff : null;
    if (diff === null) {
      root.appendChild(el('h1', '', 'Changes'));
      drawDiff(root, textOf(result));
      return;
    }
    var files = Array.isArray(data.files) ? data.files : [];
    var untracked = Array.isArray(data.untracked) ? data.untracked : [];
    var added = 0;
    var removed = 0;
    for (var f = 0; f < files.length; f++) {
      if (isObject(files[f]) && typeof files[f].added === 'number') added += files[f].added;
      if (isObject(files[f]) && typeof files[f].removed === 'number') removed += files[f].removed;
    }
    root.appendChild(el('h1', '', 'Changes in this checkout'));
    var summary = el('p', 'summary meta');
    summary.appendChild(el('span', '', files.length + (files.length === 1 ? ' file changed' : ' files changed')));
    summary.appendChild(el('span', 'count-add', '+' + added));
    summary.appendChild(el('span', 'count-del', '\\u2212' + removed));
    if (typeof data.base === 'string') summary.appendChild(el('span', '', 'against ' + data.base));
    root.appendChild(summary);
    if (data.truncated === true) {
      root.appendChild(el('p', 'note', 'The diff was cut short to fit; it holds its first files.'));
    }
    if (untracked.length > 0) {
      root.appendChild(el('p', 'meta', untracked.length + (untracked.length === 1 ? ' untracked file:' : ' untracked files:')));
      var list = el('ul', 'untracked');
      for (var u = 0; u < untracked.length; u++) {
        if (typeof untracked[u] === 'string') list.appendChild(el('li', '', untracked[u]));
      }
      root.appendChild(list);
    }
    if (diff === '' && untracked.length === 0) {
      root.appendChild(el('p', 'note', 'No changes: the checkout matches its last commit.'));
      return;
    }
    drawDiff(root, diff);
  }
${bridge('consola-changes')}`;

const ARTIFACT_STYLE = `
.doc { margin: 0; padding: 10px 12px; border: 1px solid var(--border); border-radius: 6px; background: var(--soft);
  white-space: pre-wrap; overflow-wrap: anywhere; }
`;

const ARTIFACT_SCRIPT = `
  function sizeOf(bytes) {
    if (bytes < 1024) return bytes + (bytes === 1 ? ' byte' : ' bytes');
    return (bytes / 1024).toFixed(1) + ' KiB';
  }
  function show(result) {
    root.replaceChildren();
    if (result.isError === true) {
      root.appendChild(el('h1', '', 'The artifact was not written'));
      root.appendChild(el('p', 'error', textOf(result)));
      return;
    }
    var data = isObject(result.structuredContent) ? result.structuredContent : null;
    var name = data !== null && typeof data.name === 'string' ? data.name : null;
    var content = data !== null && typeof data.content === 'string' ? data.content : null;
    root.appendChild(el('h1', '', name === null ? 'Artifact' : name));
    if (data !== null && typeof data.bytes === 'number') {
      root.appendChild(el('p', 'meta', 'Written by the agent \\u00b7 ' + sizeOf(data.bytes)));
    }
    root.appendChild(el('pre', 'doc', content === null ? textOf(result) : content));
  }
${bridge('consola-artifact')}`;

/** The document `consola_show_changes` draws: the checkout's diff, file by file. */
export const CHANGES_APP_HTML = documentOf('Changes', CHANGES_STYLE, CHANGES_SCRIPT);

/** The document `consola_write_artifact` draws: the artifact's text, as text. */
export const ARTIFACT_APP_HTML = documentOf('Artifact', ARTIFACT_STYLE, ARTIFACT_SCRIPT);
