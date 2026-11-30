import { describe, expect, it } from 'vite-plus/test';

import {
  CONSOLA_MCP_TOOL_NAMES,
  resolveConsolaMcpSummaryAction,
  resolveConsolaMcpToolDefinition,
  resolveConsolaMcpToolPresentation,
} from './consolaMcpToolPresentation.ts';

describe('resolveConsolaMcpToolPresentation', () => {
  it('recognizes every Consola tool across provider prefixes and completion suffixes', () => {
    for (const tool of CONSOLA_MCP_TOOL_NAMES) {
      const presentation = resolveConsolaMcpToolPresentation(tool);
      for (const prefix of [
        'mcp__t3-code__',
        'mcp__t3_code__',
        'mcp__t3code__',
        'T3-code.',
        't3code.',
        't3-code-direct.',
        'mcp__t3_code_direct__',
        't3_code/',
        't3code:',
        'mcp_t3-code_',
        'T3 Code ',
        't3-code · ',
      ]) {
        expect(resolveConsolaMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveConsolaMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });

  it("matches OpenCode 2's per-thread server names, whose thread ids hold underscores", () => {
    expect(
      resolveConsolaMcpToolPresentation('t3-code-thread_opencode2-adapter_delegate_task')
        ?.displayName,
    ).toBe('Delegate a child task');
    expect(
      resolveConsolaMcpToolPresentation('t3-code-thread_opencode2-adapter_not_a_tool'),
    ).toBeNull();
  });
});

describe('resolveConsolaMcpToolDefinition', () => {
  it('labels an action tool call as the action it ran', () => {
    expect(
      resolveConsolaMcpToolDefinition('mcp__t3-code__preview_act', { action: 'type' })?.labels,
    ).toEqual(resolveConsolaMcpToolDefinition('preview_type')?.labels);
    expect(
      resolveConsolaMcpToolDefinition('t3_thread_transfer', { action: 'fork' })?.displayName,
    ).toBe(resolveConsolaMcpToolDefinition('t3_thread_fork')?.displayName);
    expect(resolveConsolaMcpToolDefinition('preview_act', { action: 'unknown' })?.labels[2]).toBe(
      'Used',
    );
  });
});

describe('resolveConsolaMcpSummaryAction', () => {
  it('summarizes an action tool by the action each call ran', () => {
    expect(resolveConsolaMcpSummaryAction('mcp__t3-code__t3_queue', { action: 'list' })).toBe(
      'queue-list',
    );
    expect(resolveConsolaMcpSummaryAction('t3_queue', { action: 'edit' })).toBe('queue-edit');
    expect(resolveConsolaMcpSummaryAction('t3_thread_transfer', { action: 'status' })).toBe(
      'thread-transfers',
    );
    expect(resolveConsolaMcpSummaryAction('t3_thread_configure', {})).toBe('thread-configuration');
    expect(resolveConsolaMcpSummaryAction('schedule_task', { scheduledTaskId: 'task-1' })).toBe(
      'schedule-update',
    );
    expect(resolveConsolaMcpSummaryAction('delegate_task', { task: 'x' })).toBe('delegate');
  });
});
