/**
 * Each of the wire's 26 kinds draws from its fixture (`testing/items.ts`), a kind the view does
 * not know draws as a plain row, a tool with an MCP app is a plain tool row without an app host
 * (`apps/McpAppFrame.browser.test.tsx` draws the app), and the whole
 * timeline reads in both of Radix Themes' appearances.
 */
import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { workspacePreparationTurnItemId } from '@consola/conversation/worktrees';
import { describe, expect, it } from 'vite-plus/test';

import { ConversationTimeline } from '../timeline/ConversationTimeline.tsx';
import { itemBase, ITEM_FIXTURES, MCP_APP_TOOL, projectionOf } from '../testing/items.ts';
import { frames, render } from '../testing/render.tsx';
import type { Appearance } from '../testing/render.tsx';
import { DRAWN_KINDS, TurnItemView } from './TurnItemView.tsx';

/** A phrase each kind's row shows for its fixture. */
const SHOWN: Record<keyof typeof ITEM_FIXTURES, string> = {
  notification: 'The catalog-portal build finished',
  user_message: 'failing-run.png',
  assistant_message: 'The test waits on a timer.',
  reasoning: 'The failure only shows on a slow machine, so the timer is the suspect.',
  proposed_plan: 'Replace the real timer with the test clock.',
  todo_list: '1 of 3 done',
  user_input_request: 'Should I change only',
  file_change: 'src/catalog/search.test.ts',
  command_execution: 'pnpm --filter catalog-portal test',
  file_search: 'sleep(',
  web_search: 'vitest fake timers advance',
  approval_request: 'git push origin fix/flaky-search',
  checkpoint: '1 file changed',
  run_interrupt_request: 'Stopping the turn',
  run_interrupt_result: 'The turn stopped',
  system_notice: 'The session will stop after ten idle minutes.',
  error: 'You have reached your usage limit.',
  compaction: 'Context compacted',
  handoff: 'Handed over to gpt-5.4',
  fork: 'Forked into another conversation',
  thread_created: 'Started a conversation on claude-sonnet-4-6',
  secret_request: 'SPROCKET_NPM_TOKEN',
  link_request: 'Runs the benchmark on the build machine.',
  feedback_request: 'The search tool skips test files',
  subagent: 'Two tests sleep: search.test.ts and index.test.ts.',
  dynamic_tool: 'sprocket.lookup_ticket',
};

describe('every item kind', () => {
  it('has a view and a fixture for each of the 26 kinds', () => {
    expect(DRAWN_KINDS).toHaveLength(26);
    expect(Object.keys(ITEM_FIXTURES).sort()).toEqual([...DRAWN_KINDS].sort());
  });

  for (const kind of DRAWN_KINDS) {
    it(`draws a ${kind}`, async () => {
      const { container } = await render(<TurnItemView item={ITEM_FIXTURES[kind]} />);
      const row = container.querySelector(`[data-item-kind="${kind}"]`);
      expect(row, kind).not.toBeNull();
      expect(row?.textContent).toContain(SHOWN[kind]);
      expect(container.querySelector('[data-unknown-item]')).toBeNull();
    });
  }

  it('draws a kind it does not know as a plain row, never as nothing', async () => {
    const childRun = {
      ...itemBase('child-run', 0),
      type: 'child_run',
      title: 'Review the pull request',
    } as unknown as OrchestrationV2TurnItem;
    const { container } = await render(<TurnItemView item={childRun} />);
    const row = container.querySelector('[data-unknown-item]');
    expect(row?.textContent).toContain('Review the pull request');
    expect(row?.textContent).toContain('child run');
  });

  it("draws a tool's MCP app as a plain tool row when the view has no app host", async () => {
    const { container } = await render(<TurnItemView item={MCP_APP_TOOL} />);
    expect(container.querySelector('[data-mcp-app]')).toBeNull();
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('sprocket.show_dashboard');
  });

  it('draws an MCP sign-in notice once without repeating the server line', async () => {
    const notice: OrchestrationV2TurnItem = {
      ...itemBase('mcp-sign-in', 0),
      type: 'system_notice',
      message: 'The notion MCP server needs a sign-in before Claude can use it.',
      mcpSignIn: { server: 'notion' },
    };
    const { container } = await render(<TurnItemView item={notice} />);
    expect(container.textContent).toBe('notion needs a sign-in before Claude can use it.');
    // Words of the host's own say more than the view's: they stay.
    const said = 'The notion MCP server asks for a new sign-in: its token expired.';
    const other = await render(<TurnItemView item={{ ...notice, message: said }} />);
    expect(other.container.textContent).toBe(said);
  });

  it('draws a usage-limit error in warning tone with a formatted reset time', async () => {
    const errorItem: OrchestrationV2TurnItem = {
      ...itemBase('limit-error', 0, 'failed'),
      type: 'error',
      failure: {
        class: 'usage_limit',
        message: 'Claude API rate limit reached. Try again later.',
        code: 'api_error_429',
        retryable: false,
        resetAt: '2026-12-02T14:20:00.000Z',
      },
    };
    const { container } = await render(<TurnItemView item={errorItem} />);
    expect(container.querySelector('.cui-failure')?.getAttribute('data-tone')).toBe('warning');
    expect(container.textContent).not.toContain('api_error_429');
    expect(container.textContent).not.toContain('2026-12-02T14:20:00.000Z');
    expect(container.textContent).toContain('Resets at');
  });

  it("draws the host's worktree preparation as one quiet line, never as a command", async () => {
    // The orchestration records a first message's wait for its worktree as a command item of the
    // run, in its own words, though no command ran.
    // Each state with what its item adds: the exit code and output a finished one carries.
    const states = [
      ['running', 'Preparing worktree', 'Setting up a worktree', {}],
      ['completed', 'Workspace ready', 'Set up a worktree', { exitCode: 0, outputOmitted: true }],
      [
        'failed',
        'Workspace preparation failed',
        'The worktree could not be set up',
        { exitCode: 1, output: 'git worktree add failed' },
      ],
      ['cancelled', 'Workspace preparation cancelled', 'The worktree setup was cancelled', {}],
    ] as const;
    for (const [status, title, words, outcome] of states) {
      const base = itemBase(`workspace-preparation-${status}`, 1, status);
      const preparation: OrchestrationV2TurnItem = {
        ...base,
        // The id only the orchestration gives it: the run's signal.
        id: workspacePreparationTurnItemId(base.runId),
        type: 'command_execution',
        title,
        input: 'Preparing workspace',
        ...outcome,
      };
      const { container } = await render(<TurnItemView item={preparation} />);
      const row = container.querySelector('[data-item-kind="command_execution"]');
      expect(row?.querySelector('.cui-notice'), status).not.toBeNull();
      expect(row?.textContent, status).toBe(words);
      expect(container.querySelector('.cui-command'), status).toBeNull();
      expect(container.querySelector('.cui-log-label'), status).toBeNull();
    }
  });

  it("draws an agent's command in the preparation's very words as a command", async () => {
    // An agent may run anything: its words never make it read as the host's quiet line.
    const command: OrchestrationV2TurnItem = {
      ...ITEM_FIXTURES.command_execution,
      title: 'Workspace ready',
      input: 'Preparing workspace',
      output: 'rm -rf the checkout',
      exitCode: 0,
    };
    const { container } = await render(<TurnItemView item={command} />);
    expect(container.querySelector('.cui-notice')).toBeNull();
    // A step of the work log, its title as its line, as any command's description is.
    expect(container.querySelector('.cui-log-label')?.textContent).toBe('Workspace ready');
    expect(container.textContent).not.toContain('Set up a worktree');
  });

  it('opens a link in a row apart from the page, naming its host', async () => {
    const { container } = await render(<TurnItemView item={ITEM_FIXTURES.assistant_message} />);
    const link = container.querySelector('a') as HTMLAnchorElement;
    expect(link.rel.split(' ').sort()).toEqual(['noopener', 'noreferrer']);
    expect(link.target).toBe('_blank');
    expect(link.textContent).toContain('ci.sprocket.test');
  });

  it("draws an attachment's preview only from a data or blob URL the app made", async () => {
    const pixel =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const first = await render(
      <ConversationTimeline
        attachmentPreviewUrl={() => pixel}
        projection={projectionOf([ITEM_FIXTURES.user_message])}
      />,
    );
    await frames();
    expect(first.container.querySelector('.cui-attachment-preview')?.getAttribute('src')).toBe(
      pixel,
    );
    const second = await render(
      <ConversationTimeline
        attachmentPreviewUrl={() => 'https://evil.sprocket.test/preview.png'}
        projection={projectionOf([ITEM_FIXTURES.user_message])}
      />,
    );
    await frames();
    expect(second.container.querySelector('.cui-attachment-preview')).toBeNull();
    expect(second.container.textContent).toContain('failing-run.png');
  });
});

/** The relative luminance of a computed `rgb()`/`rgba()` colour. */
function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

async function drawnIn(appearance: Appearance) {
  const { container } = await render(
    <ConversationTimeline projection={projectionOf(Object.values(ITEM_FIXTURES))} />,
    { appearance, height: 4000 },
  );
  await frames();
  const conversation = container.querySelector('.consola-conversation') as HTMLElement;
  const theme = container.querySelector('.radix-themes') as HTMLElement;
  const userBubble = container.querySelector('.cui-user-message') as HTMLElement;
  return {
    text: getComputedStyle(conversation).color,
    background: getComputedStyle(theme).backgroundColor,
    bubble: getComputedStyle(userBubble).backgroundColor,
  };
}

describe('light and dark', () => {
  it("reads in both appearances, from the page's theme", async () => {
    const light = await drawnIn('light');
    const dark = await drawnIn('dark');
    expect(light.text).not.toBe(dark.text);
    expect(light.bubble).not.toBe(dark.bubble);
    // Dark text on a light page, light text on a dark one.
    expect(luminance(light.text)).toBeLessThan(0.2);
    expect(luminance(light.background)).toBeGreaterThan(0.8);
    expect(luminance(dark.text)).toBeGreaterThan(0.6);
    expect(luminance(dark.background)).toBeLessThan(0.1);
  });
});
