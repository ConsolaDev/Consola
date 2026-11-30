import { assert, describe, it } from '@effect/vitest';

import { openCodeInstructions } from './instructions.ts';

describe('OpenCode instructions', () => {
  const instructions = (capabilities: ReadonlySet<string> | undefined) =>
    openCodeInstructions({
      mcpAvailable: true,
      mcpSession: capabilities === undefined ? {} : { capabilities },
      agentFeedback: 'auto',
      model: 'opencode/fixture',
      runtimePolicy: { cwd: '/workspace/catalog-portal' },
    });

  it("names t3's tools only to a session whose server serves them", () => {
    // Consola's apps alone: none of the orchestration's, `t3_background_wait` or `t3_feedback`.
    const appsOnly = instructions(new Set(['consola-apps']));
    for (const tool of ['delegate_task', 't3_background_wait', 't3_feedback']) {
      assert.notInclude(appsOnly, tool);
    }
    assert.include(appsOnly, 'OpenCode harness');
    // An agent run's server, and t3's own (which states no capabilities).
    for (const capabilities of [new Set(['orchestration', 'consola-apps']), undefined]) {
      const text = instructions(capabilities);
      for (const tool of ['delegate_task', 't3_background_wait', 't3_feedback']) {
        assert.include(text, tool);
      }
    }
  });

  it("names none of t3's tools when OpenCode could not add the server", () => {
    const text = openCodeInstructions({
      mcpAvailable: false,
      mcpSession: {},
      agentFeedback: 'auto',
      model: 'opencode/fixture',
      runtimePolicy: { cwd: null },
    });
    assert.notInclude(text, 'delegate_task');
    assert.notInclude(text, 't3_feedback');
  });
});
