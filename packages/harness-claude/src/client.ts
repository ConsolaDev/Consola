// Claude's browser side: what a view reads of Claude, with no Node module, no SDK and nothing of
// `server/`. Its label, model families and settings form (t3's entry in `client-runtime`'s
// `providerClients`, which has no icon there), and the words of Claude's resume compaction
// question, which the adapter asks and a view recognises.
import { ClaudeSettings } from '@consola/harness-core';
import { defineProviderClient } from '@consola/harness-core/client';
import { ProviderDriverKind } from '@consola/conversation';

export const claudeClient = defineProviderClient({
  driverKind: ProviderDriverKind.make('claudeAgent'),
  label: 'Claude',
  modelFamilies: ['Claude '],
  acpRegistryAgentIds: ['claude-acp'],
  settingsSchema: ClaudeSettings,
});

export {
  CLAUDE_RESUME_COMPACTION_COMPACT_ANSWER,
  CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
  claudeResumeCompactionAge,
  formatClaudeResumeCompactionQuestion,
  isClaudeResumeCompactionQuestion,
} from './claudeCompaction.ts';
export { COMPACTION_SUGGESTION_MIN_TOKENS } from '@consola/conversation';
