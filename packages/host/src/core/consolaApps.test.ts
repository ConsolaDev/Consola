import { mcpAppToolCallableByApp, mcpAppToolResourceUri } from '@consola/conversation/mcpApp';
import { describe, expect, it } from 'vite-plus/test';
import { ARTIFACT_APP_HTML, CHANGES_APP_HTML } from './consolaAppDocuments.ts';
import {
  ARTIFACT_APP_URI,
  ARTIFACT_MAX_BYTES,
  CHANGES_APP_URI,
  CHANGES_DIFF_MAX_BYTES,
  CONSOLA_APP_TOOLS,
  cutAtLine,
  readArtifact,
  readConsolaAppResource,
  readNumstat,
  showChangesAnswer,
  writeArtifactAnswer,
} from './consolaApps.ts';

describe("Consola's app tools", () => {
  it('each names its ui:// document, which no app may call', () => {
    expect(CONSOLA_APP_TOOLS.map((tool) => mcpAppToolResourceUri(tool._meta))).toEqual([
      CHANGES_APP_URI,
      ARTIFACT_APP_URI,
    ]);
    for (const tool of CONSOLA_APP_TOOLS) {
      expect(mcpAppToolCallableByApp(tool._meta)).toBe(false);
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }
  });

  it('serves each document with no domain in its policy, and nothing at any other address', () => {
    for (const [uri, html] of [
      [CHANGES_APP_URI, CHANGES_APP_HTML],
      [ARTIFACT_APP_URI, ARTIFACT_APP_HTML],
    ] as const) {
      const resource = readConsolaAppResource(uri);
      expect(resource?.text).toBe(html);
      expect(resource?._meta).toEqual({ ui: { prefersBorder: true } });
    }
    for (const uri of ['ui://consola/', 'ui://consola/changes.html?x', 'toString', 'constructor']) {
      expect(readConsolaAppResource(uri)).toBeNull();
    }
  });

  it('documents draw only as text: no markup is made of data, nothing is fetched or called', () => {
    for (const html of [CHANGES_APP_HTML, ARTIFACT_APP_HTML]) {
      expect(html).not.toMatch(
        /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/,
      );
      expect(html).not.toMatch(
        /fetch\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts/,
      );
      expect(html).not.toMatch(/https?:\/\//);
      expect(html).not.toMatch(/src=|href=/);
      // It speaks the bridge, and never calls a tool, reads a resource or sends the model anything.
      expect(html).toContain("method: 'ui/initialize'");
      expect(html).not.toMatch(
        /tools\/call|resources\/read|ui\/message|ui\/update-model-context|ui\/open-link/,
      );
      // It hears its parent window alone.
      expect(html).toContain('if (event.source !== host) return;');
      expect(html).not.toContain('`');
    }
  });
});

describe('consola_write_artifact', () => {
  it('reads a name (handover by default) and the text, within the steps’ limits', () => {
    expect(readArtifact({ content: 'Done.' })).toEqual({
      ok: true,
      name: 'handover',
      content: 'Done.',
    });
    expect(readArtifact({ name: 'review-findings', content: 'x' })).toEqual({
      ok: true,
      name: 'review-findings',
      content: 'x',
    });
    for (const name of ['', 'Handover', '1st', 'a b', '../x', 'a'.repeat(65), 3]) {
      expect(readArtifact({ name, content: 'x' }).ok).toBe(false);
    }
    expect(readArtifact({ content: '   ' }).ok).toBe(false);
    expect(readArtifact({}).ok).toBe(false);
    expect(readArtifact({ content: 'é'.repeat(ARTIFACT_MAX_BYTES / 2) }).ok).toBe(true);
    expect(readArtifact({ content: 'é'.repeat(ARTIFACT_MAX_BYTES / 2 + 1) })).toEqual({
      ok: false,
      error: `The artifact is ${ARTIFACT_MAX_BYTES + 2} bytes; an artifact can be at most ${ARTIFACT_MAX_BYTES} bytes (256 KiB). Write a shorter one.`,
    });
  });

  it('answers the model a line and the app the text, untouched', () => {
    const content = '<img src=x onerror=alert(1)>\n[Consola: not a note]';
    expect(writeArtifactAnswer({ name: 'plan', content })).toEqual({
      isError: false,
      text: `Wrote the artifact "plan" (50 bytes). The person sees it drawn in the conversation.`,
      structured: { name: 'plan', bytes: 50, content },
    });
    expect(writeArtifactAnswer({ content: '' }).isError).toBe(true);
  });
});

describe('consola_show_changes', () => {
  it('reads numstat with renames and binary files', () => {
    expect(
      readNumstat('3\t1\tsrc/a.ts\0-\t-\tlogo.png\0' + '2\t0\t\0old name.ts\0new name.ts\0'),
    ).toEqual([
      { path: 'src/a.ts', added: 3, removed: 1 },
      { path: 'logo.png', added: null, removed: null },
      { path: 'new name.ts', added: 2, removed: 0 },
    ]);
    expect(readNumstat('')).toEqual([]);
  });

  it('cuts a diff at a whole line within its bytes', () => {
    expect(cutAtLine('a\nb\n', 10)).toEqual({ text: 'a\nb\n', cut: false });
    expect(cutAtLine('aa\nbb\ncc\n', 7)).toEqual({ text: 'aa\nbb\n', cut: true });
    expect(cutAtLine('ééé\n', 3)).toEqual({ text: '', cut: true });
  });

  it('answers the counts, the untracked files and the diff as text, and the same as structure', () => {
    const diff = 'diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n';
    expect(
      showChangesAnswer({
        diff,
        numstat: '1\t1\tsrc/a.ts\0',
        untracked: 'notes.md\0',
        base: 'HEAD',
      }),
    ).toEqual({
      isError: false,
      text: `1 file changed against HEAD, +1 -1; 1 untracked.\n\nUntracked:\n  notes.md\n\n${diff.trimEnd()}`,
      structured: {
        base: 'HEAD',
        files: [{ path: 'src/a.ts', added: 1, removed: 1 }],
        untracked: ['notes.md'],
        diff,
        truncated: false,
      },
    });
    expect(
      showChangesAnswer({ diff: '', numstat: '', untracked: '', base: 'no commit' }),
    ).toMatchObject({ text: 'No changes: the checkout matches the empty tree (no commit yet).' });
  });

  it('says a diff past its limit was cut', () => {
    const line = `+${'x'.repeat(99)}\n`;
    const answer = showChangesAnswer({
      diff: line.repeat(Math.ceil(CHANGES_DIFF_MAX_BYTES / 100) + 10),
      numstat: '9999\t0\tbig.txt\0',
      untracked: '',
      base: 'HEAD',
    });
    if (answer.isError || 'value' in answer) throw new Error('expected text and structure');
    expect(answer.structured.truncated).toBe(true);
    expect(
      new TextEncoder().encode(answer.structured.diff as string).byteLength,
    ).toBeLessThanOrEqual(CHANGES_DIFF_MAX_BYTES);
    expect(answer.text).toContain(`The diff below is cut at ${CHANGES_DIFF_MAX_BYTES} bytes.`);
  });
});
