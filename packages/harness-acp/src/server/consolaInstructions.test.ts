import { describe, expect, it } from 'vite-plus/test';

import { consolaAcpPromptWithInstructions } from '@consola/harness-core/server/orchestrationInstructions';

import { acpConsolaInstructionState } from './consolaInstructions.ts';

describe('ACP instructions', () => {
  const prompt = (capabilities: ReadonlySet<string> | undefined) =>
    consolaAcpPromptWithInstructions({
      prompt: 'Show me the changes.',
      state: acpConsolaInstructionState({
        interactionMode: 'default',
        mcpSession: capabilities === undefined ? {} : { capabilities },
        toolExposure: 'deferred-proxy',
      }),
    });

  it("names t3's tools only to a session whose server serves them", () => {
    // Consola's apps alone: none of the orchestration's or the deferred proxy's tools.
    const appsOnly = prompt(new Set(['consola-apps']));
    expect(appsOnly).not.toContain('delegate_task');
    expect(appsOnly).not.toContain('orchestrator_capabilities');
    expect(appsOnly).toContain('Show me the changes.');
    // An agent run's server, and t3's own (which states no capabilities).
    expect(prompt(new Set(['orchestration', 'consola-apps']))).toContain('delegate_task');
    expect(prompt(undefined)).toContain('delegate_task');
  });

  it('says nothing of a server the session does not have', () => {
    expect(
      acpConsolaInstructionState({
        interactionMode: 'plan',
        mcpSession: undefined,
        toolExposure: undefined,
      }),
    ).toEqual({ interactionMode: 'plan', hasConsolaMcp: false, hasDeviceTools: false });
  });
});
