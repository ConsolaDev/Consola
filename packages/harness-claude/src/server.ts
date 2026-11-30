// Claude's Node side: the driver a host registers, the adapter it creates, and the pieces of
// Claude the server's own code and the host's tests read (its usage limits and reset credits, its
// manifest check, its environment).
export { ClaudeDriver, type ClaudeDriverEnv } from './server/ClaudeDriver.ts';
export * as ClaudeAdapterV2 from './server/ClaudeAdapterV2.ts';
export {
  CLAUDE_PROVIDER,
  CLAUDE_QUERY_ENDED_BEFORE_TURN_DETAIL,
  createClaudeAdapterV2,
  type ClaudeAdapterV2DriverEnv,
} from './server/ClaudeAdapterV2.ts';
export { makeClaudeEnvironment } from './server/ClaudeHome.ts';
export {
  CLAUDE_FOLDER_FILES,
  readClaudeFolderFiles,
  readClaudeFolderTrust,
  type ClaudeFolderTrust,
} from './server/ClaudeFolderTrust.ts';
export {
  claudeLaunchArgPathsInFolder,
  type ClaudeLaunchArgPath,
} from './server/ClaudeLaunchArgPaths.ts';
export * as ClaudeResetCredits from './server/claudeResetCredits.ts';
export { hasValidClaudeManifestAdapters } from './server/ClaudeModelManifest.ts';
export { claudeUsageResponseToLimits, windowLimitsModel } from './server/claudeUsageLimits.ts';
export { claudeRefusedBeforePrompt } from './server/turnFailures.ts';
