import { WorkItemDetailService } from './providers/WorkItemDetailService';
import { BranchPullRequestFinder } from './providers/BranchPullRequestFinder';
import { createWorkItemAssetCache } from './providers/workItemAssets';
import { WORK_ITEM_ASSET_SCHEME } from '../shared/workItemAssets';
import { ShellManager } from './ShellManager';
import { isShownCommands, isTerminalId } from '../shared/shell';
import type { ShellOptions } from '../shared/shell';
import { checkoutPathForSession, scopeForSession } from '../shared/workspace';
import type { Session, WorkspaceUpdates } from '../shared/workspace';
import { describeError } from './describeError';
import { SessionCheckoutService } from './SessionCheckoutService';
import type { SessionCheckout } from '../shared/sessionCheckout';
import { guardedIpc as ipcMain } from './guardedIpc';
import {
  BrowserWindow,
  dialog,
  app,
  Notification,
  powerMonitor,
  protocol,
  screen as electronScreen,
  session as electronSession,
  shell,
  webContents as electronWebContents,
} from 'electron';
import type { BrowserStateFile } from '../shared/browser';
import type { ZoomStep } from '../shared/browserTools';
import { readAppZoomFrom, zoomFromMenu } from './appZoom';
import type { AppZoomDeps } from './appZoom';
import { AgentPages } from './browser/AgentPages';
import { BrowserService, lookOf } from './browser/BrowserService';
import { PageDebuggers } from './browser/PageDebuggers';
import { PageDriver } from './browser/PageDriver';
import { BrowserStateStore } from './browser/BrowserStateStore';
import { CaptureStore } from './browser/CaptureStore';
import { LocalServers } from './browser/LocalServers';
import { browserTools } from './browser/browserTools';
import { registerBrowserHandlers } from './browser/browserIpc';
import { registerBrowserProfileHandlers } from './browser/browserProfileIpc';
import { knowBrowserProfiles, onGuestAttached } from './browser/guestPolicy';
import {
  browserProfileIds,
  tabProfileId,
  workspaceProfilePartitions,
} from '../shared/browserProfiles';
import { placePopupTab } from './browser/popupPolicy';
import { installPopupPolicy } from './browser/popupWindows';
import { exposeToTests, isBackgroundTest, isTest } from './test-mode';
import { forwardGuestShortcuts } from './browser/guestShortcuts';
import { clearBrowsingData, configurePartition, gateDownloads } from './browser/sessionPolicy';
import type { DownloadPlaces } from './browser/sessionPolicy';
import { createDownloadGate, SessionDownloads } from './browser/downloadGate';
import { PersonInput, watchPersonInput } from './browser/PersonInput';
import { PageDialogs } from './browser/PageDialogs';
import { browserRefusal, closeConnectionsWithoutAccess } from './browser/browserToolAccess';
import { isolated } from './browser/isolated';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { exec, execFile, execFileSync } from 'node:child_process';
import { TerminalManager } from './TerminalManager';
import {
  SessionLauncher,
  automationRecordLaunch,
  launchFieldsFor,
  recordLaunchFields,
} from './SessionLauncher';
import { fanOut } from './fanOut';
import { listScopeRepos } from './scopeRepos';
import { runHeadless } from './drivers/ClaudeDriver';
import { getDriver, toHarnessConfig } from './drivers';
import { harnessCapabilitiesCache } from './HarnessCapabilitiesCache';
import { SessionNamer } from './sessionTitles/SessionNamer';
import { borrowProviderEnv, composeProviderEnv, getProviderDriver } from './providers';
import { getLoginEnv, loginEnvRetry } from './LoginEnvironment';
import { InboxService } from './providers/InboxService';
import { createLaunchCoalescer } from './providers/launchWorkItem';
import type { WorkItemLaunchDeps } from './providers/launchWorkItem';
import { createRunInSessionCoalescer } from './providers/runActionInSession';
import { cloneWorkspaceRepo } from './providers/cloneRepo';
import { WorktreeService } from './WorktreeService';
import { readCheckout } from './gitCheckout';
import { isPlainBranchName, readBranchFacts, readBranchIdentity } from './gitBranch';
import { memoizeRemoteResolver } from './sshRemote';
import { readComputerName } from './computerName';
import { createOpenInService } from './openIn/createOpenInService';
import { NO_BRANCH_FACTS } from '../shared/branchFacts';
import {
  NotificationPolicy,
  findSessionById,
  findSessionByInstanceId,
  sessionsToNotify,
} from './attention';
import { ConductorTools } from './conductor/ConductorTools';
import { SessionMcpHost, mcpConfigForSession } from './mcp/SessionMcpHost';
import { buildSessionServer } from './mcp/buildSessionServer';
import { releaseRemovedWorktreeWith, SessionRemover } from './SessionRemover';
import { openingFor } from './harnessSwitch/handoff';
import { HandoffStore } from './harnessSwitch/HandoffStore';
import { HarnessSwitcher } from './harnessSwitch/HarnessSwitcher';
import { SessionCleanupService } from './cleanup/SessionCleanupService';
import { WorktreeCleanupService } from './worktreeCleanup';
import type { SweepOptions } from './worktreeCleanup';
import { WorktreeRebuilder } from './worktreeCleanup/WorktreeRebuilder';
import { treeHeldByRun } from './worktreeCleanup/FactGatherer';
import { sessionsNaming } from './worktreeCleanup/TreeIndex';
import { CleanupHistory } from './worktreeCleanup/CleanupHistory';
import { RemovalsWanted } from './worktreeCleanup/RemovalsWanted';
import type { RemovalsWantedStateFile } from './worktreeCleanup/RemovalsWanted';
import {
  REMOVAL_RETRY_MS,
  RUN_ENDED_DEBOUNCE_MS,
  WorktreeCleanupSweeper,
} from './worktreeCleanup/WorktreeCleanupSweeper';
import {
  describeTrigger,
  effectiveWorktreeCleanup,
  normalizeRules,
  normalizeWorkspaceOverride,
} from '../shared/worktreeCleanup';
import type { CleanupPreviewRequest, WorktreeCleanupRules } from '../shared/worktreeCleanup';
import { TERMINAL_RUN_STATUSES } from '@consola/factory-spec';
import { lockKey, worktreePathLock } from './worktreeCleanup/PathLock';
import { ProcessCwdIndex } from './worktreeCleanup/ProcessCwdIndex';
import { ToolRegistry } from './tools/Tool';
import { automationControl, consolaTools } from './tools/consolaTools';
import { desktopWorkItemPort } from './automations/workItemPort';
import {
  sessionRecord,
  toItemSnapshot,
  toTurnInitView,
  toTurnReportView,
  toWorkspaceView,
} from './automations/engineViews';
import {
  agentHarnessView,
  cachedModels,
  harnessesWithServers,
  settledServerTools,
  withKnownTools,
  writeAgentHost,
  writeAgentHostNow,
} from './automations/agentHarness';
import type { WriteAgentHostDeps } from './automations/agentHarness';
import { HarnessVersions, UNKNOWN_CLI_VERSION } from './drivers/harnessVersions';
import {
  FILE_TOOLS_DENY_CHECKED,
  FILE_TOOLS_LINKS_CHECKED,
  HOST_EDIT_CHECKED,
} from './drivers/claudeWriteAgent';
import { SANDBOX_CHECKED_ON_CLAUDE } from '../shared/sandboxCheck';
import { runCheckoutSpawnRefusal, runOwnedCheckoutPort } from './automations/runOwnedCheckout';
import { scopeIdForPath } from './providers/launchWorkItem';
import { McpServersCache } from './automations/mcpServersCache';
import { launchAgentRun, runningIn, worktreeHeld } from './automations/launchAgentRun';
import type { ItemWorktreeDeps } from './automations/launchAgentRun';
import { entryArgs, openFileArgs, workspaceArg } from './automations/factoryFileArgs';
import { gateAnswerArgs, gateArgs } from './automations/gateArgs';
import { openFactoryFile } from './automations/openFactoryFile';
import { openRunCheckout } from './automations/openRunCheckout';
import { automationCheckoutPort } from './automations/automationCheckout';
import { readRunConversation } from './automations/runConversation';
import { startAuthoring } from './automations/authoring';
import { parseAuthoringRequest } from './automations/authoringRequest';
import type { AutomationsChange } from '../shared/automations';
import { asRunTarget } from './automations/runTarget';
import {
  AppliedFactoryFiles,
  AUTOMATION_TEMPLATES,
  AutomationService,
  FactoryFolder,
  OPEN_STATUSES,
  readKeychainItem,
  readOnePasswordField,
  RunFolder,
  RunHistoryFiles,
  RunStore,
  describeFlow,
  startCommand,
  stepToolSpecs,
  workspaceDataDir,
  workspaceFactoryPath,
} from '@consola/automation-engine';
import type {
  AgentRequirements,
  AutomationStateFile,
  ListRunsQuery,
  RunDefinitionView,
} from '@consola/automation-engine';
import { createConductor } from './conductor/createConductor';
import { scaffold } from './conductor/ConductorScaffold';
import { commit, readDiff, readStatus, stageFile, unstageFile } from './gitWorkingTree';
import type { TerminalCreateOptions, HarnessLaunchFields } from '../shared/types';
import type { ConductorCreateRequest, SessionFanOutIntent } from '../shared/types';
import { deriveTerminalStatus } from '../shared/terminalStatus';
import type { TerminalStatus } from '../shared/terminalStatus';
import { IPC_CHANNELS } from '../shared/constants';
import type { InboxSection } from '../shared/inboxSections';
import { isGitProviderId } from '../shared/providers';
import type { GitProviderId } from '../shared/providers';
import type { WorkItemAction } from '../shared/workItemActions';
import {
  isValidWorkItemLaunchAction,
  isValidWorkItemRef,
  toWorkItemRef,
} from '../shared/workItems';
import type { InboxSnapshot, WorkItemLaunchAction, WorkItemRef } from '../shared/workItems';
import { JsonStateFile } from './state/JsonStateFile';
import { BindingsStore } from './secrets/BindingsStore';
import type { SecretBindingsFile } from './secrets/BindingsStore';
import { desktopSecretsPort } from './secrets/desktopSecrets';
import { secretPrograms } from './secrets/programs';
import { registerSecretsIpc, removeSecretsIpc } from './secrets/secretsIpc';
import { automationMcpDeps } from './engineServers/mcpWiring';
import { WorkspaceService } from './state/WorkspaceService';
import type { WorkspaceStateFile } from './state/WorkspaceService';
import { HarnessService } from './state/HarnessService';
import type { HarnessStateFile } from './state/HarnessService';
import {
  allowedGroupUpdates,
  allowedHarnessUpdates,
  allowedScopeUpdates,
  allowedSessionUpdates,
  allowedWorkspaceUpdates,
} from './state/updateFilters';
import type { SessionUpdates } from './state/updateFilters';
import type {
  Group,
  NewGroupFields,
  NewScopeFields,
  NewSessionFields,
  Scope,
  Workspace,
  WorkspaceProvider,
} from '../shared/workspace';
import type { Harness, HarnessUpdates, NewHarnessFields } from '../shared/harness';
import {
  assignWorkspace,
  consolaWindows,
  createWindow,
  findWindowForWorkspace,
  focusOrCreate,
  getFocusedConsolaWindow,
  getWorkspaceFor,
  shareQuitGuard,
  showAutomations,
  viewsFromStoredLayout,
} from './window-manager';
import type { ViewMemoryAccess } from './window-manager';
import { onConsolaWindowClosed } from './windowRegistry';
import { EMPTY_VIEW, ViewMemoryService, resolveRememberedView } from './state/ViewMemoryService';
import type { ViewMemoryStateFile } from './state/ViewMemoryService';
import { JsonAttentionLedger } from './attention/AttentionLedger';
import type { AttentionLedgerStateFile } from './attention/AttentionLedger';
import { TurnActivity } from './attention/TurnActivity';
import { AttentionService } from './attention/AttentionService';
import { SessionSource } from './attention/SessionSource';
import { RunSource } from './automations/RunSource';
import { AttentionEndpoint } from './attention/AttentionEndpoint';
import { HookSignals } from './attention/hookSignals';
import type { AttentionSignal } from './attention/hookSignals';
import { ConversationAttention } from './attention/ConversationAttention';
import { isPersonKey } from './attention/personInput';
import { SteadyStatus } from './attention/steadyStatus';
import { ViewingTracker } from './attention/ViewingTracker';
import { AutoSettler } from './attention/AutoSettler';
import { EmptySessionReaper } from './attention/EmptySessionReaper';
import { settleAndVerify, settleMany, unsettleMany, unsettleSession } from './attention/settling';
import { Snoozer } from './attention/Snoozer';
import { HarnessLimitsCache } from './usageLimits/HarnessLimitsCache';
import { UsageLimitService } from './usageLimits/UsageLimitService';
import type { HarnessTarget, UsageLimitsStateFile } from './usageLimits/UsageLimitService';
import type { ResumeAtResetAnswer, UsageLimitsState } from '../shared/usageLimits';
import { launchFieldsFor as harnessLaunchFields } from '../shared/harness';
import { PreferencesService } from './state/PreferencesService';
import type {
  BatchResult,
  SettleBatchResult,
  SettleMemento,
  SettleResult,
  SnoozeBatchResult,
} from '../shared/preferences';
import type { SnoozeWhen } from '../shared/snooze';
import { activityOf } from '../shared/attention';
import type { AttentionState } from '../shared/attention';
import type { ActivateWorkspaceResult, WorkspaceView } from '../shared/types';
import { automationsRetryMs, automationsTickMs } from './test-mode';
import { automationsShown, labs } from './labs';
import { noticeTarget } from './automations/noticeTarget';
import { setupConversationSignIn } from './harnessSignIn/signInIpc';
import { setupConversations } from './machineHost/conversationIpc';
import { sessionFolder } from './machineHost/ConversationService';
import type { Conversations } from './machineHost/conversationIpc';

// One terminal per session tab, kept alive while the session is open
let terminalManager: TerminalManager | null = null;
let shellManager: ShellManager | null = null;
// The in-app browser: tabs per session and the pages behind them.
let browserService: BrowserService | null = null;
let browserHandlers: { remove(): void } | null = null;
// What an agent's browser tools drive the pages with.
let pageDriver: PageDriver | null = null;
// Main's own hold on each page's debugger, which keeps its tab's colour scheme on it.
let pageDebuggers: PageDebuggers | null = null;
// View › Zoom In and the rest, once main has the preferences that keep the level.
let appZoomDeps: AppZoomDeps | null = null;

// Where each workspace was left, so returning to one lands where you were.
let viewMemoryService: ViewMemoryService | null = null;
let attentionLedgerService: JsonAttentionLedger | null = null;
let autoSettler: AutoSettler | null = null;
let worktreeSweeper: WorktreeCleanupSweeper | null = null;
let worktreeCleanupService: WorktreeCleanupService | null = null;
let snoozer: Snoozer | null = null;
let usageLimitService: UsageLimitService | null = null;
let onSnoozeResume: (() => void) | null = null;
/** Sessions' conversations on the machine host, and the host itself (`machineHost/`). */
let conversations: Conversations | null = null;
/** Signing a conversation's harness in, from a run that failed signed out (`harnessSignIn/`). */
let conversationSignIn: { dispose(): void } | null = null;

// The single writer for workspaces and sessions, shared by every window
let workspaceService: WorkspaceService | null = null;

// The single writer for harness records, shared by every window

// Provider organs: one inbox fetcher, one worktree owner — both main-side.
// The drivers themselves live in the registry under ./providers.
let inboxService: InboxService | null = null;
let worktreeService: WorktreeService | null = null;
let onBrowserWindowFocus: (() => void) | null = null;

// Personal automations (one factory.yml per workspace), run while the app is open.
let automationService: AutomationService | null = null;
let onPowerResume: (() => void) | null = null;

/**
 * Load a state service, or refuse to start.
 *
 * Booting with empty state looks identical to total data loss and would orphan
 * every transcript, so a state file that cannot be recovered is fatal. Refusing
 * silently is not acceptable either — name the file, and say where the
 * conversations actually live, so this is recoverable by hand.
 *
 * @returns false when the app is exiting; callers must return immediately.
 */
function loadOrExit(load: () => void, what: string): boolean {
  try {
    load();
    return true;
  } catch (error) {
    dialog.showErrorBox(
      `Consola cannot read its ${what}`,
      `${String(error)}\n\n` +
        "Your conversations are safe: they live in the CLI's own configuration " +
        'directory, not in this file. Repair or move the file above, then reopen Consola.',
    );
    app.exit(1);
    return false;
  }
}

export function setupIpcHandlers(): boolean {
  const workspaceFile = new JsonStateFile<WorkspaceStateFile>(
    path.join(app.getPath('userData'), 'workspaces.json'),
  );
  const workspaces = new WorkspaceService(workspaceFile);
  if (!loadOrExit(() => workspaces.load(), 'workspaces')) return false;
  workspaceService = workspaces;

  // Not loaded through loadOrExit: an unreadable view memory costs every
  // workspace its remembered view, which is exactly what a workspace with no
  // memory already does. Halting the app over it would be the larger bug.
  const viewMemory = new ViewMemoryService(
    new JsonStateFile<ViewMemoryStateFile>(path.join(app.getPath('userData'), 'view-memory.json')),
  );
  viewMemory.load();
  // The first launch after the upgrade: carry over the sessions the previous
  // build recorded per window, so nobody's switch lands on a blank composer
  // for a workspace main already knew the answer for.
  if (viewMemory.isEmpty()) viewMemory.seed(viewsFromStoredLayout());
  viewMemoryService = viewMemory;

  // Like view memory, never fatal: a lost ledger sends every session back to
  // its creation time, which is what a session with no record shows anyway.
  const attentionLedger = new JsonAttentionLedger(
    new JsonStateFile<AttentionLedgerStateFile>(
      path.join(app.getPath('userData'), 'attention-ledger.json'),
    ),
  );
  attentionLedger.load();
  attentionLedger.prune(
    new Set(
      workspaces.getAll().flatMap((workspace) => workspace.sessions.map((session) => session.id)),
    ),
  );
  attentionLedgerService = attentionLedger;

  // Main runs the sweeper, so main owns the threshold. Never fatal: a lost
  // file means the defaults, and the one-time explanation is simply given again.
  const preferences = new PreferencesService(
    new JsonStateFile<unknown>(path.join(app.getPath('userData'), 'preferences.json')),
  );
  preferences.load();

  // The in-app browser's tabs. Not loaded through loadOrExit: the store never
  // throws, and a lost file only costs the open tabs.
  const browserStore = new BrowserStateStore(
    new JsonStateFile<BrowserStateFile>(path.join(app.getPath('userData'), 'browser-state.json')),
  );
  browserStore.load();
  // Screenshots sent to a session, as files its agent can read.
  const captures = new CaptureStore(path.join(app.getPath('userData'), 'browser-captures'));
  // A browser partition's session, its rules set before anything uses it:
  // the one a page attaches in, and one made only to be cleared.
  const partitionSession = (partition: string) => {
    const target = electronSession.fromPartition(partition);
    configurePartition(partition, target);
    return target;
  };
  // Which browser profiles exist: the guest policy refuses a page in any other's partition.
  const profileIds = () => browserProfileIds(preferences.get());
  knowBrowserProfiles(profileIds);
  const browser = new BrowserService({
    store: browserStore,
    // A new tab opens with the person's defaults, and keeps them.
    tabDefaults: () => {
      const { browserDefaultZoom, browserDefaultAppearance } = preferences.get();
      return { zoom: browserDefaultZoom, appearance: browserDefaultAppearance };
    },
    workspaceIdForSession: (sessionId) =>
      workspaces
        .getAll()
        .find((workspace) => workspace.sessions.some((session) => session.id === sessionId))?.id,
    findWindowForWorkspace: (workspaceId) => findWindowForWorkspace(workspaceId) ?? undefined,
    send: (window, channel, payload) => window.webContents.send(channel, payload),
    // Read at each new tab, the person's and agents' alike.
    defaultViewport: () => preferences.get().browserDefaultViewport,
    // Every profile's partition of the workspace. Logged and rethrown: a
    // deleted workspace's caller already ignores the rejection, while "Clear
    // browsing data" must tell the person it failed.
    clearPartition: async (workspaceId) => {
      try {
        await Promise.all(
          workspaceProfilePartitions(workspaceId, profileIds()).map((partition) =>
            clearBrowsingData(partitionSession(partition)),
          ),
        );
      } catch (error) {
        console.error(`Could not clear the browser data of workspace ${workspaceId}:`, error);
        throw error;
      }
    },
    browserProfiles: () => preferences.get(),
  });
  browserService = browser;
  // A tab kept from a run whose profiles this one does not have: no partition
  // would take its page, so it goes.
  browser.closeProfileTabs((profileId) => !profileIds().includes(profileId));
  // Every Consola window steps to one level, kept for the next window and
  // launch; each tab's own zoom goes back on its page after (`appZoom.ts`).
  readAppZoomFrom(() => preferences.get().appZoomLevel);
  appZoomDeps = {
    windows: () => consolaWindows().map((window) => window.webContents),
    focused: () => electronWebContents.getFocusedWebContents(),
    stepTab: (guestId, step) => {
      const tabId = browser.tabIdForGuest(guestId);
      if (!tabId) return false;
      browser.zoom(tabId, step);
      return true;
    },
    keep: (level) => preferences.setAppZoomLevel(level),
    reapplyTabs: () => browser.reapplyZoom(),
  };
  // An agent's calls on a tab, and the Playwright connections behind them. A
  // connection ends with the page it drives.
  // A tab whose page an agent's call is what loads is in the agent's hands
  // from that moment: whatever the page does as it loads is the agent's doing.
  const agentPages = new AgentPages(browser, (tabId) => personInput.noteAgentUse(tabId));
  // Main attaches to each page's debugger as the page attaches, and keeps its
  // tab's colour scheme on it; an agent's relay shares that attachment.
  const debuggers = new PageDebuggers();
  pageDebuggers = debuggers;
  const stopSettingAppearance = browser.onGuestBound((tabId, guest) => {
    const tab = browser.tabFor(tabId);
    if (tab) debuggers.setAppearance(guest.id, lookOf(tab).appearance);
  });
  const driver = new PageDriver({
    calls: agentPages,
    // A dialog held for an agent whose connection ended is nobody's: dismissed.
    disconnected: (guest) => pageDialogs.letGo(guest),
    holdDebugger: (guest) => void debuggers.attachAgain(guest.id),
  });
  const stopForgettingPages = browser.onGuestGone((tabId, guest) => driver.forget(tabId, guest));
  // Every Consola window lets go of its pages as it closes, and of what it
  // reported showing, whether or not a page ever bound in it.
  const stopDetachingWindows = onConsolaWindowClosed((window) => browser.detachWindow(window));
  pageDriver = driver;
  // The person's input per tab, which an agent's acts give way to, and whose
  // hands each tab is in: a download from one in the agent's is cancelled.
  const personInput = new PersonInput(
    Date.now,
    (tabId) => browser.pageAvailability(tabId) !== 'missing',
  );
  // Why a tab's session may not use the browser now, or null when it may.
  const refusalForTab = (tabId: string): string | null => {
    const sessionId = browser.sessionIdForTab(tabId);
    const workspace = sessionId
      ? workspaces.getAll().find((candidate) => candidate.sessions.some((s) => s.id === sessionId))
      : undefined;
    return browserRefusal(
      workspace,
      workspace?.sessions.find((candidate) => candidate.id === sessionId),
      preferences.get(),
    );
  };
  // A page's alerts and confirms, held for the agent only while it may and
  // can answer them and they are not the person's (`shouldHoldDialog`).
  const pageDialogs = new PageDialogs({
    tabIdFor: (guestId) => browser.tabIdForGuest(guestId),
    agentAllowed: (tabId) => refusalForTab(tabId) === null,
    isAgentConnected: (guest) => driver.isConnected(guest),
    personIsUsing: (tabId) => personInput.refusal(tabId) !== null,
    inAgentHands: (tabId) => {
      const tab = browser.tabFor(tabId);
      return !!tab && personInput.handsOf(tabId, tab.openedBy) === 'agent';
    },
    onScreen: (tabId) => browser.isShown(tabId),
  });
  // A page's downloads are decided by its tab (`downloadRefusal`): whose
  // hands it is in, the person's input on it, and its session. A popup
  // window by its opener's tab, a page not bound yet by each tab its window
  // has a page coming for, any other page in a browser partition not at all.
  const downloadPlaces: DownloadPlaces = {
    tabsForPage: (contents) => {
      const host = contents.hostWebContents;
      const window = host && !host.isDestroyed() ? BrowserWindow.fromWebContents(host) : null;
      return browser.tabsForPage(contents.id, window ?? undefined);
    },
    popupOpener: (contents) => {
      const tabId = browser.popups.openerTabOf(contents.id);
      return tabId ? browser.tabFor(tabId) : undefined;
    },
    handsOf: (tab) => personInput.handsOf(tab.id, tab.openedBy),
    // Only an input within the guard counts; an older one names no click.
    personInputAt: (tab) =>
      personInput.refusal(tab.id) === null ? undefined : personInput.lastInput(tab.id),
    sessionOf: (tab) => browser.sessionIdForTab(tab.id),
  };
  // One save dialog at a time per session, one download per input of the
  // person's, and one nobody asked for per stretch without their input; their
  // next input in the session's browser gives that one back.
  const sessionDownloads = new SessionDownloads();
  const stopHearingPerson = personInput.onInput((tabId) => {
    const sessionId = browser.sessionIdForTab(tabId);
    if (sessionId) sessionDownloads.personInput(sessionId);
  });
  gateDownloads(createDownloadGate(downloadPlaces, sessionDownloads));
  exposeToTests('browserAgent', { calls: agentPages, driver, personInput, pageDialogs });
  // Watch each page from the moment it attaches: the renderer binds it to its
  // tab a moment later, when its first load may already have finished or failed.
  // Here rather than in `secureGuest` because only an accepted guest has a
  // host window worth forwarding to; a refused one is closed straight away.
  const stopWatchingGuests = onGuestAttached((guest, window, workspaceId, guestId) => {
    browser.noteAttached(guest, guestId, window);
    // Before its first document draws: the scheme the tabs it may be agree on.
    debuggers.hold(
      guest,
      guestId,
      browser.startingLookFor(guestId, window)?.appearance ?? 'system',
    );
    browser.guardGuest(guest, window, workspaceId, guestId);
    forwardGuestShortcuts(guest, window, () => browser.tabIdForGuest(guestId));
    shareQuitGuard(window, guest);
    // A page's DevTools open in a window of their own, which has the keyboard
    // when the person types there: ⌘Q is held back there too.
    guest.on('devtools-opened', () => {
      const devTools = guest.devToolsWebContents;
      if (devTools) shareQuitGuard(window, devTools);
    });
    pageDialogs.takeOver(guest, guestId);
    watchPersonInput(
      guest,
      () => browser.tabIdForGuest(guestId),
      (tabId) => {
        personInput.noteInput(tabId);
        // A page waiting on a dialog held for the agent looks frozen: it is the person's now.
        pageDialogs.handToPerson(tabId);
      },
    );
    installPopupPolicy(guest, {
      host: window,
      guestId,
      sessionIdOf: (id) => browser.sessionIdForGuest(id),
      tabIdOf: (id) => browser.tabIdForGuest(id),
      workspaceId,
      atTabCap: (sessionId) => browser.atTabCap(sessionId),
      // Only the person's own press in the opener makes the page's new tab
      // theirs to look at; any other opens behind, the agent's when an agent
      // is on the opener or has it in its hands (`placePopupTab`).
      openTab: (sessionId, url) => {
        const openerTabId = browser.tabIdForGuest(guestId);
        const opener = browser.snapshotFor(sessionId).tabs.find((tab) => tab.id === openerTabId);
        const openerOpenedBy = opener?.openedBy ?? 'person';
        const { openedBy, activate } = placePopupTab({
          personInputAt: openerTabId ? personInput.lastInput(openerTabId) : undefined,
          now: Date.now(),
          openerOpenedBy,
          agentCallInFlight: opener?.agentActive ?? false,
          openerHands: openerTabId ? personInput.handsOf(openerTabId, openerOpenedBy) : 'person',
        });
        // In its opener's profile, as a popup window is: a sign-in it starts sees the same cookies.
        const placement: { keepActiveTab: boolean; profileId?: string } = {
          keepActiveTab: !activate,
        };
        if (opener) placement.profileId = tabProfileId(opener);
        void browser.openTab(sessionId, url, openedBy, placement);
      },
      popups: browser.popups,
      certificates: browser.certificates,
      // `webContents` is accepted by the constructor though not typed.
      createWindow: (options) => new BrowserWindow(options),
      maxSize: () => {
        const { width, height } = electronScreen.getDisplayNearestPoint(
          electronScreen.getCursorScreenPoint(),
        ).workArea;
        return { width, height };
      },
      hidden: isBackgroundTest,
      guardQuit: (contents) => shareQuitGuard(window, contents),
    });
  });
  const localServers = new LocalServers();
  const registered = registerBrowserHandlers({
    ipc: ipcMain,
    service: browser,
    workspaceForSender: (sender) => {
      const window = BrowserWindow.fromWebContents(sender);
      return (window && getWorkspaceFor(window)) || undefined;
    },
    windowForSender: (sender) => BrowserWindow.fromWebContents(sender) ?? undefined,
    sessionInWorkspace: (sessionId, workspaceId) =>
      !!workspaces
        .getAll()
        .find((workspace) => workspace.id === workspaceId)
        ?.sessions.some((session) => session.id === sessionId),
    localServersFor: (sessionId) => {
      const workspace = workspaces
        .getAll()
        .find((candidate) => candidate.sessions.some((session) => session.id === sessionId));
      const session = workspace?.sessions.find((candidate) => candidate.id === sessionId);
      // Undefined while a cleanup rule has the worktree removed: no folder, no servers.
      const folder = workspace && checkoutPathForSession(workspace, session);
      return localServers.scanFor(folder);
    },
    saveCapture: (sessionId, png) => captures.write(sessionId, png),
    webContentsFromId: (id) => electronWebContents.fromId(id),
    sessionForPartition: partitionSession,
    personNavigated: (tabId) => personInput.notePersonNavigation(tabId),
  });
  const profileHandlers = registerBrowserProfileHandlers({
    ipc: ipcMain,
    preferences,
    browser,
    workspaceIds: () => workspaces.getAll().map((workspace) => workspace.id),
    clearPartition: (partition) => clearBrowsingData(partitionSession(partition)),
  });
  browserHandlers = {
    remove: () => {
      registered.remove();
      profileHandlers.remove();
      knowBrowserProfiles(null);
      stopWatchingGuests();
      stopForgettingPages();
      stopSettingAppearance();
      stopDetachingWindows();
      stopHearingPerson();
      gateDownloads(null);
    },
  };

  // Every window renders the same records, so a change goes to all of them
  // rather than to whoever asked for it. A deleted workspace also has to be
  // dropped from any window still holding it, or that window would keep
  // pointing at an id nothing can resume.
  workspaces.onChange((all) => {
    const liveIds = new Set(all.map((workspace) => workspace.id));
    // A deleted workspace's remembered view names nothing. Resolution
    // already refuses to surface it, so this is housekeeping rather than
    // correctness — it stops the file growing forever.
    viewMemory.prune(liveIds);
    // The browser's steps each on their own: a throw from either must not
    // cut short a workspace delete whose record is already gone.
    isolated("Pruning the browser's tabs", () => {
      const liveSessionIds = new Set(
        all.flatMap((workspace) => workspace.sessions.map((session) => session.id)),
      );
      browser.prune(liveSessionIds, liveIds);
      sessionDownloads.prune(liveSessionIds);
    });
    attentionLedger.prune(
      new Set(all.flatMap((workspace) => workspace.sessions.map((session) => session.id))),
    );
    // Access turned off, or a session gone or no longer eligible: its agent
    // lets go of its pages, and of any dialog held on them.
    isolated("Closing agents' connections without access", () =>
      closeConnectionsWithoutAccess(driver, refusalForTab),
    );

    for (const window of consolaWindows()) {
      if (window.isDestroyed()) continue;
      window.webContents.send(IPC_CHANNELS.WORKSPACE_CHANGED, all);

      const held = getWorkspaceFor(window);
      if (held && !liveIds.has(held)) {
        assignWorkspace(window, null);
        window.webContents.send(IPC_CHANNELS.WINDOW_WORKSPACE_CHANGED, null);
      }
    }
  });

  // The app's agent access turned off stops agents at once in every workspace that follows it, as
  // a workspace's own switch does: its agents let go of their pages, and of any dialog held on them.
  preferences.onChange(() =>
    isolated("Closing agents' connections without access", () =>
      closeConnectionsWithoutAccess(driver, refusalForTab),
    ),
  );

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_GET_SNAPSHOT, () => ({
    workspaces: workspaces.getAll(),
    needsImport: !workspaces.hasState(),
  }));

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_IMPORT, (_event, incoming: Workspace[], version: number) =>
    workspaces.importState(incoming, version),
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_CREATE,
    (_event, name: string, workspacePath: string, isGitRepo: boolean, defaultHarnessId?: string) =>
      workspaces.createWorkspace(name, workspacePath, isGitRepo, defaultHarnessId),
  );

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_UPDATE, (_event, id: string, updates: WorkspaceUpdates) => {
    // Filtering lives in updateFilters.ts, tested there: TypeScript's
    // `Pick<>` is gone by the time a payload crosses IPC.
    workspaces.updateWorkspace(id, allowedWorkspaceUpdates(updates));
  });

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_MOVE, (_event, id: string, beforeId: string | null) => {
    workspaces.moveWorkspace(id, beforeId);
  });

  // Transcripts a harness switch handed from one agent to the next.
  const handoffs = new HandoffStore(path.join(app.getPath('userData'), 'handoffs'));

  // The one way a session goes away in main. Its collaborators are built
  // further down; the closures only run once setup has finished.
  const sessionRemover = new SessionRemover({
    deleteRecord: (workspaceId, sessionId) => workspaces.deleteSession(workspaceId, sessionId),
    destroyTerminal: (instanceId) => {
      terminalManager?.destroy(instanceId);
      forgetTerminalAttention(instanceId);
    },
    destroyShell: (instanceId) => shellManager?.destroy(instanceId),
    destroyBrowser: (sessionId) => browser.destroySession(sessionId),
    removeCaptures: (sessionId) => captures.removeAll(sessionId),
    // A session's endpoint would otherwise outlive its record as a
    // listening socket and a config file nothing can name again.
    releaseMcp: (sessionId) => mcpHost.unregister(sessionId),
    removeHandoffs: (sessionId) => handoffs.removeAll(sessionId),
    // A conversation's CLI runs in the host, not a terminal: closing it there is its stop.
    closeConversation: async (sessionId) => {
      await conversations?.service.close(sessionId);
    },
    releaseRemovedWorktree: releaseRemovedWorktreeWith({
      stillNamed: (worktreePath) =>
        workspaces
          .getAll()
          .some((workspace) =>
            workspace.sessions.some((session) => session.removedWorktree?.path === worktreePath),
          ),
      // Slice 3-B (review NB2): a run in history can still rebuild its own checkout.
      runNames: (worktreePath) =>
        automations.runOwningCheckout(worktreePath, (a, b) => lockKey(a) === lockKey(b)) !== null,
      exists: (worktreePath) => fs.existsSync(worktreePath),
      deleteKeepRef: (mainRepo, ref) => worktrees.deleteKeepRef(mainRepo, ref),
    }),
  });

  ipcMain.handle(IPC_CHANNELS.WORKSPACE_DELETE, (_event, id: string) => {
    // Read the sessions while the record still exists. Once it is gone
    // nothing can name these terminals again: their PTYs would run untended
    // until the app quits, and one parked at a permission prompt would hold
    // the dock badge up forever, pointing at a session no window can reach
    // and no UI can dismiss.
    const doomed = workspaces.getAll().find((workspace) => workspace.id === id);
    const stranded = doomed?.sessions ?? [];

    workspaces.deleteWorkspace(id);

    // Only once the delete has reached disk — a failed write throws above
    // and leaves the workspace, and its terminals, intact. destroy() clears
    // the session's attention goes with it, so the PTY and the
    // badge close together; the MCP endpoint goes with them.
    // Its tabs, history and logins go the same way: not before the delete
    // has succeeded, or a failed write would leave a workspace without them;
    // and even if a session's teardown throws, or its logins stay on disk.
    try {
      stranded.forEach((session) => sessionRemover.discard(session));
    } finally {
      browser.destroyWorkspace(
        id,
        stranded.map((session) => session.id),
      );
    }
  });

  const sessionCheckouts = new SessionCheckoutService();
  const checkoutScope = (workspaceId: string, scopeId?: string) => {
    const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    const scope = workspace?.scopes.find((candidate) => candidate.id === scopeId);
    if (!scope) throw new Error('The selected workspace folder is no longer available.');
    return scope;
  };
  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_CHECKOUT_CONTEXT,
    (_event, workspaceId: string, scopeId: string) =>
      sessionCheckouts.list(checkoutScope(workspaceId, scopeId).path),
  );
  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SESSION_CREATE,
    async (_event, workspaceId: string, payload: NewSessionFields, checkout?: SessionCheckout) => {
      // Where a session came from, what its agent may do, how many turns
      // a step's may take and what its agent was granted are main's to set,
      // when an automation launches one; a window never does.
      // Whether it is a conversation on the machine host is main's too (42.39): a window's
      // `onMachineHost` is dropped, and main sets it from its own records.
      const { toolPolicy, automation, maxTurns, grants, onMachineHost, ...asked } =
        payload ?? ({} as NewSessionFields);
      const fields: NewSessionFields = conversations?.startsAsConversation(asked)
        ? { ...asked, onMachineHost: true }
        : asked;
      if (!checkout) return workspaces.createSession(workspaceId, fields);
      const scope = checkoutScope(workspaceId, fields.scopeId);
      const cwd = await sessionCheckouts.prepare(scope.path, checkout);
      // A failed record write leaves a usable checkout, discoverable on retry.
      checkoutScope(workspaceId, fields.scopeId);
      return workspaces.createSession(workspaceId, { ...fields, cwd });
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SESSION_UPDATE,
    (_event, workspaceId: string, sessionId: string, updates: SessionUpdates) => {
      // Filtering lives in updateFilters.ts, tested there: `harnessId` is
      // the field this keeps out, and `Partial<Pick<...>>` is gone by the
      // time a payload crosses IPC. A link carries a whole object, so its
      // shape is checked here too — the service assumes a real ref.
      // `workItem: undefined` (unlink) passes straight through.
      const allowed = allowedSessionUpdates(updates);
      if ('workItem' in allowed && allowed.workItem !== undefined) {
        if (!isValidWorkItemRef(allowed.workItem)) {
          throw new Error('Invalid work item reference.');
        }
        // Rebuilt from the same four-field allow-list setActions and
        // setProviderBinding use — a validated shape can still carry
        // stray keys the renderer sent alongside it into workspaces.json.
        allowed.workItem = toWorkItemRef(allowed.workItem);
      }
      workspaces.updateSession(workspaceId, sessionId, allowed);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SESSION_DELETE,
    async (event, workspaceId: string, sessionId: string, options?: unknown) => {
      const workspace = workspaces.getAll().find((w) => w.id === workspaceId);
      const session = workspace?.sessions.find((s) => s.id === sessionId);
      if (!workspace || !session) {
        workspaces.deleteSession(workspaceId, sessionId);
        return undefined;
      }
      // The person's answer to the preview's choice, read from a boolean alone: anything else
      // leaves it to the rule.
      const asked =
        typeof options === 'object' && options !== null && 'removeWorktree' in options
          ? options.removeWorktree
          : undefined;
      // Record first, then the PTY, shell and MCP endpoint — in main,
      // so the delete is whole even when no renderer sends the rest. When the
      // person asked for it, or with the "you delete the session" rule on
      // unasked, its worktree follows.
      return worktreeCleanupService!.deleteForPerson(
        workspace,
        session,
        () => sessionRemover.remove(workspaceId, session),
        (outcome) => {
          if (!event.sender.isDestroyed()) {
            event.sender.send(IPC_CHANNELS.WORKTREE_CLEANUP_DELETED, outcome);
          }
        },
        typeof asked === 'boolean' ? { removeWorktree: asked } : {},
      );
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SESSION_DELETE_PREVIEW,
    async (_event, workspaceId: string, sessionId: string) => {
      const workspace = workspaces.getAll().find((w) => w.id === workspaceId);
      const session = workspace?.sessions.find((s) => s.id === sessionId);
      if (!workspace || !session || !worktreeCleanupService) return { worktree: null };
      return worktreeCleanupService.previewDelete(workspace, session);
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_ADD_SCOPE,
    (_event, workspaceId: string, fields: NewScopeFields) =>
      workspaces.addScope(workspaceId, fields),
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_UPDATE_SCOPE,
    (
      _event,
      workspaceId: string,
      scopeId: string,
      updates: Partial<Pick<Scope, 'name' | 'path'>>,
    ) => {
      // Preserve identity; the service validates folder changes.
      workspaces.updateScope(workspaceId, scopeId, allowedScopeUpdates(updates));
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_REMOVE_SCOPE,
    (_event, workspaceId: string, scopeId: string) => {
      // Stop the deleted sessions only after the entire change reaches disk.
      workspaces
        .removeScope(workspaceId, scopeId)
        .forEach((session) => sessionRemover.discard(session));
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SET_PROVIDER_BINDING,
    (_event, workspaceId: string, binding: WorkspaceProvider | null) => {
      // Rebuilt from an allow-list, updateFilters-style: IPC can deliver
      // any shape, and this object is persisted verbatim. `!binding`
      // guards the property reads below — IPC's declared type doesn't
      // stop a caller from actually sending `undefined`, which used to
      // reach `binding.id` directly and throw a raw TypeError instead
      // of this message.
      if (binding !== null && (!binding || !isGitProviderId(binding.id))) {
        throw new Error(`Unknown git provider "${String(binding?.id)}".`);
      }
      // `String(binding.accountLogin)` would happily turn a missing
      // login into the literal text "undefined" and persist that.
      if (
        binding !== null &&
        !(typeof binding.accountLogin === 'string' && binding.accountLogin.length > 0)
      ) {
        throw new Error(`Missing account login for provider "${binding.id}".`);
      }
      workspaces.setProviderBinding(
        workspaceId,
        binding === null
          ? null
          : {
              id: binding.id,
              accountLogin: binding.accountLogin,
              ...(binding.org ? { org: String(binding.org) } : {}),
            },
      );
    },
  );

  // One validated write for actions and their section defaults. The
  // service rebuilds the records and rejects the whole payload on the
  // first problem, so the panel can show the message inline.
  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SET_ACTIONS,
    (
      _event,
      workspaceId: string,
      actions: WorkItemAction[],
      sectionDefaults: Partial<Record<InboxSection, string>>,
    ) => workspaces.setActions(workspaceId, actions, sectionDefaults),
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_GROUP_CREATE,
    (_event, workspaceId: string, fields: NewGroupFields) =>
      workspaces.createGroup(workspaceId, fields),
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_GROUP_UPDATE,
    (
      _event,
      workspaceId: string,
      groupId: string,
      updates: Partial<Pick<Group, 'name' | 'emoji'>>,
    ) => {
      // Filtering lives in updateFilters.ts, tested there:
      // `conductorSessionId` and `archivedAt` are the fields this keeps
      // out — the first is the orchestration door's alone, the second
      // has its own archive/restore verbs.
      workspaces.updateGroup(workspaceId, groupId, allowedGroupUpdates(updates));
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_GROUP_ARCHIVE,
    (_event, workspaceId: string, groupId: string) => workspaces.archiveGroup(workspaceId, groupId),
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_GROUP_RESTORE,
    (_event, workspaceId: string, groupId: string) => workspaces.restoreGroup(workspaceId, groupId),
  );

  const harnessFile = new JsonStateFile<HarnessStateFile>(
    path.join(app.getPath('userData'), 'harnesses.json'),
  );
  const harnesses = new HarnessService(harnessFile);
  if (!loadOrExit(() => harnesses.load(), 'harnesses')) return false;

  harnesses.onChange((all) => {
    for (const window of consolaWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(IPC_CHANNELS.HARNESS_CHANGED, all);
      }
    }
  });

  ipcMain.handle(IPC_CHANNELS.HARNESS_GET_SNAPSHOT, () => ({
    harnesses: harnesses.getAll(),
    needsImport: !harnesses.hasState(),
  }));

  ipcMain.handle(IPC_CHANNELS.HARNESS_IMPORT, (_event, incoming: Harness[]) =>
    harnesses.importState(incoming),
  );

  ipcMain.handle(IPC_CHANNELS.HARNESS_ADD, (_event, input: NewHarnessFields) =>
    harnesses.addHarness(input),
  );

  ipcMain.handle(IPC_CHANNELS.HARNESS_UPDATE, (_event, id: string, updates: HarnessUpdates) => {
    // Filtering lives in updateFilters.ts, tested there: `archived`,
    // `isBuiltIn`, `id` and `driverId` must never be settable this way, and
    // an explicit `undefined` on binaryPath/configDir must survive as a
    // real "unpin" rather than being dropped.
    harnesses.updateHarness(id, allowedHarnessUpdates(updates));
  });

  ipcMain.handle(IPC_CHANNELS.HARNESS_ARCHIVE, (_event, id: string) =>
    harnesses.archiveHarness(id),
  );

  ipcMain.handle(IPC_CHANNELS.HARNESS_RESTORE, (_event, id: string) =>
    harnesses.restoreHarness(id),
  );

  const worktrees = new WorktreeService();
  worktreeService = worktrees;
  // The remote->path map is only as fresh as the scope list that feeds it.
  workspaces.onChange(() => worktrees.invalidate());

  // A worktree a cleanup rule removed comes back, at its path and commit,
  // when its session opens — and only through here: an Inbox click or an
  // automation run that lands on that folder hands it over first.
  // What cleanup removed and what was rebuilt. Never fatal, like view memory.
  const cleanupHistory = new CleanupHistory(
    new JsonStateFile(path.join(app.getPath('userData'), 'worktree-cleanup-log.json')),
  );
  cleanupHistory.load();
  const removalsWanted = new RemovalsWanted(
    new JsonStateFile<RemovalsWantedStateFile>(
      path.join(app.getPath('userData'), 'worktree-removals-wanted.json'),
    ),
  );
  removalsWanted.load();
  cleanupHistory.onChange(() => {
    for (const window of consolaWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.WORKTREE_CLEANUP_CHANGED);
    }
  });
  const sessionNamesAt = (worktreePath: string) => {
    const named = sessionsNaming(workspaces.getAll(), worktreePath);
    return {
      sessionNames: named.map(({ session }) => session.name),
      workspaceIds: [...new Set(named.map(({ workspace }) => workspace.id))],
    };
  };

  /**
   * The run in history whose own checkout (slice 3-B) is `dir`, by real
   * path, with the person's clone its record names (null when its
   * workspace no longer resolves it).
   */
  const runOwnedRecordAt = (dir: string) => {
    const target = lockKey(dir);
    const run = runStore
      .runs()
      .find(
        (candidate) =>
          candidate.checkout?.kind === 'run-owned' && lockKey(candidate.checkout.cwd) === target,
      );
    if (!run?.checkout) return null;
    const workspace = workspaces
      .getAll()
      .find((candidate) => candidate.id === run.attribution.workspaceId);
    const repo = run.checkout.repo;
    const source = workspace && repo ? worktrees.resolveRepo(workspace, repo) : null;
    return { run, checkout: run.checkout, source };
  };

  const rebuilder = new WorktreeRebuilder({
    lock: worktreePathLock,
    getWorkspaces: () => workspaces.getAll(),
    worktrees,
    clearRemoved: (worktreePath) => workspaces.clearWorktreeRemoved(worktreePath),
    // Slice 3-B (review S3): a run's own checkout comes back from its run's record when no
    // session's names it (a run of only `run:` steps), never anew.
    runRecordAt: (dir) => {
      const found = runOwnedRecordAt(dir);
      const removed = found?.checkout.removed;
      if (!found || !removed || !found.source || !found.checkout.branch) return undefined;
      return {
        path: found.checkout.cwd,
        mainRepo: found.source,
        commit: removed.commit,
        branch: found.checkout.branch,
        keepRef: removed.keepRef,
        // The run's record keeps no trigger; only an ended run's checkout is ever removed.
        trigger: 'run-finished',
        removedAt: Date.parse(removed.at),
        kind: 'run-owned',
        runId: found.run.id,
      };
    },
    clearRunRecord: (runId) => automations.recordCheckoutRemoved(runId, null),
    rebuilt: (removed, result) =>
      cleanupHistory.append({
        action: 'rebuilt',
        tree: removed.path,
        ...sessionNamesAt(removed.path),
        trigger: removed.trigger,
        detail:
          result.kind === 'existed'
            ? 'Found in place when its session opened.'
            : `Rebuilt when its session opened${result.branch ? `, on ${result.branch}` : ', detached'}.`,
      }),
  });
  worktrees.restoreRemoved = (dir) => rebuilder.restoreAt(dir);
  /** Rebuild a removed checkout before a spawn; a failure becomes the pane's notice. */
  const rebuildForLaunch = async (
    workspace: Workspace,
    session: Session,
  ): Promise<string | undefined> => {
    if (!session.removedWorktree) return undefined;
    try {
      return (await rebuilder.ensureCheckout(workspace, session)).notice;
    } catch (error) {
      return describeError(error);
    }
  };

  // A session's conversation runs on the machine host, which main starts now and stops at quit;
  // a window reaches it only through a port main relays (`machineHost/`).
  conversations = setupConversations({
    workspaces,
    harnesses,
    prepareFolder: async (workspace, session) => {
      await rebuilder.ensureCheckout(workspace, session);
    },
    terminalRunning: (instanceId) => terminalManager?.has(instanceId) ?? false,
    // A new conversation opens in the mode the person last chose in a conversation's switcher.
    runtimeMode: () => preferences.get().conversationRuntimeMode,
    // A conversation's own worktrees go where every Consola worktree goes.
    worktreesDir: worktrees.worktreeRoot,
    isManagedPath: (dir) => worktrees.isManagedPath(dir),
    checkoutContext: (folder) => sessionCheckouts.list(folder),
  });
  conversationSignIn = setupConversationSignIn({
    workspaces,
    harnesses,
    terminalRunning: (instanceId) => terminalManager?.has(instanceId) ?? false,
  });

  const inbox = new InboxService({
    getWorkspace: (id) => workspaces.getAll().find((workspace) => workspace.id === id),
    getBoundWorkspaceIds: () =>
      workspaces
        .getAll()
        .filter((workspace) => workspace.provider)
        .map((workspace) => workspace.id),
    resolveDriver: getProviderDriver,
    // Login env plus this account's token — composed in main and only in
    // main, so a token never crosses IPC and never lands in a
    // renderer-bound payload.
    composeEnv: composeProviderEnv,
    broadcast: (snapshot: InboxSnapshot) => {
      for (const window of consolaWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.INBOX_CHANGED, snapshot);
        }
      }
      // The event source: what changed since the last good fetch fires
      // event automations. The poll is the Inbox's own — checking
      // costs no tokens, and no agent ever polls.
      automationService?.observeInbox(toItemSnapshot(snapshot));
    },
  });
  const details = new WorkItemDetailService({
    getWorkspace: (id) => workspaces.getAll().find((workspace) => workspace.id === id),
    resolveDriver: getProviderDriver,
    composeEnv: composeProviderEnv,
  });
  ipcMain.handle(IPC_CHANNELS.INBOX_DETAILS, (_event, id: string, ref: unknown) =>
    details.get(id, ref),
  );
  // A checkout's branch's pull request, for a session linked to none. Main
  // reads the branch from the folder, and the finder asks the provider once
  // per account, repo and branch per Inbox interval. The finder reads the
  // identity on every find, before its cache, so origin's ssh alias is looked
  // up without blocking main and kept per host for the run; after a lookup
  // that failed, the next find asks again.
  const resolveRemote = memoizeRemoteResolver();
  const branchPullRequests = new BranchPullRequestFinder({
    getWorkspace: (id) => workspaces.getAll().find((workspace) => workspace.id === id),
    resolveDriver: getProviderDriver,
    composeEnv: composeProviderEnv,
    readIdentity: (dir) => readBranchIdentity(dir, resolveRemote),
    now: Date.now,
  });
  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_FIND_BRANCH_PULL_REQUEST,
    (_event, workspaceId: unknown, dir: unknown, options: unknown) => {
      const force = (options as { force?: unknown } | null | undefined)?.force;
      return branchPullRequests.find(
        workspaceId,
        dir,
        typeof force === 'boolean' ? { force } : undefined,
      );
    },
  );
  // Images in a work item load through main, as the workspace's account
  // (shared/workItemAssets.ts), and are remembered for the run: avatars
  // repeat on every card. Registered privileged in index.ts.
  const workItemAsset = createWorkItemAssetCache({
    getWorkspace: (id) => workspaces.getAll().find((workspace) => workspace.id === id),
    resolveDriver: getProviderDriver,
    fetch,
  });
  protocol.handle(WORK_ITEM_ASSET_SCHEME, (request) => workItemAsset(request.url));
  ipcMain.handle(
    IPC_CHANNELS.INBOX_MUTATE,
    async (_event, id: string, ref: unknown, action: unknown) => {
      await details.mutate(id, ref, action);
      // A successful write must remain successful even if the subsequent read fails.
      void inbox.refresh(id);
    },
  );
  inboxService = inbox;
  inbox.start();
  onBrowserWindowFocus = () => inbox.onWindowFocus();
  app.on('browser-window-focus', onBrowserWindowFocus);

  // Cached snapshot, or null. Null also kicks a background refresh, so the
  // first Inbox open populates itself through the push channel.
  ipcMain.handle(IPC_CHANNELS.INBOX_GET, (_event, workspaceId: string) => {
    const snapshot = inbox.getSnapshot(workspaceId);
    if (!snapshot) void inbox.refresh(workspaceId);
    return snapshot;
  });

  ipcMain.handle(IPC_CHANNELS.INBOX_REFRESH, (_event, workspaceId: string) =>
    inbox.refresh(workspaceId),
  );

  // Is the provider's CLI installed, and which accounts does its keyring
  // hold? Tokens are deliberately not reachable over IPC. An id this build
  // does not know degrades to an unavailable result, never a rejection —
  // the binding panel renders it like a missing binary.
  ipcMain.handle(IPC_CHANNELS.PROVIDER_PROBE, (_event, id: GitProviderId) => {
    if (!isGitProviderId(id)) {
      return { available: false, accounts: [], error: `Unknown git provider "${String(id)}".` };
    }
    return getProviderDriver(id).probe();
  });

  // Which of these remote repos have a local clone in this workspace's
  // scopes — the Inbox uses it to label buttons ("Review" vs "Clone into
  // scope..."), read-only and token-free.
  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_RESOLVE_REPOS,
    (_event, workspaceId: string, repos: string[]) => {
      const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
      const resolved: Record<string, string | null> = {};
      for (const repo of repos) {
        resolved[repo] = workspace ? worktrees.resolveRepo(workspace, repo) : null;
      }
      return resolved;
    },
  );

  // Start a session from an action. Worktree first, record second; the
  // spawn is third and happens when the renderer mounts the session pane —
  // the same terminal-create path every session uses.
  const launchWorkItemDeps: WorkItemLaunchDeps = {
    getWorkspace: (id) => workspaces.getAll().find((candidate) => candidate.id === id),
    resolveDriver: getProviderDriver,
    createSession: (id, fields) => workspaces.createSession(id, fields),
    resolveRepo: (workspace, repo) => worktrees.resolveRepo(workspace, repo),
    ensureWorktree: (clonePath, item, env) => worktrees.ensureWorktree(clonePath, item, env),
    composeEnv: composeProviderEnv,
    findItem: (id, ref) => inbox.findItem(id, ref),
    restoreGroup: (id, groupId) => workspaces.restoreGroup(id, groupId),
  };
  // Coalesced (not just called directly) so two overlapping launches of the
  // same item and action can never mint two sessions for it — see
  // createLaunchCoalescer's doc comment.
  const launchWorkItem = createLaunchCoalescer(launchWorkItemDeps);
  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_LAUNCH_WORK_ITEM,
    (_event, workspaceId: string, workItem: WorkItemRef, action: WorkItemLaunchAction) => {
      // Shape-validated like WORKSPACE_SESSION_UPDATE's link payload:
      // this one persists workItem into the session record too, and
      // derives a worktree directory name from repo.
      if (!isValidWorkItemRef(workItem)) {
        return { ok: false, reason: 'error', message: 'Invalid work item reference.' };
      }
      // Cheap shape check on the action too — the renderer sends one of
      // two variants and IPC has already stripped TypeScript's types.
      // Exactly one of id/customPrompt, string-typed: the same
      // discriminant resolveAction and workItemActionKey use.
      if (!isValidWorkItemLaunchAction(action)) {
        return { ok: false, reason: 'error', message: 'Invalid launch action.' };
      }
      return launchWorkItem(workspaceId, toWorkItemRef(workItem), action);
    },
  );

  // "Clone into scope..." — the destination the user picked becomes the
  // clone's container. isGitRepo: false is load-bearing: resolveRepo only
  // scans a non-repo scope's children, and the clone lands one level down
  // (destinationDir/<repo-basename>), never at destinationDir itself.
  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_CLONE_REPO,
    async (_event, workspaceId: string, repo: string, destinationDir: string) => {
      const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
      if (!workspace) return { ok: false, error: `Unknown workspace: ${workspaceId}` };
      const result = await cloneWorkspaceRepo(
        {
          resolveDriver: getProviderDriver,
          composeEnv: composeProviderEnv,
          addScope: (id, dirPath) => {
            workspaces.addScope(id, {
              name: path.basename(dirPath),
              path: dirPath,
              isGitRepo: false,
            });
          },
        },
        workspace,
        repo,
        destinationDir,
      );
      // A fresh clone changes what resolveRepo can find, scope or not.
      if (result.ok) worktreeService?.invalidate();
      return result;
    },
  );

  terminalManager = new TerminalManager(() => consolaWindows());
  const manager = terminalManager;
  shellManager = new ShellManager();
  const shells = shellManager;
  // Whether the asking window holds the workspace, as a window the workspace
  // moved to does before it has shown the session's terminal.
  const windowHolds = (sender: Electron.WebContents, workspaceId: string): boolean => {
    const window = BrowserWindow.fromWebContents(sender);
    return !!window && getWorkspaceFor(window) === workspaceId;
  };
  // Attaching or restarting makes the window the shell's owner, the one
  // whose input it takes and to which it sends its output, so only a window
  // that holds the session's workspace may: never another, by instance id.
  // Checked before a removed worktree is rebuilt, and again after.
  const shellCwd = async (sender: Electron.WebContents, instanceId: string): Promise<string> => {
    const held = () => {
      const found = findSessionByInstanceId(workspaces.getAll(), instanceId);
      if (!found) throw new Error('Session no longer exists.');
      if (!windowHolds(sender, found.workspace.id)) {
        throw new Error('This window does not show that session.');
      }
      return found;
    };
    let located = held();
    // A shell opened beside a session whose worktree was removed puts it
    // back first, as opening the session does.
    if (located.session.removedWorktree) {
      await rebuilder.ensureCheckout(located.workspace, located.session);
      located = held();
    }
    // Nothing starts in a run's own checkout whose git folder changed (slice 3-B, review NB1).
    const refused = runCheckoutSpawnRefusal(located.session, worktrees.worktreeRoot);
    if (refused) throw new Error(refused);
    // Beside the agent, in whichever checkout it works — one it moved
    // itself into included — rather than where it was launched.
    const cwd = checkoutPathForSession(located.workspace, located.session);
    if (!cwd) throw new Error('Session has no working directory.');
    return cwd;
  };
  // Every terminal of a session is resolved as its first always was: the
  // session by its instance id, its folder and a removed worktree's rebuild
  // by `shellCwd`, so a second terminal starts exactly where the first would.
  const shellOptions = (options: ShellOptions): ShellOptions => {
    if (!isTerminalId(options?.terminalId)) throw new Error('Invalid terminal id.');
    return options;
  };
  // Listing what runs in a shell and closing it are taken from a window that
  // holds the session's workspace, or from the shell's owner (`ShellManager`).
  const holdsSession = (sender: Electron.WebContents, instanceId: string): boolean => {
    const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
    return !!located && windowHolds(sender, located.workspace.id);
  };
  ipcMain.handle(IPC_CHANNELS.SHELL_ATTACH, async (event, options: ShellOptions) => {
    const checked = shellOptions(options);
    return shells.attach(checked, await shellCwd(event.sender, checked.instanceId), event.sender);
  });
  ipcMain.handle(IPC_CHANNELS.SHELL_RESTART, async (event, options: ShellOptions) => {
    const checked = shellOptions(options);
    return shells.restart(checked, await shellCwd(event.sender, checked.instanceId), event.sender);
  });
  ipcMain.on(IPC_CHANNELS.SHELL_INPUT, (event, id: string, terminalId: string, data: string) =>
    shells.input(id, terminalId, data, event.sender),
  );
  ipcMain.on(
    IPC_CHANNELS.SHELL_RESIZE,
    (event, id: string, terminalId: string, cols: number, rows: number) =>
      shells.resize(id, terminalId, cols, rows, event.sender),
  );
  ipcMain.handle(IPC_CHANNELS.SHELL_PROCESSES, (event, id: string, terminalId: string) =>
    shells.processes(id, terminalId, event.sender, holdsSession(event.sender, id)),
  );
  ipcMain.handle(
    IPC_CHANNELS.SHELL_CLOSE,
    (event, id: string, terminalId: string, expected: unknown) => {
      // The commands the person was shown (`commandOf`), or null for a close
      // that ends whatever runs: a list too long, or not a list of strings
      // each short enough, is refused before main reads anything.
      const shown = expected === null ? null : isShownCommands(expected) ? expected : undefined;
      if (shown === undefined) throw new Error('Invalid process list.');
      return shells.close(id, terminalId, shown, event.sender, holdsSession(event.sender, id));
    },
  );

  // With no windows open on macOS the app is still alive and sessions are
  // still running. The badge is the only thing that says so.
  // One derivation of what needs the person, asked by the badge, the MCP
  // tools and (pushed, coalesced) every window. The badge counts
  // `needs-attention` only, a run waiting for approval included: a badge that
  // counted finished work would stop meaning "come here now". Each broadcast
  // carries the ledger record of the sessions it changes, so a window's
  // "Working" counts from the turn's start, not from when the session was made.
  const attention = new AttentionService({ recordOf: (key) => attentionLedger.get(key) });
  // What an agent CLI's own hooks say, as one more input to that derivation:
  // they never write a status. The screen heuristic runs regardless.
  const hookSignals = new HookSignals();
  const attentionEndpoint = new AttentionEndpoint((instanceId, signal) => {
    hookSignals.apply(instanceId, signal);
    hookFanOut(instanceId, signal);
  });
  manager.attentionEndpoint = attentionEndpoint;
  // A conversation on the machine host never gets a terminal, from a pane or from main (42.39).
  manager.refuseLaunch = (instanceId) =>
    findSessionByInstanceId(workspaces.getAll(), instanceId)?.session.onMachineHost
      ? "This session's conversation runs on the Mac's machine host, not in a terminal."
      : null;
  app.on('will-quit', () => attentionEndpoint.close());
  // A conversation on the machine host has no screen and no hooks: main follows its thread, which
  // says where its turn stands (42.38). The same receivers hear it as hear a terminal's steady
  // status, and every read of a session's status prefers it (`sessionStatus`).
  const conversationAttention = new ConversationAttention({
    getWorkspaces: () => workspaces.getAll(),
    emit: (instanceId, status) => {
      turnActivity.statusChanged(instanceId, status);
      attentionSessions.statusChanged(instanceId, status);
      usageLimitService?.statusChanged(instanceId, status);
    },
    usageLimits: {
      threadStopped: (instanceId, stop) => usageLimitService?.threadStopped(instanceId, stop),
      threadCleared: (instanceId) => usageLimitService?.threadCleared(instanceId),
    },
    snoozer: {
      turnFailed: (sessionId, info) => snoozer?.turnFailed(sessionId, info),
      personActed: (instanceId) => snoozer?.personActed(instanceId),
    },
    namer: {
      conversationChanged: (sessionId, facts) => sessionNamer.conversationChanged(sessionId, facts),
    },
    // Git state belongs to the checkout the thread edits: its own worktree, or the session's
    // folder, which clears the record (`recordAgentCwd`, still its one writer).
    folder: {
      moved: (sessionId, worktreePath) => {
        const located = findSessionById(workspaces.getAll(), sessionId);
        if (!located?.session.onMachineHost) return;
        const reported = worktreePath ?? sessionFolder(located.workspace, located.session);
        if (!reported) return;
        try {
          workspaces.recordAgentCwd(located.workspace.id, sessionId, reported);
        } catch (error) {
          // Runs from a follower's reading, where a throw would be uncaught.
          console.error('Could not record where a conversation works:', error);
        }
      },
    },
  });
  const attentionSessions = new SessionSource({
    hookInputs: (instanceId) => hookSignals.get(instanceId),
    getWorkspaces: () => workspaces.getAll(),
    terminalStatus: (instanceId) => steadySessionStatus(instanceId),
    ledger: attentionLedger,
    isViewedInFocusedWindow: (instanceId) => viewing.isViewedInFocusedWindow(instanceId),
    // An open automation run keeps the session it uses from being settled.
    heldSessionIds: () => new Set(attention.holds().keys()),
    // A new question ends a snooze before anything derives from it.
    hands: {
      // A conversation's thread says when its question was asked (42.38), so one the person
      // snoozed at is not taken for new when main follows the thread again after a restart.
      raised: (instanceId) =>
        snoozer?.raisedHand(instanceId, conversationAttention.askedAt(instanceId)),
      lowered: (instanceId) => snoozer?.loweredHand(instanceId),
    },
  });
  // Looking at a finished session is what clears `done`. Main decides what
  // looking means: a window must be focused as well as showing it.
  const viewing = new ViewingTracker((instanceId) => {
    const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
    if (located) attentionSessions.markSeen(located.session.id);
  });
  const watchedSenders = new Set<number>();
  const watch = (sender: Electron.WebContents) => {
    if (watchedSenders.has(sender.id)) return;
    watchedSenders.add(sender.id);
    const { id } = sender;
    sender.once('destroyed', () => {
      watchedSenders.delete(id);
      viewing.closed(id);
    });
  };
  ipcMain.handle(IPC_CHANNELS.ATTENTION_SNAPSHOT, (): AttentionState => {
    const derived = attention.snapshot();
    return {
      records: attentionLedger.snapshot(),
      attention: Object.fromEntries(derived),
      snoozes: Object.fromEntries(attention.snoozes(derived)),
    };
  });
  ipcMain.on(IPC_CHANNELS.ATTENTION_VIEWING, (event, instanceId: unknown) => {
    watch(event.sender);
    viewing.viewing(event.sender.id, typeof instanceId === 'string' ? instanceId : null);
  });
  ipcMain.on(IPC_CHANNELS.ATTENTION_FOCUSED, (event, focused: unknown) => {
    watch(event.sender);
    viewing.focused(event.sender.id, focused === true);
  });
  attention.register(attentionSessions);

  // A settled session that never got a message is deleted rather than kept on
  // the shelf, where it would only be an empty row. Its CLI's own transcript
  // says whether it ever got one. One with a browser tab on an address was
  // used all the same, and is kept.
  const emptySessions = new EmptySessionReaper({
    getWorkspaces: () => workspaces.getAll(),
    attention: () => attention.snapshot(),
    isShown: (instanceId) => viewing.isShown(instanceId),
    hasFirstMessage: async (session) => {
      // Without its harness record there is no saying where the transcript is.
      const harness = harnesses.getAll().find((candidate) => candidate.id === session.harnessId);
      if (!harness) return null;
      const fields = harnessLaunchFields(harness);
      const driver = getDriver(fields.driverId);
      if (!driver.readFirstPrompt) return null;
      const first = await driver.readFirstPrompt(toHarnessConfig(fields), session.claudeSessionId);
      return first !== null;
    },
    // As a person's delete, so the "you delete the session" rule decides the worktree.
    remove: async (workspace, session) => {
      const remove = () => sessionRemover.remove(workspace.id, session);
      if (!worktreeCleanupService) return remove();
      // What happens to a worktree is in the cleanup history; no window asked to hear it.
      await worktreeCleanupService.deleteForPerson(workspace, session, remove, () => {});
    },
    // A session the person only browsed in was used: its tabs keep it. Null,
    // keeping every session, while the stored tab list is known to be wrong.
    browserTabs: (session) => browser.storedTabsFor(session.id),
  });
  /** A hand settle, with what it shelved that never got a message deleted instead. */
  const removingEmpty = async <T extends SettleResult | SettleBatchResult>(
    result: T,
  ): Promise<T> => {
    let removed: string[];
    try {
      removed = await emptySessions.settled(Object.keys(result.memento));
    } catch (error) {
      // The settle itself stands: it is the shelf, with its Undo, rather than nothing.
      console.error('Could not remove empty settled sessions:', error);
      return result;
    }
    if (removed.length === 0) return result;
    const memento = { ...result.memento };
    for (const id of removed) delete memento[id];
    return { ...result, memento, removed };
  };

  // Old, idle work leaves the list on its own — and the first time it does,
  // every window is told what happened (the renderer reads `pendingAutoSettle`).
  const settler = new AutoSettler({
    getWorkspaces: () => workspaces.getAll(),
    attention: () => attention.snapshot(),
    heldSessionIds: () => new Set(attention.holds().keys()),
    isShown: (instanceId) => viewing.isShown(instanceId),
    ledger: attentionLedger,
    preferences,
    changed: () => attentionSessions.refresh(),
    onWindowReport: (listener) => viewing.onReport(listener),
    swept: () =>
      void emptySessions
        .sweep()
        .catch((error: unknown) =>
          console.error('Could not remove empty settled sessions:', error),
        ),
  });
  autoSettler = settler;

  // Parks sessions until a time, and brings them back when it comes or when
  // they need the person sooner. The only writer of the ledger's snooze fields.
  const sessionSnoozer = new Snoozer({
    getWorkspaces: () => workspaces.getAll(),
    ledger: attentionLedger,
    attention: () => attention.snapshot(),
    isViewedInFocusedWindow: (instanceId) => viewing.isViewedInFocusedWindow(instanceId),
    isAsking: (instanceId) => attentionSessions.isAsking(instanceId),
    preferences,
    changed: () => attentionSessions.refresh(),
  });
  snoozer = sessionSnoozer;
  // A laptop asleep past a snooze's time wakes into it: check at once.
  onSnoozeResume = () => {
    sessionSnoozer.recheck();
    usageLimitService?.recheck();
  };
  powerMonitor.on('resume', onSnoozeResume);
  // Quitting stops terminals, and their exits are not failures to wake for.
  app.once('before-quit', () => sessionSnoozer.stop());
  let sweptDays = preferences.get().autoSettleDays;
  preferences.onChange((next) => {
    for (const window of consolaWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.PREFERENCES_CHANGED, next);
    }
    // A threshold the person just changed applies now, not in five minutes.
    if (next.autoSettleDays !== sweptDays) {
      sweptDays = next.autoSettleDays;
      settler.sweep();
    }
  });
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_GET, () => preferences.get());
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_AUTO_SETTLE_DAYS, (_event, days: unknown) => {
    if (typeof days === 'number') preferences.setAutoSettleDays(days);
  });
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_ACKNOWLEDGE_AUTO_SETTLE, () =>
    preferences.acknowledgeAutoSettle(),
  );
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_WORKTREE_CLEANUP, (_event, rules: unknown) =>
    preferences.setWorktreeCleanup(rules),
  );
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_LINK_TARGET, (_event, target: unknown) =>
    preferences.setLinkTarget(target),
  );
  ipcMain.handle(
    IPC_CHANNELS.PREFERENCES_SET_BROWSER_DEFAULT_VIEWPORT,
    (_event, viewport: unknown) => preferences.setBrowserDefaultViewport(viewport),
  );
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_AUTO_SHOW_BROWSER, (_event, on: unknown) =>
    preferences.setAutoShowBrowser(on),
  );
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_BROWSER_DEFAULT_ZOOM, (_event, zoom: unknown) =>
    preferences.setBrowserDefaultZoom(zoom),
  );
  ipcMain.handle(
    IPC_CHANNELS.PREFERENCES_SET_BROWSER_DEFAULT_APPEARANCE,
    (_event, appearance: unknown) => preferences.setBrowserDefaultAppearance(appearance),
  );
  /** The cleanup rules that apply in a workspace now: its own, none, or the global ones. */
  const cleanupRulesFor = (workspace: Workspace) =>
    effectiveWorktreeCleanup(preferences.get().worktreeCleanup, workspace.worktreeCleanup);
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_SNOOZE_PRESETS, (_event, presets: unknown) =>
    preferences.setSnoozePresets(presets),
  );
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_SNOOZE_AT_USAGE_LIMIT, (_event, on: unknown) => {
    if (typeof on === 'boolean') preferences.setSnoozeAtUsageLimit(on);
  });
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_CONVERSATION_RUNTIME_MODE, (_event, mode: unknown) =>
    preferences.setConversationRuntimeMode(mode),
  );
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_AGENT_BROWSER_ACCESS, (_event, on: unknown) =>
    preferences.setAgentBrowserAccess(on),
  );
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_BROWSER_SEARCH_ENGINE, (_event, engine: unknown) =>
    preferences.setBrowserSearchEngine(engine),
  );
  ipcMain.handle(IPC_CHANNELS.PREFERENCES_SET_BROWSER_CUSTOM_SEARCH_URL, (_event, url: unknown) =>
    preferences.setBrowserCustomSearchUrl(url),
  );

  const withWorkspace =
    <T>(empty: T, run: (workspace: Workspace, sessionId: string) => T) =>
    (_event: Electron.IpcMainInvokeEvent, workspaceId: unknown, sessionId: unknown): T => {
      if (typeof workspaceId !== 'string' || typeof sessionId !== 'string') return empty;
      const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
      if (!workspace) return empty;
      const result = run(workspace, sessionId);
      // Settling ends a snooze: the timer waits for the next one instead.
      snoozer?.rearm();
      attentionSessions.refresh();
      return result;
    };
  const settleOne = withWorkspace<SettleResult>(
    { settled: false, memento: {} },
    (workspace, sessionId) =>
      settleAndVerify(
        workspace,
        sessionId,
        attentionLedger,
        () => attentionSessions.read(),
        Date.now(),
      ),
  );
  ipcMain.handle(IPC_CHANNELS.ATTENTION_SETTLE, (event, workspaceId: unknown, sessionId: unknown) =>
    removingEmpty(settleOne(event, workspaceId, sessionId)),
  );
  ipcMain.handle(
    IPC_CHANNELS.ATTENTION_UNSETTLE,
    withWorkspace<SettleMemento>({}, (workspace, sessionId) =>
      unsettleSession(workspace, sessionId, attentionLedger, Date.now()),
    ),
  );
  ipcMain.handle(IPC_CHANNELS.ATTENTION_RESTORE, (_event, memento: unknown) => {
    if (typeof memento !== 'object' || memento === null) return;
    attentionLedger.restore(memento as SettleMemento);
    // An undo can put a snooze back, or take one away.
    sessionSnoozer.rearm();
    attentionSessions.refresh();
  });

  // Which sessions stopped on a usage limit, and when each resets, as its
  // harness's own CLI says. The CLI is asked, never the screen.
  const harnessLimits = new HarnessLimitsCache();
  const harnessTarget = (harnessId: string | undefined): HarnessTarget => {
    const fields = harnessLaunchFields(
      harnesses.getAll().find((candidate) => candidate.id === harnessId),
    );
    return {
      harnessId: harnessId ?? 'default',
      driver: getDriver(fields.driverId),
      config: toHarnessConfig(fields),
    };
  };
  const usageLimits = new UsageLimitService({
    getWorkspaces: () => workspaces.getAll(),
    harnessOf: (session) => harnessTarget(session.harnessId),
    cache: harnessLimits,
    snoozer: sessionSnoozer,
    // The steady status, as attention reads it: a flicker is not coming to rest.
    terminalStatus: (instanceId) => steadySessionStatus(instanceId),
    file: new JsonStateFile<UsageLimitsStateFile>(
      path.join(app.getPath('userData'), 'usage-limits.json'),
    ),
    // "Resume at reset": the person's own resume of the run their conversation stopped on,
    // sent through main's follower once the limit reset. Only while that run is still the
    // thread's latest stop and the conversation is at rest (no turn, no question waiting); the
    // orchestrator checks both again. Not now, it is tried again when the conversation is read.
    resume: async (sessionId, runId) => {
      const followers = conversations?.followers;
      const facts = followers?.facts(sessionId) ?? null;
      if (!followers || facts === null) return 'wait';
      if (facts.limitStop?.runId !== runId) return 'stale';
      if (facts.status !== 'ready') return 'wait';
      return (await followers.resumeAfterLimit(sessionId, runId)) ? 'sent' : 'wait';
    },
    // Settled, as main derives it (by hand or by auto-settle): such a conversation is not resumed.
    settled: (sessionId) => attention.get(sessionId) === 'settled',
  });
  usageLimitService = usageLimits;
  usageLimits.load();
  usageLimits.onChange((state) => {
    for (const window of consolaWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.USAGE_LIMITS_CHANGED, state);
    }
  });
  ipcMain.handle(IPC_CHANNELS.USAGE_LIMITS_SNAPSHOT, (): UsageLimitsState => usageLimits.state());
  ipcMain.handle(
    IPC_CHANNELS.USAGE_LIMITS_RESUME_AT_RESET,
    (_event, workspaceId: unknown, sessionId: unknown, on: unknown): ResumeAtResetAnswer => {
      if (
        typeof workspaceId !== 'string' ||
        typeof sessionId !== 'string' ||
        typeof on !== 'boolean'
      ) {
        return { ok: false, reason: 'That is not a session.' };
      }
      const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
      if (!workspace?.sessions.some((session) => session.id === sessionId)) {
        return { ok: false, reason: 'It no longer exists.' };
      }
      return usageLimits.resumeAtReset(sessionId, on);
    },
  );
  workspaces.onChange(() => usageLimits.sync());
  const limitResetFor = (sessionId: string) => usageLimits.resetFor(sessionId);

  /** A batch request's session ids, or null when the payload is not one. */
  const idList = (value: unknown): string[] | null =>
    Array.isArray(value) && value.every((id) => typeof id === 'string') ? value : null;
  const emptyBatch: BatchResult = { applied: [], refused: [], memento: {} };
  ipcMain.handle(
    IPC_CHANNELS.ATTENTION_SNOOZE,
    (_event, workspaceId: unknown, sessionIds: unknown, when: unknown): SnoozeBatchResult => {
      const ids = idList(sessionIds);
      if (typeof workspaceId !== 'string' || !ids) return { ...emptyBatch, until: null };
      const snoozeWhen = when as SnoozeWhen | null;
      // A reset time is main's to know: the renderer only says "until it resets".
      if (snoozeWhen && 'untilLimitResets' in snoozeWhen && snoozeWhen.untilLimitResets === true) {
        return sessionSnoozer.snooze(workspaceId, ids, (rootId) => limitResetFor(rootId), {
          by: 'person',
          reason: 'usage-limit',
        });
      }
      const until = snoozeWhen && 'until' in snoozeWhen ? snoozeWhen.until : undefined;
      if (typeof until !== 'number' || !Number.isFinite(until)) {
        return { ...emptyBatch, until: null };
      }
      return sessionSnoozer.snooze(workspaceId, ids, until, { by: 'person' });
    },
  );
  /** A batch run against one workspace, then the derivation told and the snooze timer re-armed. */
  const inWorkspace =
    (run: (workspace: Workspace, ids: string[]) => BatchResult) =>
    (_event: Electron.IpcMainInvokeEvent, workspaceId: unknown, sessionIds: unknown) => {
      const ids = idList(sessionIds);
      const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
      if (!workspace || !ids) return emptyBatch;
      const result = run(workspace, ids);
      // Settling ends a snooze, and its undo can bring one back.
      sessionSnoozer.rearm();
      attentionSessions.refresh();
      return result;
    };
  const settleSeveral = inWorkspace((workspace, ids) =>
    settleMany(workspace, ids, attentionLedger, () => attentionSessions.read(), Date.now()),
  );
  ipcMain.handle(
    IPC_CHANNELS.ATTENTION_SETTLE_MANY,
    (event, workspaceId: unknown, sessionIds: unknown): Promise<SettleBatchResult> =>
      removingEmpty<SettleBatchResult>(settleSeveral(event, workspaceId, sessionIds)),
  );
  ipcMain.handle(
    IPC_CHANNELS.ATTENTION_UNSETTLE_MANY,
    inWorkspace((workspace, ids) => unsettleMany(workspace, ids, attentionLedger, Date.now())),
  );
  ipcMain.handle(
    IPC_CHANNELS.ATTENTION_WAKE,
    (_event, workspaceId: unknown, sessionIds: unknown): BatchResult => {
      const ids = idList(sessionIds);
      if (typeof workspaceId !== 'string' || !ids) return emptyBatch;
      return sessionSnoozer.wake(workspaceId, ids, { by: 'person' });
    },
  );
  // The steady status first: a turn boundary can release a status it was
  // holding back, and the attention read that follows should see it.
  hookSignals.subscribe((instanceId) => {
    steadyStatus.hookChanged(instanceId);
    attentionSessions.hookChanged(instanceId);
  });
  workspaces.onChange(() => attentionSessions.refresh());
  attention.onChange((change) => {
    for (const window of consolaWindows()) {
      if (!window.isDestroyed()) window.webContents.send(IPC_CHANNELS.ATTENTION_CHANGED, change);
    }
    if (typeof app.setBadgeCount === 'function') app.setBadgeCount(attention.needsAttentionCount());
  });

  const notificationPolicy = new NotificationPolicy();

  // Turns starting and finishing are the activity worth remembering. The
  // terminal knows its per-launch instance; the ledger only knows sessions.
  const turnActivity = new TurnActivity(attentionLedger, (instanceId) => {
    const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
    return located
      ? { sessionId: located.session.id, workspaceId: located.workspace.id }
      : undefined;
  });
  // Attention is decided from the steady status, not the terminal's own:
  // output flow flickers, and each flicker would move a row between
  // sections and count as activity (see `SteadyStatus`). Writing
  // `finishedAt` is SessionSource's and `lastActiveAt` TurnActivity's: two
  // receivers, because they own different fields and nothing is written twice.
  const steadyStatus = new SteadyStatus({
    turn: (instanceId) => hookSignals.get(instanceId)?.turn,
    emit: (instanceId, status) => {
      turnActivity.statusChanged(instanceId, status);
      attentionSessions.statusChanged(instanceId, status);
      // A limited session at rest may be parked until its reset.
      usageLimitService?.statusChanged(instanceId, status);
    },
  });
  /** What attention reads for a terminal. A terminal that is gone is exited, whatever was last shown. */
  const steadySessionStatus = (instanceId: string): TerminalStatus => {
    const live = sessionStatus(instanceId);
    return live === 'exited' ? live : (steadyStatus.get(instanceId) ?? live);
  };
  // The person acting on a prompt is output starting again; that ends what a
  // hook said. Before the steady status, which reads what the hooks say.
  manager.addStatusListener((instanceId, status) => {
    hookSignals.statusChanged(instanceId, status);
    steadyStatus.observe(instanceId, status);
  });

  // Names sessions from main, so a title lands whichever pane is on screen.
  // Every edge is fed in: the namer decides which ones matter.
  const sessionNamer = new SessionNamer({
    getWorkspaces: () => workspaces.getAll(),
    getHarnesses: () => harnesses.getAll(),
    updateSession: (workspaceId, sessionId, updates) =>
      workspaces.updateSession(workspaceId, sessionId, updates),
    getDriver,
    modelInfo: async (harness, model) => {
      try {
        const result = await harnessCapabilitiesCache.get(
          getDriver(harness.driverId),
          toHarnessConfig(launchFieldsFor(harness)),
        );
        return result.supported ? result.models.find((entry) => entry.value === model) : undefined;
      } catch {
        return undefined;
      }
    },
  });
  manager.addStatusListener((instanceId, status) => sessionNamer.statusChanged(instanceId, status));
  // Every conversation main follows on the machine host, as its follower reads it.
  conversations?.followers.onFacts((sessionId, facts, since) => {
    conversationAttention.facts(sessionId, facts, since);
    // A resume at a limit's reset that could not be sent then may be sent now.
    if (facts !== null) usageLimitService?.conversationRead(sessionId);
  });
  // A notice on screen prompts a read of the harness's limits.
  manager.addLimitNoticeListener((instanceId, showing) =>
    usageLimitService?.noticeChanged(instanceId, showing),
  );

  /**
   * What a hook says beyond the screen's state, to whoever acts on it: a turn
   * that failed ends a snooze, and one that stopped on a usage limit does too
   * unless the person asked to sit limits out.
   */
  function hookFanOut(instanceId: string, signal: AttentionSignal): void {
    if (signal.kind === 'turn-ended' || signal.kind === 'limit-over') {
      usageLimitService?.hookCleared(instanceId);
      return;
    }
    if (signal.kind !== 'turn-failed') return;
    // The usage-limit service tells the Snoozer once it has recorded the stop.
    if (signal.limit) {
      usageLimitService?.hookStopped(instanceId);
      return;
    }
    const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
    if (located) snoozer?.turnFailed(located.session.id, { at: Date.now() });
  }

  /**
   * What every attention source knows about a terminal's current process,
   * dropped when that process is gone for good — the terminal destroyed, or
   * moved onto another harness, whose CLI says nothing about the last one's
   * held turns or open menus.
   */
  const forgetTerminalAttention = (instanceId: string) => {
    turnActivity.forget(instanceId);
    hookSignals.forget(instanceId);
    steadyStatus.forget(instanceId);
    attentionSessions.forget(instanceId);
  };

  // The fourth attention altitude: session dot → group count → switcher dot
  // → OS notification. Rings only for a session hitting needs-attention
  // while no Consola window is focused; the Inbox never notifies — only
  // terminals emit status. Clicking lands on the right window and session.
  // Driven by the attention edge, not the terminal's status: a hook can say a
  // session needs the person when its screen shows nothing recognisable, and
  // that is exactly when the person is likely to be elsewhere.
  attention.onChange((change) => {
    const ringing = sessionsToNotify(
      change,
      notificationPolicy,
      getFocusedConsolaWindow() !== null,
    );
    for (const sessionId of ringing) {
      if (!Notification.isSupported()) continue;

      const located = findSessionById(workspaces.getAll(), sessionId);
      if (!located) continue;

      // An automation's session waits for nothing but the person: say who
      // started it. Consola never answers a menu itself.
      const started = located.session.automation;
      const notification = new Notification({
        title: `${located.session.name || 'A session'} needs you — ${located.workspace.name}`,
        body: started
          ? `${started.name} started it, and it is waiting for you. Click to open it in Consola.`
          : 'Click to open it in Consola.',
      });
      notification.on('click', () => {
        focusOrCreate(located.workspace.id, viewMemoryPort(), located.session.id);
      });
      notification.show();
    }
  });

  // An automation session's unattended turn ending is its run finishing:
  // the findings are there, or the reason it stopped is.
  manager.addExitListener((instanceId, info) => {
    if (!info.unattended) return;
    const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
    if (!located) return;
    const ended = automationService?.turnEnded(located.session.id, {
      exitCode: info.exitCode,
      lastLine: info.lastLine,
      stopped: info.stopped,
      ...(info.report ? { report: toTurnReportView(info.report) } : {}),
    });
    // Work that completed is a result nobody has looked at: the session is done, not merely exited.
    if (ended?.completed) attentionSessions.runCompleted(instanceId);
    // "Its automation run ended" may now apply; a little later, once it has settled.
    worktreeSweeper?.kick(RUN_ENDED_DEBOUNCE_MS);
  });
  // A step's reporting turn says which model it runs and which servers it
  // loaded as it starts: the engine records the model and checks the servers
  // its agent needs, stopping the turn at once when one is missing.
  manager.addTurnInitListener((instanceId, init) => {
    const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
    if (!located) return;
    automationService?.turnStarted(located.session.id, toTurnInitView(init));
  });
  // A CLI that quits on an error needs the person: it ends a snooze. Exit 0
  // never does (it covers /exit, Ctrl+C and a death by signal), nor a turn
  // Consola stopped, nor a failed resume, which retries without exiting.
  manager.addExitListener((instanceId, info) => {
    if (info.exitCode === 0 || info.stopped) return;
    const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
    if (located) snoozer?.turnFailed(located.session.id, { at: Date.now() });
  });

  // An agent can move itself into another checkout (Claude's EnterWorktree)
  // and git state belongs to the checkout it edits, so the record follows
  // wherever its CLI says it went.
  manager.onWorkingDirectory = (instanceId, cwd) => {
    const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
    if (!located) return;
    try {
      workspaces.recordAgentCwd(located.workspace.id, located.session.id, cwd);
    } catch (error) {
      // Runs from a terminal's poll, where a throw would be uncaught.
      // The record keeps its last checkout; the next move tries again.
      console.error('Could not record where a session works:', error);
    }
  };

  // Sessions born without a pane: fan-out (and, in Phase 3, conductors).
  const launcher = new SessionLauncher(workspaces, harnesses, manager);
  launcher.prepareCheckout = (workspace, session) => rebuilder.ensureCheckout(workspace, session);
  // A full-tools continuation's first spawn asks too (the 3-B code review's F11).
  launcher.spawnRefusal = (session) => runCheckoutSpawnRefusal(session, worktrees.worktreeRoot);

  // An action run in a work-item session that already exists — a follow-up
  // pass on the same job, in the same tab. Coalesced per session and
  // action, so a double-click cannot replace a conversation twice.
  const runActionInSession = createRunInSessionCoalescer({
    getWorkspace: (id) => workspaces.getAll().find((candidate) => candidate.id === id),
    resolveDriver: getProviderDriver,
    findItem: (id, ref) => inbox.findItem(id, ref),
    runInSession: (workspaceId, sessionId, prompt, conversation) =>
      launcher.runInSession(workspaceId, sessionId, prompt, conversation),
  });
  ipcMain.handle(
    IPC_CHANNELS.PROVIDER_RUN_ACTION_IN_SESSION,
    (_event, workspaceId: unknown, sessionId: unknown, actionId: unknown) => {
      if (
        typeof workspaceId !== 'string' ||
        typeof sessionId !== 'string' ||
        typeof actionId !== 'string'
      ) {
        return { ok: false, message: 'Invalid request.' };
      }
      return runActionInSession(workspaceId, sessionId, actionId);
    },
  );

  // The same derivation the terminal:status event promotes, from the same
  // flags — so what a tool sees and what the fleet UI shows can never
  // disagree. A terminal that is gone (never mounted, or closed) is exited.
  const sessionStatus = (instanceId: string): TerminalStatus => {
    // A conversation's status is its thread's (42.38); it never has a terminal.
    const conversation = conversationAttention.status(instanceId);
    if (conversation !== undefined) return conversation;
    const terminal = manager.get(instanceId);
    if (!terminal) return 'exited';
    return deriveTerminalStatus({
      busy: terminal.busy(),
      awaitingConfirmation: terminal.awaitingConfirmation(),
      exited: terminal.hasClaudeExited(),
    });
  };

  // A conductor's group tools: spawn, prompt and observe its workers.
  const conductorTools = new ConductorTools({
    getWorkspaces: () => workspaces.getAll(),
    launchSession: (workspaceId, fields) => launcher.launchSession(workspaceId, fields),
    queuePrompt: (instanceId, prompt) => {
      // A conversation takes it through main's follower, queued behind whatever runs (42.38).
      const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
      if (located?.session.onMachineHost) {
        return conversations?.followers.send(located.session.id, prompt) ?? false;
      }
      const terminal = manager.get(instanceId);
      if (!terminal || terminal.hasClaudeExited()) return false;
      terminal.queuePrompt(prompt);
      return true;
    },
    getStatus: sessionStatus,
  });

  // Removing Consola's worktrees: one decision and one executor behind the
  // cleanup tools, the sweep and the delete dialog.
  const worktreeCleanup = new WorktreeCleanupService({
    getWorkspaces: () => workspaces.getAll(),
    status: sessionStatus,
    isShown: (instanceId) => viewing.isShown(instanceId),
    // Main follows every conversation it opened until Consola quits, and windows reconnect to
    // theirs: the sweep leaves an open one's worktree until a restart.
    isOpenOnHost: (session) => conversations?.service.isOpenOnHost(session.id) ?? false,
    heldSessionIds: () => new Set(attention.holds().keys()),
    // A run parked at a gate holds its checkout with no process and settled sessions (3-A code
    // review S1). Read at call time, once the runner below exists.
    runHolds: (tree) => treeHeldByRun(tree, automations.heldCheckouts(), worktrees),
    lastActiveAt: (session) => activityOf(session, attentionLedger.get(session.id)),
    ownProcessIds: (sessions) => {
      const agents = new Set<number>();
      const shellPids = new Set<number>();
      for (const session of sessions) {
        const agent = manager.get(session.instanceId)?.pid();
        if (agent !== undefined) agents.add(agent);
        for (const shell of shells.pids(session.instanceId)) shellPids.add(shell);
      }
      return { agents, shells: shellPids };
    },
    worktrees,
    processes: new ProcessCwdIndex(),
    lock: worktreePathLock,
    stop: (session) => sessionRemover.stop(session),
    recordRemoved: (entries) => workspaces.recordWorktreesRemoved(entries),
    clearRemoved: (worktreePath) => workspaces.clearWorktreeRemoved(worktreePath),
    // Slice 3-B (review S3): a run's own checkout's removal is recorded on its run too.
    recordRunCheckoutRemoved: (runId, removed) => automations.recordCheckoutRemoved(runId, removed),
    rules: {
      rulesFor: cleanupRulesFor,
      // The shelf's own clock: when it went there, if it reads settled now.
      settledAt: (session) =>
        attention.get(session.id) === 'settled'
          ? (attentionLedger.get(session.id)?.settledAt ?? null)
          : null,
      runEndedAt: (session) => {
        const run = session.automation && runStore.get(session.automation.runId);
        if (!run) return undefined;
        if (!TERMINAL_RUN_STATUSES.includes(run.status)) return null;
        const ended = Date.parse(run.finishedAt ?? run.updatedAt);
        return Number.isFinite(ended) ? ended : null;
      },
      // Slice 3-B (plan Call 11): a run's own checkout is recognised by its run record first.
      runOwnedOf: (tree) => {
        const found = runOwnedRecordAt(tree);
        if (!found) return null;
        const { run } = found;
        const ended = Date.parse(run.finishedAt ?? run.updatedAt);
        return {
          runId: run.id,
          source: found.source,
          endedAt: !TERMINAL_RUN_STATUSES.includes(run.status)
            ? null
            : Number.isFinite(ended)
              ? ended
              : null,
          ...(run.attribution.workspaceId ? { workspaceId: run.attribution.workspaceId } : {}),
        };
      },
    },
    pullRequests: {
      driverFor: (workspace) => {
        if (!workspace.provider) return null;
        try {
          return getProviderDriver(workspace.provider.id);
        } catch {
          return null;
        }
      },
      composeEnv: (workspace) =>
        composeProviderEnv(
          getProviderDriver(workspace.provider!.id),
          workspace.provider!.accountLogin,
        ),
    },
    removed: (execution) =>
      cleanupHistory.append({
        action: 'removed',
        tree: execution.verdict.tree,
        ...sessionNamesAt(execution.verdict.tree),
        trigger: execution.verdict.trigger,
        branch: execution.branch,
        detail: `${describeTrigger(execution.verdict.trigger)}.${
          execution.branch === 'deleted'
            ? ` Branch ${execution.inspection.branch} deleted.`
            : execution.branch === 'kept'
              ? ` Branch ${execution.inspection.branch} kept.`
              : ''
        }`,
      }),
    // What the machine host's threads hold, so a worktree no session names is never removed
    // while a thread works in it or the host is preparing it; with no answer, none is.
    hostWorktrees: async () => (await conversations?.service.hostWorktrees()) ?? null,
    // A delete that wanted its worktree gone, kept only by something passing: tried again soon,
    // and by every sweep after.
    removalsWanted,
    onRemovalWanted: () => worktreeSweeper?.kick(REMOVAL_RETRY_MS),
    // A deleted conversation's CLI runs under the host: excused while judging, waited for after.
    hostPid: () => conversations?.host.pid,
    conversationClosed: (sessionId) =>
      conversations?.service.whenClosed(sessionId) ?? Promise.resolve(),
    now: () => Date.now(),
  });

  worktreeCleanupService = worktreeCleanup;

  // The rules run on their own: every five minutes, when one changes, and
  // shortly after an automation run ends. Nothing at all while all are off.
  const sweeper = new WorktreeCleanupSweeper({
    sweep: (options) => worktreeCleanup.sweep(options),
    anyRuleOn: () => worktreeCleanup.anySweepRuleOn(cleanupRulesFor),
    onWindowReport: (listener) => viewing.onReport(listener),
  });
  worktreeSweeper = sweeper;
  let sweptRules = JSON.stringify(preferences.get().worktreeCleanup);
  preferences.onChange((next) => {
    const rules = JSON.stringify(next.worktreeCleanup);
    if (rules === sweptRules) return;
    sweptRules = rules;
    sweeper.kick();
  });
  const overridesOf = (all: Workspace[]) =>
    JSON.stringify(all.map((workspace) => [workspace.id, workspace.worktreeCleanup ?? null]));
  let sweptOverrides = overridesOf(workspaces.getAll());
  workspaces.onChange((all) => {
    const overrides = overridesOf(all);
    if (overrides === sweptOverrides) return;
    sweptOverrides = overrides;
    sweeper.kick();
  });

  /** The rules a preview is asked to judge by: the stored ones, or the ones about to be chosen. */
  const proposedRules = (request: CleanupPreviewRequest | undefined) => {
    if (!request?.global && !request?.override) return undefined;
    const global: WorktreeCleanupRules = request.global
      ? normalizeRules(request.global)
      : preferences.get().worktreeCleanup;
    const override = request.override;
    const overrideValue =
      override && override.value !== null ? normalizeWorkspaceOverride(override.value) : undefined;
    return (workspace: Workspace) =>
      effectiveWorktreeCleanup(
        global,
        override && workspace.id === override.workspaceId
          ? overrideValue
          : workspace.worktreeCleanup,
      );
  };
  ipcMain.handle(IPC_CHANNELS.WORKTREE_CLEANUP_PREVIEW, (_event, request: unknown) => {
    const asked = (
      typeof request === 'object' && request !== null ? request : {}
    ) as CleanupPreviewRequest;
    const rulesFor = proposedRules(asked);
    const options: SweepOptions = {};
    if (typeof asked.workspaceId === 'string') options.workspaceId = asked.workspaceId;
    if (rulesFor) options.rulesFor = rulesFor;
    // The person's own preview lists what no session names too; one of rules being turned on
    // says only what the rules would do.
    if (asked.leftovers === true && !rulesFor) options.leftovers = true;
    return worktreeCleanup.scan(options);
  });
  ipcMain.handle(
    IPC_CHANNELS.WORKTREE_CLEANUP_RUN,
    (_event, workspaceId: unknown, confirmed: unknown) => {
      // The orphans the person confirmed, by folder: no other worktree no session names goes.
      const listed =
        typeof confirmed === 'object' && confirmed !== null && 'orphans' in confirmed
          ? confirmed.orphans
          : undefined;
      const orphans = Array.isArray(listed)
        ? new Set(listed.filter((folder): folder is string => typeof folder === 'string'))
        : undefined;
      const options: SweepOptions = { refreshPullRequests: true };
      if (typeof workspaceId === 'string') options.workspaceId = workspaceId;
      if (orphans && orphans.size > 0) options.orphans = orphans;
      return worktreeCleanup.sweep(options);
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.WORKTREE_CLEANUP_IS_MANAGED,
    (_event, dir: unknown) => typeof dir === 'string' && worktrees.managedTreeOf(dir) !== null,
  );
  ipcMain.handle(IPC_CHANNELS.WORKTREE_CLEANUP_HISTORY, (_event, workspaceId: unknown) =>
    cleanupHistory.list(typeof workspaceId === 'string' ? workspaceId : undefined),
  );

  // Finished-PR cleanup and single deletes: one service behind the MCP
  // tools, automations and Settings alike.
  const sessionCleanup = new SessionCleanupService({
    getWorkspaces: () => workspaces.getAll(),
    status: sessionStatus,
    driverFor: (workspace) => {
      if (!workspace.provider) return null;
      try {
        return getProviderDriver(workspace.provider.id);
      } catch {
        return null; // A provider this build lacks.
      }
    },
    // Token composed here and only here, like the Inbox: never on IPC.
    composeEnv: (workspace) =>
      composeProviderEnv(
        getProviderDriver(workspace.provider!.id),
        workspace.provider!.accountLogin,
      ),
    worktrees,
    cleanup: worktreeCleanup,
    remover: sessionRemover,
  });

  // Consola's own tools — one registry, three callers: agents (MCP),
  // automations (factory.yml) and the app.
  const tools = new ToolRegistry();
  consolaTools({
    cleanup: sessionCleanup,
    getWorkspaces: () => workspaces.getAll(),
    status: sessionStatus,
    attention: (sessionId) => attention.get(sessionId),
    snoozer: () => sessionSnoozer,
    snoozes: () => attention.snoozes(),
    isManagedPath: (dir) => worktrees.isManagedPath(dir),
    // Only the members the tools use: never the runner whole (3-A code review S4).
    automations: () => automationControl(automations),
    // Fetched here, with the token only main holds: a read-only session
    // has none, and this is how it reads the item it is about.
    workItemContext: async (sessionId) => {
      const workspace = workspaces
        .getAll()
        .find((candidate) => candidate.sessions.some((session) => session.id === sessionId));
      const session = workspace?.sessions.find((candidate) => candidate.id === sessionId);
      const workItem = session?.workItem;
      if (!workspace || !workItem) {
        throw new Error('This session is not about a pull request or an issue.');
      }
      if (workspace.provider?.id !== workItem.provider) {
        throw new Error(
          `This workspace has no ${workItem.provider} account bound to fetch it with.`,
        );
      }
      const driver = getProviderDriver(workspace.provider.id);
      if (!driver.describeWorkItem) {
        throw new Error(`Consola cannot describe ${workItem.provider} items yet.`);
      }
      return driver.describeWorkItem(
        workItem,
        await composeProviderEnv(driver, workspace.provider.accountLogin),
      );
    },
    inbox: (workspaceId) => inbox.getSnapshot(workspaceId),
    launchSession: (workspaceId, fields) => launcher.launchSession(workspaceId, fields),
  }).forEach((tool) => tools.register(tool));

  // A session's agent in its own session's browser: tabs, pages, and the
  // servers running from its folder.
  const sessionBrowserTools = browserTools({
    getWorkspaces: () => workspaces.getAll(),
    // Read at each call: the app's agent access, and the person's search engine.
    preferences: () => preferences.get(),
    browser,
    driver,
    person: personInput,
    dialogs: pageDialogs,
    localServers: (folder) => localServers.listFor(folder),
  });
  // The tools themselves, for an end-to-end test to put on a server of its own.
  exposeToTests('browserTools', sessionBrowserTools);
  // Every automation notice, as `notify` below said it: what an end-to-end test cannot see on screen.
  const automationNotices: Array<{ title: string; body: string }> = [];
  exposeToTests('automationNotices', automationNotices);

  // Every session's private MCP endpoint (see SessionMcpHost): the Consola
  // tools for all, plus the group tools for conductors and the browser tools
  // where the workspace allows them.
  const mcpHost = new SessionMcpHost({
    // In the packaged app the shim must be a real file on disk — the
    // claude CLI, an outside process, spawns it. Hence asarUnpack.
    shimEntryPath: () =>
      path.join(__dirname, 'conductor/conductorShim.js').replace('app.asar', 'app.asar.unpacked'),
    configDir: () => path.join(app.getPath('userData'), 'session-mcp'),
    buildServer: (sessionId) =>
      buildSessionServer(sessionId, {
        registry: tools,
        approvals: {
          request: (toolName, args, caller) => automations.requestApproval(toolName, args, caller),
        },
        conductorTools,
        stepTools: (id) => stepToolSpecs(automations.stepIO(), id),
        browserTools: sessionBrowserTools,
        getWorkspaces: () => workspaces.getAll(),
        preferences: () => preferences.get(),
        labs: labs(),
      }),
  });
  launcher.mcpHost = mcpHost;
  app.on('will-quit', () => mcpHost.dispose());

  // What preparing a work item's worktree needs: one chain per item, git hooks off.
  const allSessions = () => workspaces.getAll().flatMap((workspace) => workspace.sessions);
  const isRunning = (session: Session) =>
    manager.get(session.instanceId)?.hasClaudeExited() === false;
  const itemWorktreeDeps: ItemWorktreeDeps = {
    resolveDriver: getProviderDriver,
    resolveRepo: (workspace, repo) => worktrees.resolveRepo(workspace, repo),
    worktreePathFor: (workItem) => worktrees.worktreePathFor(workItem),
    ensureWorktree: (clonePath, workItem, env) =>
      worktrees.ensureWorktree(clonePath, workItem, env),
    refreshWorktree: (dir, workItem, env) => worktrees.refreshPullRequest(dir, workItem, env),
    // A checkout a working steps run holds is never moved either. Read at
    // call time, once the runner below exists.
    worktreeInUse: (dir) =>
      worktreeHeld(allSessions(), dir, isRunning) || automations.checkoutHeld(dir),
    composeEnv: composeProviderEnv,
  };
  const runStore = new RunStore(
    new JsonStateFile<AutomationStateFile>(
      path.join(app.getPath('userData'), 'automation-runs.json'),
    ),
    new RunHistoryFiles(path.join(app.getPath('userData'), 'automation-runs')),
  );
  // Where this Mac binds each secret name: references only, never a value.
  const bindings = new BindingsStore(
    new JsonStateFile<SecretBindingsFile>(
      path.join(app.getPath('userData'), 'secret-bindings.json'),
    ),
    () => new Date(),
  );
  // Values are read only when a run or a check needs them, by the programs
  // `secretPrograms` names: in a test run a stub's, or none.
  const secretDeps = {
    store: bindings,
    programs: secretPrograms({ test: isTest }),
    loginEnv: async () => {
      await loginEnvRetry();
      return { ...getLoginEnv() };
    },
    readKeychain: readKeychainItem,
    readOnePassword: readOnePasswordField,
  };
  const desktopSecrets = desktopSecretsPort(secretDeps);
  // Runs waiting for a person are rows beside the sessions, and an open run
  // holds the session it uses. Every run change is a broadcast, so that is
  // when the source's answer may differ.
  const attentionRuns = new RunSource(() => runStore.runs());
  attention.register(attentionRuns);
  // The runner names a session by its view; its terminal is keyed by the record's instance id.
  const automationTerminal = (sessionId: string) => {
    const record = sessionRecord(workspaces.getAll(), sessionId);
    return record ? manager.get(record.instanceId) : undefined;
  };
  // Which MCP servers each harness has, as its CLI said: asked when a factory
  // first needs it, kept for the app's life (a failure until Check again);
  // every answer re-checks the folders that waited on it.
  const mcpServers = new McpServersCache({
    onSettled: () => void automationService?.syncWorkspaces(),
  });
  const serversOf = (harness: Harness | undefined) => {
    const fields = launchFieldsFor(harness);
    return { driver: getDriver(fields.driverId), config: toHarnessConfig(fields) };
  };
  // What a write agent compiles against (slice 3-B Task 17): this machine, its deny list,
  // each harness's CLI version (asked once per launch description), the person's settings files.
  const harnessVersions = new HarnessVersions((fields) =>
    getDriver(fields.driverId).probeHealth(toHarnessConfig(fields)),
  );
  /** By agent name, the Claude version each write agent's harness runs here, as already read; starts nothing. */
  const cliVersionsOf = (
    workspaceId: string | undefined,
    agents: Readonly<Record<string, AgentRequirements>> | undefined,
  ): Record<string, string> => {
    const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    const known: Record<string, string> = {};
    for (const agent of Object.values(agents ?? {})) {
      if (agent.tools === undefined) continue;
      const harness = harnesses
        .getAll()
        .find((candidate) => candidate.id === (agent.harnessId ?? workspace?.defaultHarnessId));
      const version = harnessVersions.peek(launchFieldsFor(harness));
      if (version !== undefined && version !== UNKNOWN_CLI_VERSION) known[agent.name] = version;
    }
    return known;
  };
  const writeHostDeps: WriteAgentHostDeps = {
    harnesses: () => harnesses.getAll(),
    platform: process.platform,
    home: os.homedir(),
    userData: app.getPath('userData'),
    factoryRoot:
      process.env.CONSOLA_FACTORY_DIR ?? path.join(os.homedir(), '.consola', 'workspaces'),
    loginEnv: () => getLoginEnv(),
    versions: harnessVersions,
    readSettings: (file) => {
      try {
        return fs.readFileSync(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
  };
  // A run's own checkout (slice 3-B Task 18): made from the person's clone, settled and
  // committed by the engine's adapter; the step's processes and the sessions there are ours.
  const runCheckoutProcesses = new ProcessCwdIndex();
  const runCheckout = runOwnedCheckoutPort({
    root: worktrees.worktreeRoot,
    getWorkspace: (id) => workspaces.getAll().find((candidate) => candidate.id === id),
    resolveRepo: (workspace, repo) => worktrees.resolveRepo(workspace, repo),
    fetchEnv: async (workspace) => {
      const provider = workspace.provider;
      if (!provider) {
        await loginEnvRetry();
        return { ...getLoginEnv() };
      }
      return composeProviderEnv(getProviderDriver(provider.id), provider.accountLogin);
    },
    scopeIdForPath,
    processes: runCheckoutProcesses,
    stepProcesses: (sessionId) => automationTerminal(sessionId)?.stepProcesses() ?? null,
    identify: (pid) => {
      try {
        const said = execFileSync('ps', ['-o', 'pgid=,lstart=', '-p', String(pid)], {
          encoding: 'utf8',
          timeout: 5000,
        });
        const match = /^\s*(\d+)\s+(.+?)\s*$/.exec(said);
        return match ? { pgid: Number(match[1]), started: match[2] } : null;
      } catch {
        return null;
      }
    },
    liveTerminals: () => {
      const agents: number[] = [];
      const shellPids: number[] = [];
      for (const session of allSessions()) {
        const agent = manager.get(session.instanceId);
        const pid = agent && !agent.hasClaudeExited() ? agent.pid() : undefined;
        if (pid !== undefined) agents.push(pid);
        shellPids.push(...shells.pids(session.instanceId));
      }
      return { agents, shells: shellPids };
    },
    sessions: () =>
      allSessions().map((session) => ({
        id: session.id,
        name: session.name,
        ...(session.cwd !== undefined ? { cwd: session.cwd } : {}),
        ...(session.agentCwd !== undefined ? { agentCwd: session.agentCwd } : {}),
        ...(session.toolPolicy !== undefined ? { toolPolicy: session.toolPolicy } : {}),
        running: isRunning(session),
      })),
    kill: (pid, signal) => process.kill(pid, signal),
    // Task 19: a removed run's checkout comes back from what records its removal, never anew.
    restoreAt: (dir) => rebuilder.restoreAt(dir),
    underLock: (dir, work) => worktreePathLock.run(dir, work),
  });
  const automations = new AutomationService({
    folderFor: (workspaceId) => new FactoryFolder(workspaceDataDir(workspaceId)),
    // Each folder's last applied version, in Consola's own state: what keeps running while a file has a problem.
    appliedStore: new AppliedFactoryFiles(path.join(app.getPath('userData'), 'factory-applied')),
    store: runStore,
    runFolder: new RunFolder(),
    workItems: desktopWorkItemPort({
      getWorkspace: (id) => workspaces.getAll().find((workspace) => workspace.id === id),
      resolveRepo: (workspace, repo) => worktrees.resolveRepo(workspace, repo),
      driverFor: (id) => (isGitProviderId(id) ? getProviderDriver(id) : null),
    }),
    registry: tools,
    getWorkspaces: () => workspaces.getAll().map(toWorkspaceView),
    now: () => new Date(),
    newId: () => randomUUID(),
    notify: (notice) => {
      // An end-to-end test reads what was said (`__consolaTest.automationNotices`); nothing else does.
      if (isTest) automationNotices.push({ title: notice.title, body: notice.body });
      // Hidden on this computer (labs): nothing on screen may lead to it.
      if (!automationsShown() || !Notification.isSupported()) return;
      const notification = new Notification({ title: notice.title, body: notice.body });
      // Lands on what the notice is about: the session a run started, the
      // automation's page, or else that workspace's Automations dashboard
      // with the run open, in the window holding it.
      notification.on('click', () => {
        const target = noticeTarget(notice);
        if (target.kind === 'session') {
          focusOrCreate(notice.workspaceId, viewMemoryPort(), target.sessionId);
        } else {
          showAutomations(
            notice.workspaceId,
            target.kind === 'automation'
              ? { automation: target.name }
              : target.runId
                ? { runId: target.runId }
                : {},
            viewMemoryPort(),
          );
        }
      });
      notification.show();
    },
    broadcast: (workspaceId, snapshot) => {
      attentionRuns.refresh();
      const change: AutomationsChange = { workspaceId, snapshot };
      for (const window of consolaWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send(IPC_CHANNELS.AUTOMATIONS_CHANGED, change);
        }
      }
    },
    every: (ms, run) => {
      const timer = setInterval(run, ms);
      timer.unref?.();
      return () => clearInterval(timer);
    },
    // An end-to-end test's faster tick and retry waits; undefined (the engine's own) outside a test run.
    tickMs: automationsTickMs(),
    retryBackoffMs: automationsRetryMs(),
    inboxSnapshot: (workspaceId) => {
      const snapshot = inbox.getSnapshot(workspaceId);
      return snapshot ? toItemSnapshot(snapshot) : null;
    },
    refreshInbox: (workspaceId) => inbox.refresh(workspaceId),
    launchAgent: (request) =>
      launchAgentRun(
        {
          getWorkspace: (id) => workspaces.getAll().find((candidate) => candidate.id === id),
          ...itemWorktreeDeps,
          restoreGroup: (id, groupId) => workspaces.restoreGroup(id, groupId),
          launchSession: (workspaceId, fields) => launcher.launchSession(workspaceId, fields),
          harnesses: () => harnesses.getAll(),
          // What a step's agent compiles against: the CLI's answer, waited for.
          serversForLaunch: (harness) => {
            const { driver, config } = serversOf(harness);
            return mcpServers.get(driver, config);
          },
          // A write agent's: this machine and its CLI's version, waited for (slice 3-B).
          writeAgentHost: (harness) => writeAgentHost(writeHostDeps, harness),
          loginEnv: () => getLoginEnv(),
        },
        request,
      ),
    // A turn Consola quit in the middle of picks up in its own session, a
    // reminder under its own cap.
    resumeAgent: (session, prompt, maxTurns) =>
      launcher.resumeUnattended(session.workspaceId, session.id, prompt, { maxTurns }),
    // A step that ended without its outputs is resumed once, in place, to
    // set them, under a cap of its own.
    remindAgent: (session, prompt, maxTurns) =>
      launcher.relaunchUnattended(session.workspaceId, session.id, prompt, { maxTurns }),
    hasLiveTerminal: (session) => automationTerminal(session.id)?.hasClaudeExited() === false,
    agentHarness: (workspaceId, agent) => {
      const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
      return agentHarnessView({
        harnesses: harnesses.getAll(),
        defaultHarnessId: workspace?.defaultHarnessId,
        agent,
        // Only an answer the cache already holds: applying never starts a probe.
        modelsOf: (harness) => cachedModels(harnessCapabilitiesCache, harness),
        // An agent's servers are another matter: the first need asks the CLI.
        serversNow: (harness) => {
          const { driver, config } = serversOf(harness);
          return mcpServers.ask(driver, config);
        },
        missingServers: (harness, names) => {
          const { driver, config } = serversOf(harness);
          mcpServers.missing(driver, config, names);
        },
        // A write agent's machine, at apply: never waits for a CLI version (slice 3-B).
        host: (harness) => writeAgentHostNow(writeHostDeps, harness),
        // Its CLI's version for the approval card (Task 21): asked once in the background, as
        // its servers are, and the entries resolved again once it answers.
        cliVersion: (harness) => {
          const fields = launchFieldsFor(harness);
          const known = harnessVersions.peek(fields);
          if (known === undefined) {
            void harnessVersions.get(fields).then((version) => {
              if (version !== UNKNOWN_CLI_VERSION) void automationService?.syncWorkspaces();
            });
          }
          return known;
        },
      });
    },
    // What an agent writing automations may name in an agent file's `harness:`,
    // and each one's servers once its CLI has said (never asking it).
    listHarnesses: () => harnessesWithServers(harnesses.getAll(), mcpServers),
    stopAgent: (session, reason) =>
      automationTerminal(session.id)?.stopUnattendedTurn(reason) ?? false,
    platform: process.platform,
    // An item run's own checkout, beside the Inbox's worktree.
    checkout: automationCheckoutPort({
      ...itemWorktreeDeps,
      automationCheckoutPathFor: (item) => worktrees.automationCheckoutPathFor(item),
      syncCheckout: (clone, item, env) => worktrees.syncAutomationCheckout(clone, item, env),
      getWorkspace: (id) => workspaces.getAll().find((candidate) => candidate.id === id),
      allSessions,
    }),
    checkoutBusy: (dir) => runningIn(allSessions(), dir, isRunning),
    // From here the desktop makes a run's own checkout and holds a write agent to its
    // environment (Call 2): its compile (Task 17), its launch and its port (Task 18).
    runCheckout,
    writeAgents: true,
    // What the approval card's containment sentences rest on: the canary's verdicts (Task 21).
    sandboxCheckedOn: SANDBOX_CHECKED_ON_CLAUDE,
    fileToolsChecked: FILE_TOOLS_DENY_CHECKED,
    fileToolLinksChecked: FILE_TOOLS_LINKS_CHECKED,
    hostEditChecked: HOST_EDIT_CHECKED,
    folderExists: (dir) => fs.existsSync(dir),
    // run: steps and poll checks: spawned by the engine's own executor.
    commands: { start: startCommand },
    // The names a run or a check needs, read from where this Mac binds them.
    secrets: desktopSecrets,
    // uses: steps' servers, started or called from main, and Check server's groups (5a-2).
    ...automationMcpDeps({
      userDataDir: app.getPath('userData'),
      loginEnv: async () => {
        await loginEnvRetry();
        return { ...getLoginEnv() };
      },
    }),
    // What both start from: the login env, and the bound account's token, which their logs mask.
    commandEnv: async (workspaceId) => {
      const provider = workspaces
        .getAll()
        .find((candidate) => candidate.id === workspaceId)?.provider;
      if (!provider) {
        await loginEnvRetry();
        return { env: { ...getLoginEnv() }, secrets: [] };
      }
      const { env, token } = await borrowProviderEnv(
        getProviderDriver(provider.id),
        provider.accountLogin,
      );
      return { env, secrets: [token] };
    },
  });
  automationService = automations;
  void automations
    .start()
    .catch((error: unknown) => console.error('Automations failed to start.', error));
  // A workspace's file is read from when it appears, and let go when it is deleted.
  workspaces.onChange(() => void automations.syncWorkspaces());
  // An edited harness re-resolves the entries that run on it.
  harnesses.onChange(() => void automations.syncWorkspaces());
  // A laptop asleep at 09:00 wakes into a due run: check right away rather
  // than at the next tick.
  onPowerResume = () => void automations.tick();
  powerMonitor.on('resume', onPowerResume);

  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_GET_SNAPSHOT, (_event, workspaceId: string) =>
    automations.snapshot(String(workspaceId)),
  );
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_RUN_NOW,
    (_event, workspaceId: unknown, name: unknown, target: unknown) => {
      if (typeof workspaceId !== 'string') throw new Error('Workspace id required.');
      if (typeof name !== 'string') throw new Error('Automation name required.');
      return automations.trigger(
        workspaceId,
        name,
        {},
        target === undefined ? undefined : asRunTarget(target),
      );
    },
  );
  // The person's only: no tool an agent can call reaches this.
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_ALLOW,
    (_event, workspaceId: unknown, name: unknown, version: unknown) => {
      if (
        typeof workspaceId !== 'string' ||
        typeof name !== 'string' ||
        typeof version !== 'string'
      ) {
        throw new Error('Workspace, automation and version required.');
      }
      return automations.allow(workspaceId, name, version);
    },
  );
  // Check server, the person's only (Call 12): no tool an agent can call reaches this.
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_CHECK_SERVER,
    (_event, workspaceId: unknown, name: unknown, server: unknown, version: unknown) => {
      if (
        typeof workspaceId !== 'string' ||
        typeof name !== 'string' ||
        typeof server !== 'string' ||
        typeof version !== 'string'
      ) {
        throw new Error('Workspace, automation, server and version required.');
      }
      if (!workspaces.getAll().some((workspace) => workspace.id === workspaceId)) {
        throw new Error(`Unknown workspace: ${workspaceId}`);
      }
      return automations.checkServer(workspaceId, name, server, version);
    },
  );
  // Settings › Secrets, the person's only, and a deleted workspace's bindings going with it.
  registerSecretsIpc({
    ipc: ipcMain,
    workspaces,
    bindings,
    runner: {
      reload: (workspaceId) => automations.reload(workspaceId),
      secretsView: (workspaceId) => automations.secretsView(workspaceId),
    },
    secretDeps,
  });
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_LIST_RUN_TARGETS,
    (_event, workspaceId: unknown, name: unknown) => {
      if (typeof workspaceId !== 'string' || typeof name !== 'string') {
        throw new Error('Workspace and automation required.');
      }
      return automations.listRunTargets(workspaceId, name);
    },
  );
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_APPROVE, (_event, runId: string) =>
    automations.approve(String(runId)),
  );
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_DISMISS, (_event, runId: string) =>
    automations.dismiss(String(runId)),
  );
  // Creates the file from a commented template first, so "Open" always
  // lands in an editor rather than an error.
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_ADD_ASSIGNED_REVIEWS, (_event, workspaceId: string) =>
    automations.addAssignedReviews(String(workspaceId)),
  );
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_GET_RUN, (_event, runId: string) => {
    if (typeof runId !== 'string') throw new Error('Run id required.');
    return automations.getRun(runId);
  });
  // Reads the transcript from disk; an unknown run is simply unreadable.
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_READ_CONVERSATION, async (_event, runId: string) => {
    if (typeof runId !== 'string') throw new Error('Run id required.');
    const run = automations.getRun(runId);
    if (!run) return { readable: false };
    return readRunConversation(run, {
      harnesses: () => harnesses.getAll(),
      sessions: (workspaceId) =>
        workspaces.getAll().find((candidate) => candidate.id === workspaceId)?.sessions ?? [],
    });
  });
  // A step's own part of its transcript, from disk like the run's. A step or run that is not there is unreadable.
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_READ_STEP_CONVERSATION,
    async (_event, runId: unknown, stepId: unknown) => {
      if (typeof runId !== 'string' || typeof stepId !== 'string') return { readable: false };
      const target = automations.stepConversationTarget(runId, stepId);
      if (!target) return { readable: false };
      return readRunConversation(target, {
        harnesses: () => harnesses.getAll(),
        sessions: (workspaceId) =>
          workspaces.getAll().find((candidate) => candidate.id === workspaceId)?.sessions ?? [],
      });
    },
  );
  // History's pages. A malformed request throws, like the intents above.
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_LIST_RUNS,
    (_event, workspaceId: unknown, query: unknown) => {
      const {
        limit,
        before,
        query: text,
        kind,
        automation,
      } = (typeof query === 'object' && query !== null ? query : {}) as Record<string, unknown>;
      const optionalString = (value: unknown) => value === undefined || typeof value === 'string';
      if (
        typeof workspaceId !== 'string' ||
        typeof limit !== 'number' ||
        !Number.isFinite(limit) ||
        !optionalString(before) ||
        !optionalString(text) ||
        !(
          kind === undefined ||
          kind === 'all' ||
          kind === 'agent' ||
          kind === 'tool' ||
          kind === 'failed'
        ) ||
        !(automation === null || optionalString(automation))
      ) {
        throw new Error('Workspace id and a well-formed run query required.');
      }
      return automations.listRuns(workspaceId, query as ListRunsQuery);
    },
  );
  // The reads answer null for a bad argument or something that is not there, and start nothing.
  // The snapshot with its flow lines, computed here and never written to the run folder (Call 13).
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_GET_RUN_DEFINITION,
    (_event, runId: unknown): RunDefinitionView | null => {
      const definition = typeof runId === 'string' ? automations.getRunDefinition(runId) : null;
      if (!definition) return null;
      // Slice 3-B Task 21: what its write agents can do, on the version each harness runs here as
      // far as Consola already knows it (opening a card starts nothing).
      const writes = automations.writesFor(
        definition.automation,
        definition.agents,
        cliVersionsOf(runStore.get(runId as string)?.attribution.workspaceId, definition.agents),
      );
      return {
        ...definition,
        flow: describeFlow(definition.automation),
        ...(writes ? { writes } : {}),
      };
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_GET_STEP_DETAIL,
    (_event, runId: unknown, stepId: unknown) =>
      typeof runId === 'string' && typeof stepId === 'string'
        ? automations.getStepDetail(runId, stepId)
        : null,
  );
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_READ_STEP_LOG,
    (_event, runId: unknown, stepId: unknown, stream: unknown) =>
      typeof runId === 'string' &&
      typeof stepId === 'string' &&
      (stream === 'stdout' || stream === 'stderr')
        ? automations.readStepLog(runId, stepId, stream)
        : null,
  );
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_READ_ARTIFACT, (_event, runId: unknown, ref: unknown) => {
    const { step, name } = (typeof ref === 'object' && ref !== null ? ref : {}) as {
      step?: unknown;
      name?: unknown;
    };
    return typeof runId === 'string' && typeof step === 'string' && typeof name === 'string'
      ? automations.readArtifact(runId, { step, name })
      : null;
  });
  // Open folder: only a run's own checkout, a real folder directly under the root (review M5).
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_OPEN_RUN_CHECKOUT,
    (_event, runId: unknown): Promise<void> =>
      openRunCheckout(typeof runId === 'string' ? automations.getRun(runId) : null, {
        isManagedPath: (dir) => worktrees.isManagedPath(dir),
        openPath: (dir) => shell.openPath(dir),
      }),
  );
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_RETRY, (_event, runId: unknown, stepId: unknown) => {
    if (typeof runId !== 'string' || (stepId !== undefined && typeof stepId !== 'string')) {
      throw new Error('Run id, and a step id or none, required.');
    }
    return automations.retry(runId, stepId);
  });
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_GET_GATE,
    (_event, rawRunId: unknown, rawStepId: unknown) => {
      const { runId, stepId } = gateArgs(rawRunId, rawStepId);
      return automations.gateOf(runId, stepId);
    },
  );
  // The one way a gate is answered: the person, from the renderer. No MCP tool, conductor tool or step tool
  // reaches it (`gateAnswerers.test.ts`).
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_ANSWER_GATE,
    (_event, rawRunId: unknown, rawStepId: unknown, rawDecision: unknown) => {
      const { runId, stepId, decision } = gateAnswerArgs(rawRunId, rawStepId, rawDecision);
      return automations.answerGate(runId, stepId, decision);
    },
  );
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_STOP, (_event, runId: string) => {
    if (typeof runId !== 'string') throw new Error('Run id required.');
    automations.stop(runId);
  });
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_ADD_TEMPLATE,
    (_event, workspaceId: string, templateId: string) => {
      if (typeof workspaceId !== 'string' || typeof templateId !== 'string') {
        throw new Error('Workspace id and template id required.');
      }
      return automations.addTemplate(workspaceId, templateId);
    },
  );
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_START_AUTHORING, (_event, raw: unknown) =>
    startAuthoring(
      {
        getWorkspace: (id) => workspaces.getAll().find((candidate) => candidate.id === id),
        launchSession: (workspaceId, fields) => launcher.launchSession(workspaceId, fields),
        filePath: (workspaceId) => workspaceFactoryPath(workspaceId),
        basisEntry: async (workspaceId, basis) => {
          if ('automation' in basis) return automations.entryItem(workspaceId, basis.automation);
          const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
          const template = AUTOMATION_TEMPLATES.find(
            (candidate) => candidate.id === basis.template,
          );
          return workspace && template ? template.entry(toWorkspaceView(workspace)) : null;
        },
      },
      parseAuthoringRequest(raw),
    ),
  );
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_ACKNOWLEDGE,
    (_event, workspaceId: string, name: string) => {
      if (typeof workspaceId !== 'string' || typeof name !== 'string') {
        throw new Error('Workspace id and automation name required.');
      }
      automations.acknowledge(workspaceId, name);
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_GET_ENTRY,
    (_event, workspaceId: string, name: string) => {
      if (typeof workspaceId !== 'string' || typeof name !== 'string') {
        throw new Error('Workspace id and automation name required.');
      }
      return automations.entryText(workspaceId, name);
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_GET_ENTRY_AGENTS,
    (_event, rawWorkspaceId: unknown, rawName: unknown) => {
      const { workspaceId, name } = entryArgs(rawWorkspaceId, rawName);
      const view = automations.entryAgents(workspaceId, name);
      if (!view) return null;
      // A whole server's tools, as its harness's CLI last listed them: read, never asked (review S2).
      const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
      return withKnownTools(
        view,
        settledServerTools(mcpServers, harnesses.getAll(), workspace?.defaultHarnessId),
      );
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.AUTOMATIONS_OPEN_FILE,
    async (_event, rawWorkspaceId: unknown, rawFile: unknown) => {
      const { workspaceId, file } = openFileArgs(rawWorkspaceId, rawFile);
      const filePath = await automations.factoryFilePath(workspaceId, file);
      // Only the factory's own files, links resolved, and only as text: never the default handler.
      await openFactoryFile(workspaceDataDir(workspaceId), filePath, file ?? 'factory.yml', {
        platform: process.platform,
        execFile: (program, args) =>
          new Promise<void>((resolve, reject) =>
            execFile(program, args, (error) => (error ? reject(error) : resolve())),
          ),
        reveal: (file) => shell.showItemInFolder(file),
      });
    },
  );
  // Check again asks every harness's CLI afresh which servers it has, then re-reads the folder.
  ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_RECHECK, (_event, workspaceId: unknown) => {
    const id = workspaceArg(workspaceId);
    mcpServers.refresh();
    return automations.recheck(id);
  });

  ipcMain.handle(IPC_CHANNELS.CONDUCTOR_CREATE, (_event, request: ConductorCreateRequest) =>
    createConductor(
      {
        getWorkspace: (id) => workspaces.getAll().find((workspace) => workspace.id === id),
        scaffold,
        createGroup: (workspaceId, fields) => workspaces.createGroup(workspaceId, fields),
        updateGroup: (workspaceId, groupId, updates) =>
          workspaces.updateGroup(workspaceId, groupId, updates),
        launchSession: (workspaceId, fields) => launcher.launchSession(workspaceId, fields),
      },
      request,
    ),
  );

  ipcMain.handle(IPC_CHANNELS.SESSION_FAN_OUT, (_event, intent: SessionFanOutIntent) =>
    fanOut({ workspaces, launcher }, intent),
  );

  // A step's continuation asks its run first (slice 3-B Task 20): never while the run is
  // open, and never in an item's automation checkout, which a run must still be able to move.
  launcher.continuation = {
    refusal: (runId, stepId) => automations.continuationRefusal(runId, stepId),
    checkoutOf: (runId) => runStore.get(runId)?.checkout ?? null,
    continuationFolder: async (workspace, source, commit) => {
      const item = source.workItem;
      const clone = item ? worktrees.resolveRepo(workspace, item.repo) : null;
      if (!item || !clone) {
        throw new Error(
          'Consola could not find the clone this step read, so it has nowhere to continue.',
        );
      }
      const dir = worktrees.continuationWorktreePathFor(item, source.id);
      await worktrees.addContinuationWorktree(clone, dir, commit);
      return dir;
    },
  };

  // A read-only session's restriction is never lifted in place: the person
  // continues its conversation in a fork of their own.
  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SESSION_FORK,
    (_event, workspaceId: string, sessionId: string) =>
      launcher.forkWithFullTools(workspaceId, sessionId),
  );

  // A session carried on by another harness, in the same tab. Main decides
  // what a switch would do, so the renderer never reasons about drivers.
  const harnessSwitcher = new HarnessSwitcher({
    workspaces,
    harnesses,
    terminals: manager,
    launcher,
    handoffs,
    forgetAttention: forgetTerminalAttention,
    limitedUntil: (harnessId) => usageLimitService?.limitedUntil(harnessId),
    // The engine's own record of the run, never attention's holds, which
    // never hold a steps run's sessions (review N1).
    runIsOpen: (runId) => {
      const run = automationService?.getRun(runId);
      return run != null && OPEN_STATUSES.includes(run.status);
    },
  });
  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SESSION_SWITCH_PREVIEW,
    async (_event, workspaceId: string, sessionId: string) => {
      // Each target's limits, asked again when the last answer is over a
      // minute old, but never holding the dialog more than three seconds.
      await usageLimitService?.refreshHarnesses(
        harnesses
          .getAll()
          .filter((harness) => !harness.archived)
          .map((harness) => harnessTarget(harness.id)),
      );
      return harnessSwitcher.preview(String(workspaceId), String(sessionId));
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SESSION_SWITCH_HARNESS,
    async (_event, workspaceId: string, sessionId: string, harnessId: string) => {
      const result = await harnessSwitcher.switch(
        String(workspaceId),
        String(sessionId),
        String(harnessId),
      );
      // Waiting out the old harness's limit is over once another carries on.
      snoozer?.harnessSwitched(String(sessionId));
      return result;
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.WORKSPACE_SESSION_REGENERATE_TITLE,
    (_event, workspaceId: string, sessionId: string) =>
      sessionNamer.regenerate(String(workspaceId), String(sessionId)),
  );

  ipcMain.handle(IPC_CHANNELS.SCOPE_LIST_REPOS, (_event, workspaceId: string, scopeId: string) => {
    const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    const scope = workspace?.scopes.find((candidate) => candidate.id === scopeId);
    return scope ? listScopeRepos(scope) : [];
  });

  // Start or attach to a session's terminal. Returns buffered output so a
  // remounted view repaints without restarting the conversation.
  ipcMain.handle(IPC_CHANNELS.TERMINAL_CREATE, async (event, options: TerminalCreateOptions) => {
    const {
      instanceId,
      workspaceId,
      cwd,
      claudeSessionId,
      resume,
      cols,
      rows,
      initialPrompt,
      model,
      driverId,
      binaryOverride,
      configDirOverride,
      extraArgs,
    } = options;

    // The workspace's provider binding, resolved here because this file
    // owns the workspace records. TerminalService turns the login into a
    // token at spawn time, under the driver's variable; the renderer
    // never sees either step.
    const workspace = workspaces.getAll().find((candidate) => candidate.id === workspaceId);
    const providerId = workspace?.provider?.id;
    const providerAccountLogin = workspace?.provider?.accountLogin;

    // Every session gets its Consola tools back on every relaunch: the
    // config file references this run's socket, so it is (re)generated
    // before the PTY spawns. The renderer never sees the path.
    const record = workspaces
      .getAll()
      .flatMap((candidate) => candidate.sessions)
      .find((session) => session.instanceId === instanceId);
    const mcpConfigPath = record ? await mcpConfigForSession(record, mcpHost) : undefined;
    // A worktree a cleanup rule removed is rebuilt before the spawn, at the
    // folder the session launches in (never `agentCwd`), and the pane says
    // so. A rebuild that fails is said instead, and the spawn then fails on
    // the missing folder the way it always has.
    let launchCwd = cwd;
    let launchNotice: string | undefined;
    if (record?.removedWorktree && workspace) {
      launchNotice = await rebuildForLaunch(workspace, record);
      launchCwd = record.cwd ?? scopeForSession(workspace, record)?.path ?? cwd;
    }
    // The awaits above are a window: a session deleted during them must not
    // get a PTY that nothing can name again.
    if (
      record &&
      !workspaces
        .getAll()
        .some((candidate) => candidate.sessions.some((session) => session.id === record.id))
    ) {
      throw new Error('Session was deleted before its terminal started.');
    }
    // Nothing starts in a run's own checkout whose git folder changed, after any rebuild
    // (slice 3-B, Call 9, review NB1): a step's session reopened, a continuation in it.
    const runCheckoutRefusal = record
      ? runCheckoutSpawnRefusal(record, worktrees.worktreeRoot)
      : null;
    if (runCheckoutRefusal) throw new Error(runCheckoutRefusal);

    return manager.ensure(
      instanceId,
      {
        cwd: launchCwd,
        launchNotice,
        claudeSessionId,
        // Resume whenever this tab has run before. Claude is the authority
        // on whether the conversation still exists, and TerminalService
        // falls back to a fresh session if it does not.
        resume,
        cols,
        rows,
        initialPrompt,
        // Pinned when the session chose a model, absent when it did not —
        // in which case the CLI picks its own default, as before.
        model,
        // Absent for the built-in harness, which launches exactly as
        // Consola did before harnesses existed.
        driverId,
        binaryOverride,
        configDirOverride,
        extraArgs,
        providerId,
        providerAccountLogin,
        mcpConfigPath,
        // From the record, never the window: a relaunch after a restart
        // comes through here, and must stay as restricted as the launch.
        toolPolicy: record?.toolPolicy,
        // The same for whether its unattended turns report, and its cap.
        ...recordLaunchFields(record),
        // And an automation's session reopens on its record's harness and
        // model (a step's agent's), whatever the window sends.
        ...automationRecordLaunch(record, harnesses.getAll()),
        // So a conversation a harness switch began, never yet spoken in,
        // opens the way it began rather than blank.
        opening: record && openingFor(record),
      },
      event.sender,
    );
  });

  // The only path the person's own keys take (a queued prompt, a paste and a
  // dropped file each have their own), so it is where answering a snoozed
  // session is heard, and a question dismissed with Esc, which no hook
  // reports: the composer back on screen is the only word of it.
  ipcMain.on(IPC_CHANNELS.TERMINAL_INPUT, (_event, instanceId: string, data: string) => {
    const terminal = manager.get(instanceId);
    terminal?.write(data);
    if (typeof data !== 'string') return;
    snoozer?.personInput(instanceId, data);
    const question = isPersonKey(data) ? hookSignals.openQuestion(instanceId) : undefined;
    if (terminal && question !== undefined) {
      void terminal.showsComposerAfterKeys().then((shown) => {
        if (shown) hookSignals.dismissed(instanceId, question);
      });
    }
  });

  ipcMain.on(IPC_CHANNELS.TERMINAL_PASTE, (_event, instanceId: string, text: string) => {
    manager.get(instanceId)?.paste(text);
  });

  ipcMain.on(
    IPC_CHANNELS.TERMINAL_RESIZE,
    (_event, instanceId: string, cols: number, rows: number) => {
      manager.get(instanceId)?.resize(cols, rows);
    },
  );

  ipcMain.on(IPC_CHANNELS.TERMINAL_RESTART, (_event, instanceId: string) => {
    void (async () => {
      const located = findSessionByInstanceId(workspaces.getAll(), instanceId);
      const notice = located
        ? await rebuildForLaunch(located.workspace, located.session)
        : undefined;
      const cwd =
        located &&
        (located.session.cwd ?? scopeForSession(located.workspace, located.session)?.path);
      // Nothing starts in a run's own checkout whose git folder changed (slice 3-B, review NB1).
      const refused = located && runCheckoutSpawnRefusal(located.session, worktrees.worktreeRoot);
      if (refused) {
        manager.get(instanceId)?.notice(`It did not start: ${refused}.`);
        return;
      }
      manager.get(instanceId)?.restartClaude(cwd ?? undefined, notice);
    })();
  });

  ipcMain.on(IPC_CHANNELS.TERMINAL_DETACH, (event, instanceId: string) => {
    manager.release(instanceId, event.sender);
  });

  ipcMain.on(IPC_CHANNELS.TERMINAL_DESTROY, (_event, instanceId: string) => {
    manager.destroy(instanceId);
    forgetTerminalAttention(instanceId);
  });

  // Seed a freshly opened window from main's live state. The status channels
  // are edge-triggered, so a window that opened after the edge would
  // otherwise never learn about it.
  ipcMain.handle(IPC_CHANNELS.TERMINAL_STATUS_SNAPSHOT, () => manager.statusSnapshot());

  // === Harness queries ===

  ipcMain.handle(
    IPC_CHANNELS.HARNESS_SESSION_MODEL,
    (_event, sessionId: string, fields: HarnessLaunchFields) =>
      getDriver(fields?.driverId).getSessionModel?.(toHarnessConfig(fields), sessionId) ?? null,
  );

  // Is this harness's binary present, and who is it signed in as?
  ipcMain.handle(IPC_CHANNELS.HARNESS_PROBE, (_event, fields: HarnessLaunchFields) => {
    return getDriver(fields?.driverId).probeHealth(toHarnessConfig(fields));
  });

  // What this harness's CLI offers: its models, and the account it is signed
  // in as. Cached in main, so the probe — which starts a real process
  // and runs the user's session hooks — happens once per harness rather than
  // once per window.
  ipcMain.handle(IPC_CHANNELS.HARNESS_CAPABILITIES, (_event, fields: HarnessLaunchFields) => {
    return harnessCapabilitiesCache.get(getDriver(fields?.driverId), toHarnessConfig(fields));
  });

  // Handle folder picker dialog (multi-select)
  ipcMain.handle(IPC_CHANNELS.DIALOG_SELECT_FOLDERS, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'multiSelections', 'createDirectory'],
      title: 'Select Project Folders',
    });
    if (result.canceled) return [];

    // Check each folder for .git
    return result.filePaths.map((folderPath) => ({
      path: folderPath,
      name: path.basename(folderPath),
      isGitRepo: fs.existsSync(path.join(folderPath, '.git')),
    }));
  });

  // Handle single folder picker dialog (for workspace creation)
  ipcMain.handle(IPC_CHANNELS.DIALOG_SELECT_FOLDER, async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
      title: 'Select Workspace Folder',
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const selectedPath = result.filePaths[0];
    const folderName = path.basename(selectedPath);
    const isGitRepo = fs.existsSync(path.join(selectedPath, '.git'));
    return { path: selectedPath, name: folderName, isGitRepo };
  });

  // Handle file read
  ipcMain.handle(IPC_CHANNELS.FILE_READ, async (_event, filePath: string) => {
    try {
      const content = await fs.promises.readFile(filePath, 'utf8');
      return content;
    } catch (error) {
      throw new Error(
        `Failed to read file: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });

  // Handle directory listing
  ipcMain.handle(IPC_CHANNELS.FILE_LIST_DIRECTORY, async (_event, dirPath: string) => {
    try {
      const entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
      return entries
        .sort((a, b) => {
          // Directories first, then alphabetical
          if (a.isDirectory() && !b.isDirectory()) return -1;
          if (!a.isDirectory() && b.isDirectory()) return 1;
          return a.name.localeCompare(b.name);
        })
        .map((entry) => ({
          name: entry.name,
          path: path.join(dirPath, entry.name),
          isDirectory: entry.isDirectory(),
        }));
    } catch (error) {
      throw new Error(
        `Failed to list directory: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  });

  // Which checkout a folder is. Anything but an absolute path is answered
  // as no checkout rather than resolved against main's own cwd.
  ipcMain.handle(IPC_CHANNELS.GIT_GET_CHECKOUT, async (_event, dir: unknown) =>
    typeof dir === 'string' && path.isAbsolute(dir) ? readCheckout(dir) : { kind: 'none' },
  );

  // A branch's push and base counts, from what the clone already has.
  // Anything but an absolute path gets no facts, and a base that is not a
  // plain branch name is dropped, leaving origin's default branch.
  ipcMain.handle(
    IPC_CHANNELS.GIT_GET_BRANCH_FACTS,
    async (_event, dir: unknown, baseBranch: unknown) =>
      typeof dir === 'string' && path.isAbsolute(dir)
        ? readBranchFacts(
            dir,
            typeof baseBranch === 'string' && isPlainBranchName(baseBranch)
              ? baseBranch
              : undefined,
          )
        : NO_BRANCH_FACTS,
  );

  // Status, diffs, staging and commits live in gitWorkingTree, which never
  // hands a file name or a commit message to a shell.
  ipcMain.handle(IPC_CHANNELS.GIT_GET_STATUS, (_event, rootPath: string) => readStatus(rootPath));

  ipcMain.handle(
    IPC_CHANNELS.GIT_GET_DIFF,
    (
      _event,
      { rootPath, filePath, staged }: { rootPath: string; filePath: string; staged: boolean },
    ) => readDiff(rootPath, filePath, staged),
  );

  ipcMain.handle(
    IPC_CHANNELS.GIT_STAGE_FILE,
    async (_event, { rootPath, filePath }: { rootPath: string; filePath: string }) => {
      await stageFile(rootPath, filePath);
      return { success: true };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.GIT_UNSTAGE_FILE,
    async (_event, { rootPath, filePath }: { rootPath: string; filePath: string }) => {
      await unstageFile(rootPath, filePath);
      return { success: true };
    },
  );

  ipcMain.handle(
    IPC_CHANNELS.GIT_COMMIT,
    (_event, { rootPath, message }: { rootPath: string; message: string }) =>
      commit(rootPath, message),
  );

  // Handle get staged diff (for AI commit message generation)
  ipcMain.handle(
    IPC_CHANNELS.GIT_GET_STAGED_DIFF,
    async (_event, { rootPath }: { rootPath: string }) => {
      return new Promise((resolve) => {
        // Get list of staged files
        exec('git diff --cached --name-only', { cwd: rootPath }, (err, stagedFilesOutput) => {
          if (err || !stagedFilesOutput.trim()) {
            resolve({ stagedFiles: [], diff: '' });
            return;
          }

          const stagedFiles = stagedFilesOutput.trim().split('\n').filter(Boolean);

          // Get the full diff
          exec(
            'git diff --cached',
            { cwd: rootPath, maxBuffer: 10 * 1024 * 1024 },
            (diffErr, diffOutput) => {
              resolve({
                stagedFiles,
                diff: diffErr ? '' : diffOutput,
              });
            },
          );
        });
      });
    },
  );

  // Handle commit message generation using Claude
  ipcMain.handle(
    IPC_CHANNELS.GENERATE_COMMIT_MESSAGE,
    async (_event, { rootPath }: { rootPath: string }) => {
      // Get staged diff first
      const stagedResult = await new Promise<{ stagedFiles: string[]; diff: string }>((resolve) => {
        exec('git diff --cached --name-only', { cwd: rootPath }, (err, stagedFilesOutput) => {
          if (err || !stagedFilesOutput.trim()) {
            resolve({ stagedFiles: [], diff: '' });
            return;
          }

          const stagedFiles = stagedFilesOutput.trim().split('\n').filter(Boolean);

          exec(
            'git diff --cached',
            { cwd: rootPath, maxBuffer: 10 * 1024 * 1024 },
            (diffErr, diffOutput) => {
              resolve({
                stagedFiles,
                diff: diffErr ? '' : diffOutput,
              });
            },
          );
        });
      });

      if (stagedResult.stagedFiles.length === 0) {
        return { message: '', error: 'No staged files' };
      }

      // Truncate diff if too long (to avoid token limits)
      const maxDiffLength = 8000;
      const truncatedDiff =
        stagedResult.diff.length > maxDiffLength
          ? stagedResult.diff.slice(0, maxDiffLength) + '\n\n... (diff truncated)'
          : stagedResult.diff;

      // Build prompt for Claude
      const prompt = `Generate a concise git commit message for the following changes.
Follow conventional commits format (feat:, fix:, refactor:, docs:, style:, test:, chore:).
Keep the first line under 72 characters.
Only output the commit message, nothing else.

Staged files:
${stagedResult.stagedFiles.map((f) => `- ${f}`).join('\n')}

Diff:
${truncatedDiff}`;

      // A one-shot headless CLI call: this only transforms the diff into text
      // and runs with tools disabled, so it never touches the repository.
      // The registry's Claude driver, so a test run's launch guard covers it too.
      const result = await runHeadless(prompt, { cwd: rootPath }, getDriver('claude'));

      if (result.isError || !result.text) {
        return { message: '', error: 'Could not generate a commit message' };
      }
      return { message: result.text };
    },
  );

  // A workspace lives in at most one window, and main is the only thing that
  // can say so without two renderers racing to claim it in the same tick.
  //
  // `assignWorkspace` reports whether it actually recorded the assignment —
  // it silently no-ops on a window that's mid-close. Reporting 'took' when
  // it returned false would tell a renderer it holds a workspace main has no
  // record of, which is exactly the two-windows-one-workspace failure this
  // handler exists to prevent. 'focused-elsewhere' is the honest verdict for
  // that case too: from the renderer's point of view it did not get the
  // workspace, and the safe reaction to "did not get it" is to leave its
  // current workspace alone.
  ipcMain.handle(
    IPC_CHANNELS.WINDOW_ACTIVATE_WORKSPACE,
    (event, workspaceId: string | null): ActivateWorkspaceResult => {
      const requesting = BrowserWindow.fromWebContents(event.sender);
      if (!requesting) return { verdict: 'focused-elsewhere' };

      // A window that leaves its workspace stops showing its pages: its
      // webviews unmount, and main lets go of them (the tabs stay).
      const before = getWorkspaceFor(requesting);
      const letGoOfPages = () => {
        if (before && before !== workspaceId) {
          browser.detachWindow(requesting);
          // Its conversations' ports too: a window gets them only for its own workspace.
          conversations?.detachWindow(requesting.webContents.id);
        }
      };

      if (workspaceId === null) {
        // Home shows no workspace, so there is nothing remembered to
        // hand back — but the window did take the change.
        if (!assignWorkspace(requesting, null)) return { verdict: 'focused-elsewhere' };
        letGoOfPages();
        return { verdict: 'took', view: EMPTY_VIEW };
      }

      // A dropdown rendered before another window deleted this workspace
      // still lists it, and clicking it would put an id nothing can
      // resume into the registry — which saveWindowLayout then writes out.
      // 'focused-elsewhere' is already the renderer's "you did not get it,
      // change nothing" path, so no renderer knows this case exists.
      if (!workspaces.getAll().some((workspace) => workspace.id === workspaceId)) {
        return { verdict: 'focused-elsewhere' };
      }

      const holder = findWindowForWorkspace(workspaceId);
      if (holder && holder !== requesting) {
        if (holder.isMinimized()) holder.restore();
        holder.focus();
        return { verdict: 'focused-elsewhere' };
      }

      if (!assignWorkspace(requesting, workspaceId)) {
        return { verdict: 'focused-elsewhere' };
      }
      letGoOfPages();
      // Answered in the same round trip the claim rides on: asking
      // separately would paint the blank composer and correct it a
      // frame later, on every switch.
      return { verdict: 'took', view: rememberedView(workspaceId) };
    },
  );

  ipcMain.handle(IPC_CHANNELS.WINDOW_OPEN, (_event, workspaceId: string | null) => {
    if (workspaceId) {
      focusOrCreate(workspaceId, viewMemoryPort());
    } else {
      createWindow();
    }
  });

  ipcMain.handle(IPC_CHANNELS.APP_GET_COMPUTER_NAME, () => readComputerName());

  // "Open in": main opens only an app it found, on a folder it checked.
  const openIn = createOpenInService();
  ipcMain.handle(IPC_CHANNELS.OPEN_IN_LIST, () => openIn.list());
  ipcMain.handle(IPC_CHANNELS.OPEN_IN_OPEN, (_event, request: unknown) => openIn.open(request));

  ipcMain.on(
    IPC_CHANNELS.WINDOW_SET_VIEW,
    (event, workspaceId: string | null, view: WorkspaceView) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      const held = window ? getWorkspaceFor(window) : undefined;
      // A window on Home has no workspace to remember this against.
      if (!workspaceId) return;
      // Checked against the registry rather than trusted, because a
      // report is composed in the renderer and delivered a round trip
      // later. One that raced a workspace switch still names the
      // workspace it was composed against; filing it under the one this
      // window now holds would overwrite that workspace's memory with a
      // session from the old one, and silently cost it its real view.
      if (workspaceId !== held) return;
      viewMemory.set(workspaceId, view);
    },
  );

  // Last: start() arms the sweep against state defined further up — every
  // session's terminal status, and the windows' own reports. The first sweep
  // itself waits for a window to say what it is showing, so a session a
  // restoring window is about to open is not settled out from under it.
  // Before the sweep: a snooze that ran out while Consola was closed comes
  // back first, so the sweep sees it in play.
  snoozer?.start();
  autoSettler?.start();
  worktreeSweeper?.start();

  return true;
}

/**
 * The ids restoreWindowLayout may point a window at.
 *
 * Only valid once setupIpcHandlers() has returned true — before that,
 * workspaceService is null and every saved window falls back to Home, which
 * is the same as an empty workspace list here.
 */
/** View › Zoom In, Zoom Out and Actual Size (`appZoom.ts`); nothing before main is set up. */
export function zoomAppFromMenu(step: ZoomStep): void {
  if (appZoomDeps) zoomFromMenu(step, appZoomDeps);
}

export function getKnownWorkspaceIds(): Set<string> {
  return new Set((workspaceService?.getAll() ?? []).map((workspace) => workspace.id));
}

/**
 * What a workspace should show, narrowed to what it can actually show.
 *
 * The one read path. Resolving here rather than at write time is what lets
 * every other path stay simple: a session deleted from another window, a
 * provider unbound, a workspace removed — none needs to reach into the memory,
 * because the next read catches it.
 */
function rememberedView(workspaceId: string): WorkspaceView {
  if (!viewMemoryService) return EMPTY_VIEW;
  const workspace = workspaceService?.getAll().find((entry) => entry.id === workspaceId);
  return resolveRememberedView(viewMemoryService.get(workspaceId), workspace, labs());
}

/**
 * The view memory as window-manager needs it, resolved on the way out.
 *
 * Handed to the window manager rather than the service itself so that file
 * keeps knowing nothing about workspace records — the same reason
 * restoreWindowLayout takes a set of ids instead of a WorkspaceService.
 */
export function viewMemoryPort(): ViewMemoryAccess {
  return {
    get: rememberedView,
    set: (workspaceId, view) => viewMemoryService?.set(workspaceId, view),
  };
}

export function cleanupIpcHandlers(): void {
  // The host itself stops at `will-quit` (`setupConversations`), once the windows are gone.
  conversations?.dispose();
  conversations = null;
  conversationSignIn?.dispose();
  conversationSignIn = null;
  workspaceService = null;
  // Every view reached disk as it was set, so there is nothing to flush —
  // only the reference to drop, alongside the other services.
  viewMemoryService = null;
  // The one thing debounced: a quit inside the window must not lose it.
  attentionLedgerService?.flush();
  attentionLedgerService = null;
  autoSettler?.stop();
  autoSettler = null;
  worktreeSweeper?.stop();
  worktreeSweeper = null;
  worktreeCleanupService = null;
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SESSION_DELETE_PREVIEW);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_WORKTREE_CLEANUP);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_LINK_TARGET);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_BROWSER_DEFAULT_VIEWPORT);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_AUTO_SHOW_BROWSER);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_BROWSER_DEFAULT_ZOOM);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_BROWSER_DEFAULT_APPEARANCE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKTREE_CLEANUP_PREVIEW);
  ipcMain.removeHandler(IPC_CHANNELS.WORKTREE_CLEANUP_RUN);
  ipcMain.removeHandler(IPC_CHANNELS.WORKTREE_CLEANUP_HISTORY);
  ipcMain.removeHandler(IPC_CHANNELS.WORKTREE_CLEANUP_IS_MANAGED);
  snoozer?.stop();
  snoozer = null;
  usageLimitService?.stop();
  usageLimitService = null;
  ipcMain.removeHandler(IPC_CHANNELS.USAGE_LIMITS_SNAPSHOT);
  if (onSnoozeResume) {
    powerMonitor.removeListener('resume', onSnoozeResume);
    onSnoozeResume = null;
  }
  ipcMain.removeHandler(IPC_CHANNELS.ATTENTION_SNOOZE);
  ipcMain.removeHandler(IPC_CHANNELS.ATTENTION_WAKE);
  ipcMain.removeHandler(IPC_CHANNELS.ATTENTION_SETTLE_MANY);
  ipcMain.removeHandler(IPC_CHANNELS.ATTENTION_UNSETTLE_MANY);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_SNOOZE_PRESETS);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_SNOOZE_AT_USAGE_LIMIT);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_CONVERSATION_RUNTIME_MODE);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_AGENT_BROWSER_ACCESS);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_BROWSER_SEARCH_ENGINE);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_BROWSER_CUSTOM_SEARCH_URL);
  ipcMain.removeHandler(IPC_CHANNELS.ATTENTION_SETTLE);
  ipcMain.removeHandler(IPC_CHANNELS.ATTENTION_UNSETTLE);
  ipcMain.removeHandler(IPC_CHANNELS.ATTENTION_RESTORE);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_GET);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_SET_AUTO_SETTLE_DAYS);
  ipcMain.removeHandler(IPC_CHANNELS.PREFERENCES_ACKNOWLEDGE_AUTO_SETTLE);
  ipcMain.removeHandler(IPC_CHANNELS.ATTENTION_SNAPSHOT);
  ipcMain.removeAllListeners(IPC_CHANNELS.ATTENTION_VIEWING);
  ipcMain.removeAllListeners(IPC_CHANNELS.ATTENTION_FOCUSED);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_GET_SNAPSHOT);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_IMPORT);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_CREATE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_UPDATE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_DELETE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_MOVE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_CHECKOUT_CONTEXT);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SESSION_CREATE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SESSION_UPDATE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SESSION_DELETE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SESSION_FORK);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SESSION_SWITCH_PREVIEW);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SESSION_SWITCH_HARNESS);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SESSION_REGENERATE_TITLE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_ADD_SCOPE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_UPDATE_SCOPE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_REMOVE_SCOPE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SET_PROVIDER_BINDING);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_SET_ACTIONS);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_GROUP_CREATE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_GROUP_UPDATE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_GROUP_ARCHIVE);
  ipcMain.removeHandler(IPC_CHANNELS.WORKSPACE_GROUP_RESTORE);

  ipcMain.removeHandler(IPC_CHANNELS.HARNESS_GET_SNAPSHOT);
  ipcMain.removeHandler(IPC_CHANNELS.HARNESS_IMPORT);
  ipcMain.removeHandler(IPC_CHANNELS.HARNESS_ADD);
  ipcMain.removeHandler(IPC_CHANNELS.HARNESS_UPDATE);
  ipcMain.removeHandler(IPC_CHANNELS.HARNESS_ARCHIVE);
  ipcMain.removeHandler(IPC_CHANNELS.HARNESS_RESTORE);

  inboxService?.stop();
  inboxService = null;
  worktreeService = null;
  if (onBrowserWindowFocus) {
    app.removeListener('browser-window-focus', onBrowserWindowFocus);
    onBrowserWindowFocus = null;
  }
  ipcMain.removeHandler(IPC_CHANNELS.INBOX_DETAILS);
  if (protocol.isProtocolHandled(WORK_ITEM_ASSET_SCHEME)) protocol.unhandle(WORK_ITEM_ASSET_SCHEME);
  ipcMain.removeHandler(IPC_CHANNELS.INBOX_MUTATE);
  ipcMain.removeHandler(IPC_CHANNELS.INBOX_GET);
  ipcMain.removeHandler(IPC_CHANNELS.INBOX_REFRESH);
  ipcMain.removeHandler(IPC_CHANNELS.PROVIDER_PROBE);
  ipcMain.removeHandler(IPC_CHANNELS.PROVIDER_RESOLVE_REPOS);
  ipcMain.removeHandler(IPC_CHANNELS.PROVIDER_LAUNCH_WORK_ITEM);
  ipcMain.removeHandler(IPC_CHANNELS.PROVIDER_RUN_ACTION_IN_SESSION);
  ipcMain.removeHandler(IPC_CHANNELS.PROVIDER_CLONE_REPO);
  ipcMain.removeHandler(IPC_CHANNELS.PROVIDER_FIND_BRANCH_PULL_REQUEST);

  automationService?.shutdown();
  automationService = null;
  if (onPowerResume) {
    powerMonitor.removeListener('resume', onPowerResume);
    onPowerResume = null;
  }
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_GET_SNAPSHOT);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_RUN_NOW);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_ALLOW);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_CHECK_SERVER);
  removeSecretsIpc(ipcMain);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_LIST_RUN_TARGETS);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_APPROVE);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_DISMISS);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_OPEN_FILE);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_RECHECK);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_ADD_ASSIGNED_REVIEWS);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_GET_RUN);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_READ_CONVERSATION);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_READ_STEP_CONVERSATION);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_LIST_RUNS);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_GET_RUN_DEFINITION);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_GET_STEP_DETAIL);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_READ_STEP_LOG);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_READ_ARTIFACT);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_OPEN_RUN_CHECKOUT);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_RETRY);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_GET_GATE);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_ANSWER_GATE);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_STOP);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_ADD_TEMPLATE);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_START_AUTHORING);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_ACKNOWLEDGE);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_GET_ENTRY);
  ipcMain.removeHandler(IPC_CHANNELS.AUTOMATIONS_GET_ENTRY_AGENTS);

  // Clean up all terminal services
  ipcMain.removeHandler(IPC_CHANNELS.SHELL_ATTACH);
  ipcMain.removeHandler(IPC_CHANNELS.SHELL_RESTART);
  ipcMain.removeAllListeners(IPC_CHANNELS.SHELL_INPUT);
  ipcMain.removeAllListeners(IPC_CHANNELS.SHELL_RESIZE);
  ipcMain.removeHandler(IPC_CHANNELS.SHELL_PROCESSES);
  ipcMain.removeHandler(IPC_CHANNELS.SHELL_CLOSE);
  shellManager?.destroyAll();
  shellManager = null;
  browserHandlers?.remove();
  browserHandlers = null;
  // Before the pages go, so no connection outlives the page it drives.
  pageDriver?.closeAll();
  pageDriver = null;
  pageDebuggers?.releaseAll();
  pageDebuggers = null;
  appZoomDeps = null;
  browserService?.destroyAll();
  browserService = null;
  terminalManager?.destroyAll();
  terminalManager = null;

  // Remove terminal IPC listeners
  ipcMain.removeAllListeners(IPC_CHANNELS.TERMINAL_INPUT);
  ipcMain.removeAllListeners(IPC_CHANNELS.TERMINAL_PASTE);
  ipcMain.removeAllListeners(IPC_CHANNELS.TERMINAL_RESIZE);
  ipcMain.removeAllListeners(IPC_CHANNELS.TERMINAL_RESTART);
  ipcMain.removeAllListeners(IPC_CHANNELS.TERMINAL_DETACH);
  ipcMain.removeAllListeners(IPC_CHANNELS.TERMINAL_DESTROY);
  ipcMain.removeHandler(IPC_CHANNELS.CONDUCTOR_CREATE);
  ipcMain.removeHandler(IPC_CHANNELS.SESSION_FAN_OUT);
  ipcMain.removeHandler(IPC_CHANNELS.SCOPE_LIST_REPOS);

  ipcMain.removeHandler(IPC_CHANNELS.TERMINAL_CREATE);
  ipcMain.removeHandler(IPC_CHANNELS.TERMINAL_STATUS_SNAPSHOT);

  // Remove Claude CLI query handlers
  ipcMain.removeHandler(IPC_CHANNELS.HARNESS_PROBE);
  ipcMain.removeHandler(IPC_CHANNELS.HARNESS_SESSION_MODEL);
  ipcMain.removeHandler(IPC_CHANNELS.HARNESS_CAPABILITIES);

  // Remove dialog IPC handlers
  ipcMain.removeHandler(IPC_CHANNELS.DIALOG_SELECT_FOLDERS);
  ipcMain.removeHandler(IPC_CHANNELS.DIALOG_SELECT_FOLDER);

  // Remove file IPC handlers
  ipcMain.removeHandler(IPC_CHANNELS.FILE_READ);
  ipcMain.removeHandler(IPC_CHANNELS.FILE_LIST_DIRECTORY);

  // Remove git IPC handlers
  ipcMain.removeHandler(IPC_CHANNELS.GIT_GET_STATUS);
  ipcMain.removeHandler(IPC_CHANNELS.GIT_GET_CHECKOUT);
  ipcMain.removeHandler(IPC_CHANNELS.GIT_GET_BRANCH_FACTS);
  ipcMain.removeHandler(IPC_CHANNELS.GIT_GET_DIFF);
  ipcMain.removeHandler(IPC_CHANNELS.GIT_STAGE_FILE);
  ipcMain.removeHandler(IPC_CHANNELS.GIT_UNSTAGE_FILE);
  ipcMain.removeHandler(IPC_CHANNELS.GIT_COMMIT);
  ipcMain.removeHandler(IPC_CHANNELS.GIT_GET_STAGED_DIFF);
  ipcMain.removeHandler(IPC_CHANNELS.GENERATE_COMMIT_MESSAGE);

  // Remove window identity IPC handlers
  ipcMain.removeHandler(IPC_CHANNELS.WINDOW_ACTIVATE_WORKSPACE);
  ipcMain.removeHandler(IPC_CHANNELS.WINDOW_OPEN);
  ipcMain.removeHandler(IPC_CHANNELS.APP_GET_COMPUTER_NAME);
  ipcMain.removeHandler(IPC_CHANNELS.OPEN_IN_LIST);
  ipcMain.removeHandler(IPC_CHANNELS.OPEN_IN_OPEN);
  ipcMain.removeAllListeners(IPC_CHANNELS.WINDOW_SET_VIEW);
}
