import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { workspacePreparationTurnItemId } from '@consola/conversation/worktrees';
import { describe, expect, it } from 'vite-plus/test';

import { itemBase, ITEM_FIXTURES } from '../testing/items.ts';
import { itemSummary } from './announce.ts';

describe('itemSummary', () => {
  it("says the host's worktree preparation as its line does, never as a command", () => {
    const base = itemBase('workspace-preparation', 1, 'running');
    const preparation: OrchestrationV2TurnItem = {
      ...base,
      id: workspacePreparationTurnItemId(base.runId),
      type: 'command_execution',
      title: 'Preparing workspace',
      input: 'Preparing workspace',
    };
    expect(itemSummary(preparation)).toBe('Setting up a worktree');
    expect(itemSummary({ ...preparation, status: 'completed', title: 'Workspace ready' })).toBe(
      'Set up a worktree',
    );
    expect(itemSummary(ITEM_FIXTURES.command_execution)).toBe('A command ran');
    // An agent's command in the same words is a command.
    expect(itemSummary({ ...preparation, id: ITEM_FIXTURES.command_execution.id })).toBe(
      'A command ran: Preparing workspace',
    );
  });
});
