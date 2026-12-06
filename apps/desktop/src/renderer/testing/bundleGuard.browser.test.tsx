/**
 * The browser tests' page is built by the renderer's own Vite config, so the
 * bundle guard (`tools/closed-source-sdks.mjs`) holds here as in the app's
 * build: no test can bring a closed-source agent SDK, a harness's Node side
 * or what runs the harnesses into the renderer. Asked of this very server's
 * plugins (`importRefusal`, `vitest.config.ts`).
 */
import { describe, expect, it } from 'vitest';
import { commands } from 'vitest/browser';

declare module 'vitest/browser' {
  interface BrowserCommands {
    importRefusal: (specifier: string) => Promise<string | null>;
  }
}

describe('the browser tests’ server', () => {
  it('refuses a closed-source agent SDK, by name or by a path into it', async () => {
    expect(await commands.importRefusal('@anthropic-ai/claude-agent-sdk')).toMatch(
      /imports @anthropic-ai\/claude-agent-sdk, a closed-source agent SDK/,
    );
    expect(await commands.importRefusal('@cursor/sdk')).toMatch(/a closed-source agent SDK/);
    expect(
      await commands.importRefusal('/work/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs'),
    ).toMatch(/reached .*claude-agent-sdk.*, a closed-source agent SDK/);
  });

  it('refuses a harness’s Node side and the hosts that run harnesses', async () => {
    expect(await commands.importRefusal('@consola/harness-claude/server')).toMatch(
      /a harness's Node side/,
    );
    expect(await commands.importRefusal('@consola/host')).toMatch(
      /a program that runs the harnesses/,
    );
  });

  it('lets through what the renderer is allowed', async () => {
    expect(await commands.importRefusal('react')).toBeNull();
    expect(await commands.importRefusal('@consola/conversation-ui')).toBeNull();
  });
});
