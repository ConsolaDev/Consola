type ClaudeAgentSdkModule = typeof import('@anthropic-ai/claude-agent-sdk');

let sdkPromise: Promise<ClaudeAgentSdkModule> | undefined;

/**
 * Loads `@anthropic-ai/claude-agent-sdk` on first use and caches the module namespace.
 * Deferring evaluation avoids parsing and initializing the SDK (and its Zod schemas)
 * during host startup when no Claude operation has run yet.
 */
export function loadClaudeAgentSdk(): Promise<ClaudeAgentSdkModule> {
  if (sdkPromise === undefined) {
    sdkPromise = import('@anthropic-ai/claude-agent-sdk').catch((error: unknown) => {
      sdkPromise = undefined;
      throw error;
    });
  }
  return sdkPromise;
}
