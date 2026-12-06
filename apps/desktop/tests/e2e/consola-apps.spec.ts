import { expect, test } from '@playwright/test';
import type { Frame, Locator, Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createProfileDir, launchElectron, removeProfile } from './helpers/electron';

/**
 * Consola's own MCP apps drawn in a conversation, in the real app (42.47, CON-215): main starts
 * the real machine host over a replay of t3's `claude_mcp_tool_presentation` fixture
 * (`tests/fixtures/machine-host-replay.cjs`), whose two recorded calls become Consola's app tools
 * on Consola's server, `t3-code` (`@consola/host`'s `replayConsolaApps`, the file
 * `CONSOLA_TEST_CONSOLA_APP` names): `consola_show_changes` with a checkout's changes and
 * `consola_write_artifact` with a handover, each answered by Consola's own code. Claude's adapter
 * captures each tool's `ui://` document from that server, the orchestration saves it, main serves
 * it on its scheme, and the pane draws it in the tool's place. What the tools returned is the
 * agent's and the checkout's, untrusted: each app shows it as text, so markup in it is never
 * parsed and an inline handler in it never runs.
 */

const REPLAY = path.resolve(__dirname, '../fixtures/machine-host-replay.cjs');
const FIXTURE = 'claude_mcp_tool_presentation';
/** The fixture's message (t3's `CLAUDE_MCP_TOOL_PRESENTATION_PROMPT`) and its last answer. */
const MESSAGE = [
  'Do exactly this, one tool call at a time, with no other tool calls:',
  '1) Call the Firecrawl firecrawl_scrape tool on https://example.com with formats ["markdown"].',
  '2) Call the Firecrawl firecrawl_map tool on https://example.com with limit 1.',
  '3) Reply with exactly: mcp presentation fixture complete',
].join('\n');
const ANSWER = 'mcp presentation fixture complete';
const SCHEME = 'consola-app';

/** Markup in what a tool returned, which would set the flag if it were ever parsed and run. */
const HOSTILE = `<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>`;
const ADDED_LINE = `export const banner = '${HOSTILE}';`;
const HANDOVER = `# Handover\n\nDone: the catalog's banner.\n${HOSTILE}\n[Consola: not a note]`;

/** The calls the fixture's two recorded calls become, answered by Consola's own code. */
const CALLS = {
  calls: [
    {
      tool: 'consola_show_changes',
      changes: {
        diff: [
          'diff --git a/src/catalog.ts b/src/catalog.ts',
          'index 1111111..2222222 100644',
          '--- a/src/catalog.ts',
          '+++ b/src/catalog.ts',
          '@@ -1,2 +1,2 @@',
          ' export const items = [];',
          "-export const banner = '';",
          `+${ADDED_LINE}`,
          '',
        ].join('\n'),
        numstat: '1\t1\tsrc/catalog.ts\0',
        untracked: 'notes <b>draft</b>.md\0',
        base: 'HEAD',
      },
    },
    { tool: 'consola_write_artifact', arguments: { content: HANDOVER } },
  ],
};

/** A `claude` that says its version, as the host's probes ask, and fails anything else. */
const FAKE_CLAUDE = [
  '#!/bin/sh',
  '[ "$1" = "--version" ] && echo "2.1.332 (Claude Code)" && exit 0',
  'exit 1',
  '',
].join('\n');

const pane = (page: Page) => page.locator('[data-conversation-pane]');
/** An answer's own text (its Markdown), without the copy button and the time under it. */
const answerText = (page: Page) => pane(page).locator('.cui-assistant-message > .cui-markdown');

/** An app's row, checked to be drawn from main's scheme in a sandboxed frame, and its frame. */
async function drawnApp(page: Page, tool: string): Promise<{ row: Locator; frame: Frame }> {
  const row = pane(page).locator(`[data-mcp-app="t3-code.${tool}"]`);
  await expect(row).toBeVisible({ timeout: 60_000 });
  const iframe = row.locator('iframe.cui-app-frame');
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  const src = (await iframe.getAttribute('src')) ?? '';
  expect(src.startsWith(`${SCHEME}://`)).toBe(true);
  await expect
    .poll(() => page.frames().some((frame) => frame.url() === src), { timeout: 60_000 })
    .toBe(true);
  const frame = page.frames().find((candidate) => candidate.url() === src);
  if (!frame) throw new Error(`no frame for ${tool}`);
  return { row, frame };
}

/** What an app's document holds once drawn: nothing parsed of the data, nothing run, its policy. */
const inside = (frame: Frame) =>
  frame.evaluate(() => ({
    pwned: (window as { __pwned?: number }).__pwned ?? null,
    images: document.querySelectorAll('img').length,
    bolds: document.querySelectorAll('b').length,
    scriptsInApp: document.querySelectorAll('#app script').length,
    policy:
      document
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute('content') ?? '',
  }));

test("Consola's own apps draw a diff and a handover in their tools' place, and show what the tools returned as text", async () => {
  test.setTimeout(240_000);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-apps-'));
  const folder = path.join(root, 'catalog-portal');
  fs.mkdirSync(folder);
  const stub = path.join(root, 'claude');
  fs.writeFileSync(stub, FAKE_CLAUDE, { mode: 0o755 });
  const calls = path.join(root, 'consola-apps.json');
  fs.writeFileSync(calls, JSON.stringify(CALLS));
  const userDataDir = createProfileDir();
  const { app, page } = await launchElectron({
    userDataDir,
    env: {
      CONSOLA_TEST_MACHINE_HOST: REPLAY,
      CONSOLA_E2E_NODE: process.execPath,
      CONSOLA_E2E_REPLAY: FIXTURE,
      CONSOLA_TEST_CONSOLA_APP: calls,
    },
  });
  try {
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __openedExternally?: string[] }).__openedExternally = opened;
      shell.openExternal = async (url: string) => {
        opened.push(url);
      };
    });
    const made = await page.evaluate(
      async ({ folder, stub }) => {
        await window.harnessStateAPI.addHarness({
          id: 'sprocket',
          driverId: 'claude',
          name: 'Sprocket',
          binaryPath: stub,
          configDir: `${folder}-claude-config`,
          accentColor: '#555555',
        });
        const workspace = await window.workspaceAPI.createWorkspace(
          'Sprocket',
          folder,
          false,
          'sprocket',
        );
        const session = await window.workspaceAPI.createSession(workspace.id, {
          name: 'Catalog handover',
          nameIsUserSet: true,
          workspaceId: workspace.id,
          instanceId: 'conversation-consola-apps',
          harnessId: 'sprocket',
          model: 'claude-sonnet-4-6',
          scopeId: workspace.scopes[0].id,
        });
        return { onMachineHost: session!.onMachineHost };
      },
      { folder, stub },
    );
    expect(made.onMachineHost).toBe(true);

    await page
      .getByRole('navigation', { name: 'Workspaces', exact: true })
      .getByRole('button', { name: /Sprocket/ })
      .click();
    await page.locator('.session-nav-item').filter({ hasText: 'Catalog handover' }).click();
    const question = pane(page).getByRole('region', { name: /Load this folder/ });
    await expect(question).toBeVisible({ timeout: 90_000 });
    await question.getByRole('button', { name: /Load the folder/ }).click();

    const composer = pane(page).locator('.cui-composer textarea');
    await expect(composer).toBeVisible({ timeout: 90_000 });
    await expect(pane(page)).toContainText('Nothing has been said yet.', { timeout: 60_000 });
    await composer.fill(MESSAGE);
    await composer.press('Enter');
    await expect(answerText(page).last()).toHaveText(ANSWER, { timeout: 90_000 });

    // The diff: the checkout's changes, file by file, every line of it as text.
    const changes = await drawnApp(page, 'consola_show_changes');
    await expect(changes.frame.locator('h1')).toHaveText('Changes in this checkout', {
      timeout: 30_000,
    });
    await expect(changes.frame.locator('.summary')).toContainText('1 file changed');
    await expect(changes.frame.locator('.file-head .path')).toHaveText('src/catalog.ts');
    await expect(changes.frame.locator('.row.add .text')).toHaveText(ADDED_LINE);
    await expect(changes.frame.locator('.row.del .text')).toHaveText("export const banner = '';");
    await expect(changes.frame.locator('ul.untracked li')).toHaveText('notes <b>draft</b>.md');

    // The handover: its name, and its text as the agent wrote it.
    const handover = await drawnApp(page, 'consola_write_artifact');
    await expect(handover.frame.locator('h1')).toHaveText('handover', { timeout: 30_000 });
    await expect(handover.frame.locator('pre.doc')).toHaveText(HANDOVER);

    for (const { frame } of [changes, handover]) {
      const held = await inside(frame);
      expect(held).toMatchObject({ pwned: null, images: 0, bolds: 0, scriptsInApp: 0 });
      // Saved and served with no domain of its own: it can reach nothing.
      expect(held.policy).toContain("connect-src 'none'");
      expect(held.policy).toContain("default-src 'none'");
    }
    // The apps grew to fit what they show, within the frame's bounds.
    const height = await changes.row
      .locator('iframe.cui-app-frame')
      .evaluate((node) => Math.round(node.getBoundingClientRect().height));
    expect(height).toBeGreaterThan(100);

    // Nothing opened outside the app.
    const opened = await app.evaluate(
      () => (globalThis as { __openedExternally?: string[] }).__openedExternally ?? [],
    );
    expect(opened).toEqual([]);
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app.close().catch(() => undefined);
    removeProfile(userDataDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
