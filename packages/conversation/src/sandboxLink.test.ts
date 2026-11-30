import { describe, expect, it } from 'vite-plus/test';
import { claudeMcpToolName } from './mcpApp.ts';
import { CONSOLA_MCP_SERVER, SANDBOX_LINK_TOOL, sandboxLinkPortOf } from './sandboxLink.ts';

describe('sandboxLinkPortOf', () => {
  it("reads the port of the tool's row, as Claude and Codex name the tool", () => {
    const claude = claudeMcpToolName(CONSOLA_MCP_SERVER, SANDBOX_LINK_TOOL);
    expect(sandboxLinkPortOf({ toolName: claude, input: { port: 5173 } })).toBe(5173);
    expect(
      sandboxLinkPortOf({ toolName: `t3-code.${SANDBOX_LINK_TOOL}`, input: { port: 3000 } }),
    ).toBe(3000);
    expect(
      sandboxLinkPortOf({ toolName: `t3-code-direct.${SANDBOX_LINK_TOOL}`, input: { port: 80 } }),
    ).toBe(80);
  });

  it.each([
    ['another tool of the server', 'mcp__t3-code__consola_show_changes', { port: 80 }],
    ['the tool on another server', 'mcp__sprocket__consola_sandbox_link', { port: 80 }],
    ['no tool name', null, { port: 80 }],
    ['no input', 'mcp__t3-code__consola_sandbox_link', undefined],
    ['an input that is a list', 'mcp__t3-code__consola_sandbox_link', [80]],
    ['port 0', 'mcp__t3-code__consola_sandbox_link', { port: 0 }],
    ['a port past 65535', 'mcp__t3-code__consola_sandbox_link', { port: 65_536 }],
    ['a port as text', 'mcp__t3-code__consola_sandbox_link', { port: '80' }],
    ['a fractional port', 'mcp__t3-code__consola_sandbox_link', { port: 80.5 }],
  ])('reads no port from %s', (_name, toolName, input) => {
    expect(sandboxLinkPortOf({ toolName, input })).toBeNull();
  });
});
