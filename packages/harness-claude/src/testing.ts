// Claude's replay test kit, for tests only: a recorded Agent SDK transcript played back through
// Claude's adapter (`ClaudeReplayHarness`), and the recorder that makes one.
export * from "./server/ClaudeAdapterV2.testkit.ts";
// What the orchestration's tests name of Claude: the read-only MCP tools its adapter allows, so
// they take them from the test kit rather than the Node entry.
export { CLAUDE_READ_ONLY_T3_MCP_ALLOWED_TOOLS } from "./server/ClaudeAdapterV2.ts";
