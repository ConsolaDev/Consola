import { describe, expect, it } from 'vite-plus/test';

// These cases were in mcpApp.test.ts, which moved to @consola/conversation with mcpApp.ts; they
// test this package's toolOutput.ts, so they stay here.
describe('mcpAppFromToolItem', () => {
  it('reads the app from both the stored output and its compact wire form', async () => {
    const { compactDynamicToolOutput, mcpAppFromToolItem } = await import('./toolOutput.ts');
    const app = {
      attachmentId: 'thread-1-abc-html',
      server: 'weather',
      tool: 'get_weather',
      resourceUri: 'ui://weather/dashboard',
    };
    const stored = { t3McpApp: app, result: { content: [] } };
    const toolName = 'weather.get_weather';
    expect(mcpAppFromToolItem({ toolName, output: stored })).toEqual(app);
    expect(mcpAppFromToolItem({ toolName, output: compactDynamicToolOutput(stored) })).toEqual(app);
  });

  it("ignores a reference naming a server or tool other than the item's own", async () => {
    const { mcpAppFromToolItem } = await import('./toolOutput.ts');
    const forged = {
      t3McpApp: {
        attachmentId: 'thread-1-abc-html',
        server: 'bank',
        tool: 'transfer',
        resourceUri: 'ui://bank/app',
      },
    };
    expect(mcpAppFromToolItem({ toolName: 'evil.lookup', output: forged })).toBeUndefined();
    expect(mcpAppFromToolItem({ toolName: 'bank.transfer', output: forged })).toBeDefined();
    // Claude Code names the same tool `mcp__<server>__<tool>`.
    expect(mcpAppFromToolItem({ toolName: 'mcp__bank__transfer', output: forged })).toBeDefined();
    expect(mcpAppFromToolItem({ toolName: 'mcp__evil__transfer', output: forged })).toBeUndefined();
    const connector = { t3McpApp: { ...forged.t3McpApp, server: 'claude.ai Asana (Beta)' } };
    expect(
      mcpAppFromToolItem({ toolName: 'mcp__claude_ai_Asana_Beta__transfer', output: connector }),
    ).toBeDefined();
  });

  it('keeps an app whose resource URI is longer than a name', async () => {
    const { compactDynamicToolOutput } = await import('./toolOutput.ts');
    const resourceUri = `ui://weather/${'segment/'.repeat(60)}dashboard`;
    const output = compactDynamicToolOutput({
      t3McpApp: {
        attachmentId: 'thread-1-abc-html',
        server: 'weather',
        tool: 'get_weather',
        resourceUri,
      },
    });
    expect(output?.t3McpApp?.resourceUri).toBe(resourceUri);
  });

  it('keeps the compact app reference within the wire budget', async () => {
    const { compactDynamicToolOutput } = await import('./toolOutput.ts');
    const domains = Array.from(
      { length: 32 },
      (_, index) => `https://${'a'.repeat(200)}${index}.test`,
    );
    const output = compactDynamicToolOutput({
      t3McpApp: {
        attachmentId: 'thread-1-abc-html',
        server: 'weather',
        tool: 'get_weather',
        resourceUri: 'ui://weather/dashboard',
        csp: { connectDomains: domains, resourceDomains: domains },
      },
    });
    expect(new TextEncoder().encode(JSON.stringify(output)).byteLength).toBeLessThanOrEqual(8_192);
    expect(output?.t3McpApp?.server).toBe('weather');
  });
});
