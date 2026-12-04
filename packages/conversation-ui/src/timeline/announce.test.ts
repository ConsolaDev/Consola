import type { OrchestrationV2TurnItem } from '@consola/conversation';
import { describe, expect, it } from 'vite-plus/test';

import { itemBase, ITEM_FIXTURES } from '../testing/items.ts';
import { itemSummary } from './announce.ts';

describe('itemSummary', () => {
  it("says the host's worktree preparation as its line does, never as a command", () => {
    const preparation: OrchestrationV2TurnItem = {
      ...itemBase('workspace-preparation', 1, 'running'),
      type: 'command_execution',
      title: 'Preparing workspace',
      input: 'Preparing workspace',
    };
    expect(itemSummary(preparation)).toBe('Setting up a worktree');
    expect(itemSummary({ ...preparation, status: 'completed', title: 'Workspace ready' })).toBe(
      'Set up a worktree',
    );
    expect(itemSummary(ITEM_FIXTURES.command_execution)).toBe('A command ran');
  });
});
