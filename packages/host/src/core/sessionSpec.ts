import type { ModelSelection } from '@consola/conversation';

/** What one session is: a Consola session on one harness, in one folder. */
export type SessionSpec = {
  sessionId: string;
  harness: 'claude' | 'codex' | 'antigravity' | 'opencode' | 'pi' | 'acp';
  cwd: string;
  modelSelection?: ModelSelection;
};
