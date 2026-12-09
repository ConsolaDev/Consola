import type {
  CleanupHistoryEntry,
  CleanupPreview,
  CleanupPreviewRequest,
  CleanupReport,
  SessionDeleteOutcome,
  WorktreeCleanupRules,
} from '../../shared/worktreeCleanup';
import type { AppUpdateAPI } from '../../shared/appUpdates';
import type { BrowserAPI, BrowserAppearance, LinkTarget } from '../../shared/browser';
import type { BrowserViewport } from '../../shared/browserViewport';
import type { BrowserProfile } from '../../shared/browserProfiles';
import type { OpenInAPI } from '../../shared/openIn';
import type { ConversationAPI } from '../../shared/machineConversation';
import type { Labs } from '../../shared/labs';
import type { AttentionChange, AttentionState } from '../../shared/attention';
import type {
  BatchResult,
  Preferences,
  SettleBatchResult,
  SettleMemento,
  SettleResult,
  SnoozeBatchResult,
} from '../../shared/preferences';
import type { SnoozePresetSetting, SnoozeWhen } from '../../shared/snooze';
import type { ResumeAtResetAnswer, UsageLimitsState } from '../../shared/usageLimits';
import type { CheckoutInfo } from '../../shared/sessionCheckout';
import type { BranchFacts } from '../../shared/branchFacts';
export interface FolderInfo {
  path: string;
  name: string;
  isGitRepo: boolean;
}

export interface DialogAPI {
  selectFolders: () => Promise<FolderInfo[]>;
  selectFolder: () => Promise<FolderInfo | null>;
}

export interface FileAPI {
  readFile: (filePath: string) => Promise<string>;
  listDirectory: (
    dirPath: string,
  ) => Promise<Array<{ name: string; path: string; isDirectory: boolean }>>;
}

export type GitFileStatus = 'staged' | 'modified' | 'untracked' | 'deleted';

export interface GitStatusResult {
  files: Array<{ path: string; status: GitFileStatus }>;
  stats: { modifiedCount: number; addedLines: number; removedLines: number };
  isGitRepo: boolean;
  branch: string | null;
}

export interface GitDiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: Array<{
    type: 'context' | 'add' | 'remove';
    content: string;
    oldLineNumber?: number;
    newLineNumber?: number;
  }>;
}

export interface GitDiffResult {
  filePath: string;
  staged: boolean;
  oldContent: string;
  newContent: string;
  hunks: GitDiffHunk[];
  isBinary: boolean;
  isNew: boolean;
  isDeleted: boolean;
}

export interface AttentionAPI {
  getSnapshot: () => Promise<AttentionState>;
  onChanged: (callback: (change: AttentionChange) => void) => () => void;
  setViewing: (instanceId: string | null) => void;
  setFocused: (focused: boolean) => void;
  settle: (workspaceId: string, sessionId: string) => Promise<SettleResult>;
  unsettle: (workspaceId: string, sessionId: string) => Promise<SettleMemento>;
  restore: (memento: SettleMemento) => Promise<void>;
  snooze: (
    workspaceId: string,
    sessionIds: string[],
    when: SnoozeWhen,
  ) => Promise<SnoozeBatchResult>;
  wake: (workspaceId: string, sessionIds: string[]) => Promise<BatchResult>;
  settleMany: (workspaceId: string, sessionIds: string[]) => Promise<SettleBatchResult>;
  unsettleMany: (workspaceId: string, sessionIds: string[]) => Promise<BatchResult>;
}

export interface UsageLimitsAPI {
  getSnapshot: () => Promise<UsageLimitsState>;
  /** A conversation carries on by itself once its usage limit resets, or no longer. */
  resumeAtReset: (
    workspaceId: string,
    sessionId: string,
    on: boolean,
  ) => Promise<ResumeAtResetAnswer>;
  onChanged: (callback: (state: UsageLimitsState) => void) => () => void;
}

export interface WorktreeCleanupAPI {
  preview: (request: CleanupPreviewRequest) => Promise<CleanupPreview>;
  /**
   * Clean up now: the rules, what a delete wanted gone, and only the worktrees no session uses
   * the person confirmed (`orphans`, by folder).
   */
  run: (workspaceId?: string, confirmed?: { orphans: string[] }) => Promise<CleanupReport>;
  history: (workspaceId?: string) => Promise<CleanupHistoryEntry[]>;
  isManaged: (dir: string) => Promise<boolean>;
  onDeleted: (callback: (outcome: SessionDeleteOutcome) => void) => () => void;
  onChanged: (callback: () => void) => () => void;
}

export interface PreferencesAPI {
  get: () => Promise<Preferences>;
  setWorktreeCleanup: (rules: WorktreeCleanupRules) => Promise<void>;
  /** Where clicked links open: the default browser or the session's Browser tab. */
  setLinkTarget: (target: LinkTarget) => Promise<void>;
  /** The size a new browser tab's page starts at: the panel, Responsive or a device. */
  setBrowserDefaultViewport: (viewport: BrowserViewport) => Promise<void>;
  /** Whether a page an agent opens brings its session's Browser tab forward. */
  setAutoShowBrowser: (on: boolean) => Promise<void>;
  /** The zoom a new browser tab opens at, one of `BROWSER_ZOOM_LEVELS`. */
  setBrowserDefaultZoom: (zoom: number) => Promise<void>;
  /** The colour scheme a new browser tab's pages are told to prefer. */
  setBrowserDefaultAppearance: (appearance: BrowserAppearance) => Promise<void>;
  setAutoSettleDays: (days: number) => Promise<void>;
  acknowledgeAutoSettle: () => Promise<void>;
  setSnoozePresets: (presets: SnoozePresetSetting[]) => Promise<void>;
  setSnoozeAtUsageLimit: (on: boolean) => Promise<void>;
  /** The access mode the person last chose in a conversation's switcher (new ones open in it). */
  setConversationRuntimeMode: (mode: Preferences['conversationRuntimeMode']) => Promise<void>;
  /** A blank browser profile; main names it and makes its id. Null at the cap. */
  addBrowserProfile: () => Promise<BrowserProfile | null>;
  renameBrowserProfile: (id: string, name: string) => Promise<void>;
  /** The profile new tabs open in. */
  setBrowserDefaultProfile: (id: string) => Promise<void>;
  /** Clears a profile's cookies and cache in every workspace; rejects when it could not. */
  clearBrowserProfileData: (id: string) => Promise<void>;
  /** Closes a profile's tabs, clears its data in every workspace, then removes it; rejects when the data stayed. */
  removeBrowserProfile: (id: string) => Promise<void>;
  /** Whether agents may use the browser in every workspace that follows the app. */
  setAgentBrowserAccess: (on: boolean) => Promise<void>;
  /** What the address bar searches with when the text is not an address. */
  setBrowserSearchEngine: (engine: Preferences['browserSearchEngine']) => Promise<void>;
  /** The Custom engine's search URL, `%s` where the terms go. */
  setBrowserCustomSearchUrl: (url: string) => Promise<void>;
  onChanged: (callback: (preferences: Preferences) => void) => () => void;
}

export interface GitAPI {
  getStatus: (rootPath: string) => Promise<GitStatusResult>;
  getCheckout: (dir: string) => Promise<CheckoutInfo>;
  /** Push and base counts, compared with what the clone last fetched; never fetches. */
  getBranchFacts: (dir: string, baseBranch?: string) => Promise<BranchFacts>;
  getDiff: (rootPath: string, filePath: string, staged: boolean) => Promise<GitDiffResult>;
  stageFile: (rootPath: string, filePath: string) => Promise<{ success: boolean }>;
  unstageFile: (rootPath: string, filePath: string) => Promise<{ success: boolean }>;
  commit: (rootPath: string, message: string) => Promise<{ success: boolean; error?: string }>;
  getStagedDiff: (rootPath: string) => Promise<{ stagedFiles: string[]; diff: string }>;
  generateCommitMessage: (rootPath: string) => Promise<{ message: string; error?: string }>;
}

declare global {
  interface Window {
    appUpdateAPI?: AppUpdateAPI;
    browserAPI: BrowserAPI;
    dialogAPI: DialogAPI;
    fileAPI: FileAPI;
    attentionAPI: AttentionAPI;
    preferencesAPI: PreferencesAPI;
    worktreeCleanupAPI: WorktreeCleanupAPI;
    usageLimitsAPI?: UsageLimitsAPI;
    gitAPI: GitAPI;
    openInAPI: OpenInAPI;
    /** A session's conversation on the machine host: reached through `conversationBridge`. */
    conversationAPI: ConversationAPI;
    /** Which hidden features this computer turned on: read through `labsBridge`. */
    labsAPI: Labs;
  }
}
