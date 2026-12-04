// Only the Electron boundary is mocked. All product components and stores are
// imported unchanged from the desktop renderer. Nothing executes or leaves the browser.
import {
  workspaces as seedWorkspaces,
  harnesses as seedHarnesses,
  inboxes,
  files,
  diff,
  details,
  mergeStateOf,
} from './fixtures';
import { substitutePlaceholders } from '../../desktop/src/shared/workItemPrompt';
import { DEFAULT_DIMENSIONS } from '../../desktop/src/shared/constants';
import { createLabelRecord } from '../../desktop/src/shared/workspace';
import { MACHINE_DRIVERS } from '../../desktop/src/shared/machineConversation';
import type { Workspace, Session, NewSessionFields } from '../../desktop/src/shared/workspace';
import type { WorkspaceView, TerminalCreateOptions } from '../../desktop/src/shared/types';
import type { WorkItemRef } from '../../desktop/src/shared/workItems';
import type { WorkItemDetails, WorkItemMutation } from '../../desktop/src/shared/workItemDetails';
import type { GitStatusResult } from '../../desktop/src/renderer/types/electron';
import type { BrowserSnapshotMessage } from '../../desktop/src/shared/browser';
import { browserMock } from './mockBrowser';

/**
 * Every `window.*API` the desktop declares, optional ones included, less those
 * the demo leaves out, so a bridge added to the app is a type error here before
 * it is an error page on the site. `installMock` assigns them all from one
 * object of this type.
 */
type DemoBridge = Omit<Required<Pick<Window, Extract<keyof Window, `${string}API`>>>, Unprovided>;
/** Only names `Window` declares, so one renamed or removed in the app fails here. */
type WindowKeys<K extends keyof Window> = K;
/**
 * Left out because the renderer checks each one exists before using it. The
 * bridges for the first four answer as if nothing were there (no attention
 * records, default preferences, no worktree cleanup, no usage limits), and
 * `AppUpdates`, which reads `appUpdateAPI` itself, shows no update status.
 */
type Unprovided = WindowKeys<
  'attentionAPI' | 'preferencesAPI' | 'worktreeCleanupAPI' | 'usageLimitsAPI' | 'appUpdateAPI'
>;

function channel<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    subscribe: (fn: (value: T) => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    emit: (value: T) => listeners.forEach((fn) => fn(structuredClone(value))),
  };
}
export function notify(message: string) {
  document.dispatchEvent(new CustomEvent('demo:notice', { detail: message }));
}
const noSubscription = () => () => {};
const workspaceEvents = channel<Workspace[]>();
const dataEvents = channel<{ instanceId: string; data: string }>();
// oxlint-disable-next-line typescript/no-explicit-any -- a stand-in: the bridge's own types say what subscribers get
const inboxEvents = channel<any>();
// oxlint-disable-next-line typescript/no-explicit-any -- a stand-in: the bridge's own types say what subscribers get
const harnessEvents = channel<any>();
const workspaceChanged = channel<string | null>();
const browserEvents = channel<BrowserSnapshotMessage>();
const workspaces = structuredClone(seedWorkspaces);
const harnesses = structuredClone(seedHarnesses);
// Sprocket has no Inbox: it opens on its conversation that waits for an approval.
const views = new Map<string, WorkspaceView>([
  ['sprocket', { activeSessionId: 'ship-search-fix', overlay: null }],
]);
const transcripts = new Map<string, string>();
const inputs = new Map<string, string>();
const prompts = new Map<string, string>();
const changes = new Map<string, GitStatusResult['files']>();
const itemDetails = new Map<string, WorkItemDetails>();
let sequence = 0;
/** The workspace the demo's one window shows, as main would know it. */
let windowWorkspace: string | null = 'acme';
function workspace(id: string) {
  const value = workspaces.find((w) => w.id === id);
  if (!value) throw new Error('Choose a demo workspace.');
  return value;
}
function publish() {
  workspaceEvents.emit(workspaces);
}
function cwdFor(instanceId: string) {
  const w = workspaces.find((w) => w.sessions.some((s) => s.instanceId === instanceId));
  return (
    w?.sessions.find((s) => s.instanceId === instanceId)?.cwd ||
    w?.scopes[0]?.path ||
    '/demo/acme/platform'
  );
}
function snapshot(id: string) {
  return { workspaceId: id, items: inboxes[id] || [], fetchedAt: Date.now() };
}
/** A worktree is created under `.worktrees/<branch>`, so its folder names its branch. */
function branchOf(path: string) {
  return path.split('/.worktrees/')[1] || 'main';
}
/** One copy per item, so what the demo "posts" stays until the page reloads. */
function detailsFor(workspaceId: string, ref: WorkItemRef) {
  const key = `${workspaceId}:${ref.repo}#${ref.number}`;
  const item = inboxes[workspaceId]?.find(
    (i) =>
      i.workItem.repo === ref.repo &&
      i.workItem.type === ref.type &&
      i.workItem.number === ref.number,
  );
  if (!item) throw new Error('This sample work item has no details.');
  if (!itemDetails.has(key)) {
    itemDetails.set(
      key,
      details(item, workspace(workspaceId).provider?.accountLogin || 'alex-work'),
    );
  }
  return itemDetails.get(key)!;
}
/** Apply what the pane asked for to the sample copy; the rest only says nothing was sent. */
function mutate(d: WorkItemDetails, m: WorkItemMutation) {
  const post = (body: string) => ({
    id: crypto.randomUUID(),
    author: d.viewer,
    body,
    url: d.url,
    createdAt: new Date().toISOString(),
    reactions: [],
    viewerCanEdit: true,
  });
  if (m.kind === 'comment') d.timeline.push({ kind: 'comment', ...post(m.body) });
  if ((m.kind === 'close' || m.kind === 'reopen') && m.comment) {
    d.timeline.push({ kind: 'comment', ...post(m.comment) });
  }
  if (m.kind === 'close') d.state = 'closed';
  if (m.kind === 'reopen') d.state = 'open';
  if (m.kind === 'ready') d.isDraft = m.draft;
  if (m.kind === 'merge') d.state = 'merged';
  if (m.kind === 'edit') {
    d.title = m.title;
    d.body = d.description.body = m.body;
  }
  if (m.kind === 'review') {
    const state =
      m.event === 'approve'
        ? 'APPROVED'
        : m.event === 'request-changes'
          ? 'CHANGES_REQUESTED'
          : 'COMMENTED';
    d.timeline.push({ kind: 'review', state, ...post(m.body) });
    if (state !== 'COMMENTED') {
      d.reviewers = [
        ...d.reviewers.filter((r) => r.who.login !== d.viewer.login),
        {
          who: d.viewer,
          isTeam: false,
          state: state === 'APPROVED' ? 'approved' : 'changes-requested',
        },
      ];
      d.reviewDecision = state;
      d.mergeState = mergeStateOf(d);
    }
  }
  notify(
    'Sample only: nothing was sent to GitHub. The desktop app posts this to the real pull request.',
  );
}
function createSession(workspaceId: string, fields: Partial<NewSessionFields>): Session {
  const w = workspace(workspaceId);
  const id = crypto.randomUUID();
  const record = {
    id,
    workspaceId,
    instanceId: `demo-${id}`,
    claudeSessionId: id,
    name: 'New Session',
    nameIsUserSet: true,
    hasStarted: false,
    harnessId: w.defaultHarnessId,
    scopeId: w.scopes[0].id,
    kind: 'interactive' as const,
    createdAt: Date.now(),
    lastActiveAt: Date.now(),
    ...fields,
  };
  w.sessions.push(record);
  publish();
  return structuredClone(record);
}
function write(instanceId: string, text: string) {
  transcripts.set(instanceId, (transcripts.get(instanceId) || '') + text);
  dataEvents.emit({ instanceId, data: text });
}
const cyan = (text: string) => `\x1b[36m${text}\x1b[0m`;
const green = (text: string) => `\x1b[32m${text}\x1b[0m`;
function initialTerminal(options: TerminalCreateOptions) {
  const prompt = prompts.get(options.instanceId) || options.initialPrompt;
  const title =
    options.driverId === 'codex'
      ? '›_ Codex'
      : options.driverId === 'antigravity'
        ? '▲ Antigravity'
        : '✳ Claude Code';
  if (options.instanceId === 'demo-retry') {
    return `${cyan(title)}\r\n${options.cwd}\r\n\r\n❯ Review PR #248 and fix the retry guard.\r\n\r\n${green('✓')} Read the PR diff and traced error handling.\r\n${green('✓')} Added a guard for non-retryable errors.\r\n${green('✓')} Added a regression test.\r\n${green('✓')} 8 tests passed (sample result).\r\n\r\nThe changes are ready for your review.\r\nInspect the diff, approve files, and try a commit.\r\n\r\n${cyan('Interactive demo · simulated agent output')}\r\nTry "run tests" or "help".\r\n\r\n❯ `;
  }
  return `\x1b[1m${cyan(title)}\x1b[0m\r\n${options.cwd}\r\n\r\n${prompt ? `❯ ${prompt}\r\n\r\n` : ''}${prompt ? `${green('✓')} Read the pull request and related tests.\r\n\r\nFound an edge case: client errors are retried.\r\nAdd an isRetryable guard and a regression test.\r\n\r\n` : `${green('✓')} Your session is ready.\r\n\r\n`}${cyan('Interactive demo · simulated agent output')}\r\nTry "fix the retry guard", "run tests", or "help".\r\n\r\n❯ `;
}
function submit(instanceId: string, input: string) {
  const message = input.trim();
  write(instanceId, '\r\n\r\n');
  if (/fix|implement|guard|change|build/i.test(message)) {
    const cwd = cwdFor(instanceId);
    changes.set(cwd, [
      { path: 'src/lib/retry.ts', status: 'modified' },
      { path: 'src/lib/retry.test.ts', status: 'untracked' },
    ]);
    write(
      instanceId,
      `${green('✓')} Added the retry guard and regression test.\r\n${green('✓')} 8 tests passed.\r\n\r\nThe sample changes are ready in Git Changes.\r\n`,
    );
    document.dispatchEvent(new CustomEvent('demo:changes', { detail: cwd }));
  } else if (/test/i.test(message)) {
    write(
      instanceId,
      `${green('PASS')} src/lib/retry.test.ts\r\n${green('✓')} 8 tests passed (sample result).\r\n`,
    );
  } else if (/review|diff/i.test(message)) {
    write(
      instanceId,
      'Review finding: retry only transient failures.\r\nTry "fix the retry guard" to apply the sample fix.\r\n',
    );
  } else {
    write(
      instanceId,
      'This browser demo uses sample responses, not a live agent.\r\nTry "fix the retry guard", "run tests", or open Inbox\r\nand launch a PR action. Nothing is sent to a service.\r\n',
    );
  }
  write(instanceId, '\r\n❯ ');
}
function input(instanceId: string, data: string) {
  for (const char of data.replace(/\x1b\[200~|\x1b\[201~/g, '')) {
    const current = inputs.get(instanceId) || '';
    if (char === '\r' || char === '\n') {
      inputs.set(instanceId, '');
      submit(instanceId, current);
    } else if (char === '\x7f') {
      if (current) {
        inputs.set(instanceId, current.slice(0, -1));
        write(instanceId, '\b \b');
      }
    } else if (char >= ' ' && char !== '\x7f') {
      inputs.set(instanceId, current + char);
      write(instanceId, char);
    }
  }
}
export function installMock() {
  // Desktop stores may persist UI preferences. Keep this demo entirely in memory,
  // separate from the host site's storage, and reset it by reloading the iframe.
  const memory = new Map<string, string>();
  const storage: Storage = {
    get length() {
      return memory.size;
    },
    clear: () => memory.clear(),
    getItem: (key) => memory.get(key) ?? null,
    key: (index) => [...memory.keys()][index] ?? null,
    removeItem: (key) => {
      memory.delete(key);
    },
    setItem: (key, value) => {
      memory.set(key, String(value));
    },
  };
  Object.defineProperty(window, 'localStorage', { value: storage });
  storage.setItem(
    'consola-settings',
    JSON.stringify({ state: { theme: 'dark', terminalFontSize: 12 }, version: 0 }),
  );

  const windowAPI: Window['windowAPI'] = {
    context: { workspaceId: windowWorkspace, activeSessionId: 'onboarding', overlay: null },
    activateWorkspace: async (id) => {
      windowWorkspace = id;
      return {
        verdict: 'took',
        view: views.get(id || '') || {
          activeSessionId: workspaces.find((w) => w.id === id)?.sessions[0]?.id || null,
          overlay: 'inbox',
        },
      };
    },
    setView: (id, view) => {
      if (id) views.set(id, view);
    },
    onWorkspaceChanged: workspaceChanged.subscribe,
    onActivateSession: noSubscription,
    onQuitShortcut: noSubscription,
    onOpenSettings: noSubscription,
    onShowAutomations: noSubscription,
    getComputerName: async () => null,
    openWindow: async (id) => {
      if (id) {
        windowWorkspace = id;
        workspaceChanged.emit(id);
      } else {
        notify(
          'The desktop app can open additional windows. This demo stays in one browser frame.',
        );
      }
    },
  };
  const workspaceAPI: Window['workspaceAPI'] = {
    getSnapshot: async () => ({ workspaces: structuredClone(workspaces), needsImport: false }),
    importState: async () => false,
    onChanged: workspaceEvents.subscribe,
    createWorkspace: async (name, path, isGitRepo, defaultHarnessId) => {
      const id = crypto.randomUUID();
      const w = {
        ...structuredClone(seedWorkspaces[1]),
        id,
        name,
        defaultHarnessId: defaultHarnessId || 'codex-personal',
        scopes: [{ id: `${id}-repo`, name, path, isGitRepo, createdAt: Date.now() }],
        sessions: [],
        groups: [],
      };
      workspaces.push(w);
      publish();
      return structuredClone(w);
    },
    updateWorkspace: async (id, updates) => {
      Object.assign(workspace(id), updates);
      publish();
    },
    deleteWorkspace: async (id) => {
      const index = workspaces.findIndex((w) => w.id === id);
      if (index >= 0) workspaces.splice(index, 1);
      publish();
    },
    moveWorkspace: async (id, before) => {
      const w = workspace(id);
      workspaces.splice(workspaces.indexOf(w), 1);
      const index = workspaces.findIndex((w) => w.id === before);
      workspaces.splice(index < 0 ? workspaces.length : index, 0, w);
      publish();
    },
    createSession: async (id, fields, checkout) => {
      // As main's `startsAsConversation`, with a machine host always there: a window's
      // interactive session on a harness the host runs is a conversation, which the demo draws
      // from memory (`conversation/sessionConversation.ts`).
      const harness = harnesses.find(
        (h) => h.id === (fields.harnessId ?? workspace(id).defaultHarnessId),
      );
      const conversation =
        (fields.kind ?? 'interactive') === 'interactive' &&
        !fields.toolPolicy &&
        !fields.automation &&
        harness !== undefined &&
        !harness.archived &&
        MACHINE_DRIVERS.includes(harness.driverId);
      const record = createSession(id, conversation ? { ...fields, onMachineHost: true } : fields);
      if (checkout?.mode === 'new') {
        const saved = workspace(id).sessions.find((s) => s.id === record.id)!;
        saved.cwd = `${workspace(id).scopes[0].path}/.worktrees/${checkout.branchName || 'demo'}`;
        publish();
        return structuredClone(saved);
      }
      return record;
    },
    updateSession: async (id, sessionId, updates) => {
      Object.assign(workspace(id).sessions.find((s) => s.id === sessionId)!, updates);
      publish();
    },
    // The demo has no model to write a title with; the name stays as it is.
    regenerateSessionTitle: async () => {},
    // The demo makes no worktrees, so a delete is only a delete: nothing to report, and no
    // worktree to offer removing (an answer to remove one changes nothing).
    previewSessionDelete: async () => ({ worktree: null }),
    deleteSession: async (id, sessionId) => {
      const w = workspace(id);
      w.sessions = w.sessions.filter((s) => s.id !== sessionId);
      publish();
      return undefined;
    },
    // Carrying a conversation to another CLI needs the CLIs, so every harness says no.
    previewHarnessSwitch: async (id, sessionId) => {
      const current = workspace(id).sessions.find((s) => s.id === sessionId)?.harnessId;
      return harnesses
        .filter((h) => h.id !== current && h.enabled && !h.archived)
        .map((h) => ({
          harnessId: h.id,
          ok: false as const,
          reason: 'Switching harnesses runs in the desktop app.',
        }));
    },
    switchHarness: async () => {
      throw new Error('Switching harnesses runs in the desktop app.');
    },
    // The label calls keep `WorkspaceService`'s rules: an unknown label changes
    // nothing, and an emoji, colour or list cleared away is absent, not empty.
    createLabel: async (id, fields) => {
      const label = createLabelRecord(fields);
      workspace(id).labels.push(label);
      publish();
      return structuredClone(label);
    },
    updateLabel: async (id, labelId, fields) => {
      const label = workspace(id).labels.find((l) => l.id === labelId);
      if (label) {
        Object.assign(label, fields);
        if (label.emoji === undefined) delete label.emoji;
        if (label.color === undefined) delete label.color;
      }
      publish();
    },
    deleteLabel: async (id, labelId) => {
      const w = workspace(id);
      const index = w.labels.findIndex((l) => l.id === labelId);
      if (index < 0) return null;
      const carriers = w.sessions.filter((s) => s.labelIds?.includes(labelId));
      const [label] = w.labels.splice(index, 1);
      for (const s of carriers) {
        const rest = s.labelIds!.filter((l) => l !== labelId);
        if (rest.length) s.labelIds = rest;
        else delete s.labelIds;
      }
      publish();
      return { label, index, sessionIds: carriers.map((s) => s.id) };
    },
    restoreLabel: async (id, removed) => {
      const w = workspace(id);
      if (!w.labels.some((l) => l.id === removed.label.id)) {
        w.labels.splice(Math.min(removed.index, w.labels.length), 0, removed.label);
      }
      for (const s of w.sessions) {
        if (removed.sessionIds.includes(s.id) && !s.labelIds?.includes(removed.label.id)) {
          s.labelIds = [...(s.labelIds || []), removed.label.id];
        }
      }
      publish();
    },
    assignLabel: async (id, sessionId, labelId) => {
      const w = workspace(id);
      if (!w.labels.some((l) => l.id === labelId)) throw new Error(`No label ${labelId}`);
      const s = w.sessions.find((s) => s.id === sessionId);
      if (s && !s.labelIds?.includes(labelId)) s.labelIds = [...(s.labelIds || []), labelId];
      publish();
    },
    unassignLabel: async (id, sessionId, labelId) => {
      const s = workspace(id).sessions.find((s) => s.id === sessionId);
      if (s?.labelIds) s.labelIds = s.labelIds.filter((l) => l !== labelId);
      publish();
    },
    createGroup: async (id, fields) => {
      const group = { id: crypto.randomUUID(), createdAt: Date.now(), ...fields };
      workspace(id).groups.push(group);
      publish();
      return structuredClone(group);
    },
    updateGroup: async (id, groupId, fields) => {
      Object.assign(workspace(id).groups.find((g) => g.id === groupId)!, fields);
      publish();
    },
    archiveGroup: async (id, groupId) => {
      workspace(id).groups.find((g) => g.id === groupId)!.archivedAt = Date.now();
      publish();
    },
    restoreGroup: async (id, groupId) => {
      delete workspace(id).groups.find((g) => g.id === groupId)!.archivedAt;
      publish();
    },
    addScope: async (id, fields) => {
      const scope = { id: crypto.randomUUID(), createdAt: Date.now(), ...fields };
      workspace(id).scopes.push(scope);
      publish();
      return structuredClone(scope);
    },
    updateScope: async (id, scopeId, fields) => {
      Object.assign(workspace(id).scopes.find((s) => s.id === scopeId)!, fields);
      publish();
    },
    removeScope: async (id, scopeId) => {
      const w = workspace(id);
      if (w.sessions.some((s) => s.scopeId === scopeId)) {
        throw new Error('This repository still has sessions.');
      }
      w.scopes = w.scopes.filter((s) => s.id !== scopeId);
      publish();
    },
    setProviderBinding: async (id, binding) => {
      workspace(id).provider = binding || undefined;
      publish();
    },
    setActions: async (id, actions, sectionDefaults) => {
      Object.assign(workspace(id), { actions, sectionDefaults });
      publish();
    },
    listScopeRepos: async (id) => workspace(id).scopes.map((s) => ({ name: s.name, path: s.path })),
    checkoutContext: async (id) => ({
      branch: 'main',
      refs: ['main', 'feat/onboarding'],
      localBranches: ['main', 'feat/onboarding'],
      worktrees: [
        { path: workspace(id).scopes[0].path, branch: 'main', head: 'demo123', current: true },
      ],
    }),
    forkSession: async (id, sessionId) => {
      const source = workspace(id).sessions.find((s) => s.id === sessionId);
      if (!source) throw new Error('Choose a demo session.');
      const fork = createSession(id, {
        name: `${source.name} (full tools)`,
        harnessId: source.harnessId,
        model: source.model,
        scopeId: source.scopeId,
        kind: 'interactive',
        cwd: source.cwd,
        groupId: source.groupId,
        workItem: source.workItem,
        workItemAction: source.workItemAction,
      });
      const transcript = transcripts.get(source.instanceId);
      if (transcript) transcripts.set(fork.instanceId, transcript);
      return fork;
    },
    fanOut: async (intent) => {
      const group = await workspaceAPI.createGroup(intent.workspaceId, {
        name: intent.groupName,
      });
      const created = intent.targetPaths.map((path) =>
        createSession(intent.workspaceId, {
          scopeId: intent.scopeId,
          groupId: group.id,
          name: intent.groupName,
          cwd: path,
        }),
      );
      return { group, created, failed: [] };
    },
  };
  const harnessStateAPI: Window['harnessStateAPI'] = {
    getSnapshot: async () => ({ harnesses: structuredClone(harnesses), needsImport: false }),
    importState: async () => false,
    onChanged: harnessEvents.subscribe,
    addHarness: async (fields) => {
      const h = {
        enabled: true,
        archived: false,
        isBuiltIn: false,
        extraArgs: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...fields,
      };
      harnesses.push(h);
      harnessEvents.emit(harnesses);
      return h;
    },
    updateHarness: async (id, fields) => {
      Object.assign(harnesses.find((h) => h.id === id)!, fields);
      harnessEvents.emit(harnesses);
    },
    archiveHarness: async (id) => {
      harnesses.find((h) => h.id === id)!.archived = true;
      harnessEvents.emit(harnesses);
    },
    restoreHarness: async (id) => {
      harnesses.find((h) => h.id === id)!.archived = false;
      harnessEvents.emit(harnesses);
    },
  };
  const harnessAPI: Window['harnessAPI'] = {
    probe: async (fields) => ({
      available: true,
      version: 'Demo',
      resolvedBinary: fields.driverId || 'claude',
    }),
    getSessionModel: async () => null,
    getCapabilities: async () => ({
      supported: false,
      reason: 'Live CLI discovery is available in the desktop app.',
    }),
  };
  const inboxAPI: Window['inboxAPI'] = {
    getInbox: async (id) => snapshot(id),
    refreshInbox: async (id) => {
      inboxEvents.emit(snapshot(id));
    },
    onInboxChanged: inboxEvents.subscribe,
    getDetails: async (id, ref) => structuredClone(detailsFor(id, ref)),
    mutateItem: async (id, ref, mutation) => mutate(detailsFor(id, ref), mutation),
  };
  const providerAPI: Window['providerAPI'] = {
    probe: async () => ({
      available: true,
      version: 'Demo',
      accounts: [
        { login: 'alex-work', active: true },
        { login: 'alex-builds', active: false },
      ],
    }),
    resolveRepos: async (id, repos) =>
      Object.fromEntries(repos.map((repo) => [repo, workspace(id).scopes[0]?.path])),
    launchWorkItem: async (id, ref, choice) => {
      const w = workspace(id);
      const action = 'id' in choice ? w.actions.find((a) => a.id === choice.id) : undefined;
      const item = inboxes[id]?.find((i) => i.workItem.number === ref.number);
      const seedPrompt = `${ref.repo} #${ref.number}: ${item?.title || 'Sample work item'}\r\n${substitutePlaceholders(action?.prompt || ('customPrompt' in choice ? choice.customPrompt : ''), ref, item)}`;
      const s = createSession(id, {
        name: item?.title || 'Sample work item',
        groupId: action?.groupId,
        scopeId: w.scopes[0].id,
        workItem: ref,
        workItemAction: action?.name || 'Custom prompt',
      });
      prompts.set(s.instanceId, seedPrompt);
      notify('Session started with your saved prompt. Try “fix the retry guard” in the terminal.');
      return { ok: true, session: s, seedPrompt };
    },
    runActionInSession: async (id, _sessionId, actionId) => {
      const action = workspace(id).actions.find((a) => a.id === actionId);
      notify(
        action?.conversation === 'fresh'
          ? `“${action.name}” would start a fresh conversation in this session. No CLI runs in this demo.`
          : `“${action?.name ?? 'This action'}” would continue this session’s conversation. No CLI runs in this demo.`,
      );
      return { ok: true };
    },
    cloneRepo: async (_id, _repo, destination) => ({ ok: true, path: destination }),
    // As main answers once it has read the folder's branch: for that branch,
    // so the info panel says there is none rather than looking for good.
    findBranchPullRequest: async (_id, dir) => ({ kind: 'none', branch: branchOf(dir) }),
  };
  changes.set('/demo/acme/platform', [
    { path: 'src/lib/retry.ts', status: 'modified' },
    { path: 'src/lib/retry.test.ts', status: 'untracked' },
  ]);
  const gitAPI: Window['gitAPI'] = {
    getStatus: async (path) => ({
      files: structuredClone(changes.get(path) || []),
      stats: {
        modifiedCount: changes.get(path)?.length || 0,
        addedLines: changes.get(path)?.length ? 9 : 0,
        removedLines: changes.get(path)?.length ? 1 : 0,
      },
      isGitRepo: true,
      branch: branchOf(path),
    }),
    getCheckout: async (path) => ({
      kind: path.includes('/.worktrees/') ? 'worktree' : 'main',
      root: path,
      mainCheckout: path.split('/.worktrees/')[0],
      branch: branchOf(path),
    }),
    // A main checkout on main is level with origin/main, its own upstream,
    // so it has no base line. A worktree's branch has one commit to push and
    // two files changed since main.
    getBranchFacts: async (path) => {
      const branch = branchOf(path);
      if (branch === 'main') {
        return { upstream: { ref: 'origin/main', ahead: 0, behind: 0 }, base: null };
      }
      return {
        upstream: { ref: `origin/${branch}`, ahead: 1, behind: 0 },
        base: { ref: 'origin/main', files: 2, additions: 9, deletions: 1 },
      };
    },
    getDiff: async (_path, file, staged) => diff(file, staged),
    stageFile: async (path, file) => {
      const f = changes.get(path)?.find((f) => f.path === file);
      if (f) f.status = 'staged';
      return { success: true };
    },
    unstageFile: async (path, file) => {
      const f = changes.get(path)?.find((f) => f.path === file);
      if (f) f.status = file.endsWith('.test.ts') ? 'untracked' : 'modified';
      return { success: true };
    },
    commit: async (path) => {
      const staged = (changes.get(path) || []).filter((f) => f.status === 'staged');
      if (!staged.length) return { success: false, error: 'Approve a file to stage it first.' };
      changes.set(
        path,
        (changes.get(path) || []).filter((f) => f.status !== 'staged'),
      );
      notify('Sample commit created in this demo. No repository was changed.');
      return { success: true };
    },
    getStagedDiff: async (path) => ({
      stagedFiles: (changes.get(path) || [])
        .filter((f) => f.status === 'staged')
        .map((f) => f.path),
      diff: diff('src/lib/retry.ts', true).newContent,
    }),
    generateCommitMessage: async () => ({
      message: 'fix: stop retrying non-retryable client errors',
    }),
  };
  const fileAPI: Window['fileAPI'] = {
    readFile: async (path) =>
      Object.entries(files).find(([name]) => path.endsWith(name))?.[1] || '# Sample file\n',
    listDirectory: async (path) => {
      const relative = path.replace(/^\/demo\/[^/]+\/[^/]+\/?/, '');
      const children = new Map<string, boolean>();
      for (const name of Object.keys(files)) {
        const prefix = relative ? `${relative}/` : '';
        if (!name.startsWith(prefix)) continue;
        const parts = name.slice(prefix.length).split('/');
        children.set(parts[0], parts.length > 1);
      }
      return [...children].map(([name, isDirectory]) => ({
        name,
        path: `${path}/${name}`,
        isDirectory,
      }));
    },
  };
  const terminalAPI: Window['terminalAPI'] = {
    create: async (options) => {
      if (!transcripts.has(options.instanceId)) {
        transcripts.set(options.instanceId, initialTerminal(options));
      }
      return {
        replay: transcripts.get(options.instanceId)!,
        cols: options.cols ?? DEFAULT_DIMENSIONS.cols,
        rows: options.rows ?? DEFAULT_DIMENSIONS.rows,
        exited: false,
      };
    },
    sendInput: input,
    paste: input,
    resize: () => {},
    restart: (id) => {
      write(id, '\r\nSession resumed.\r\n❯ ');
    },
    destroy: (id) => {
      transcripts.delete(id);
      inputs.delete(id);
    },
    detach: () => {},
    pathForFile: () => '',
    onData: dataEvents.subscribe,
    onActivity: noSubscription,
    onAwaitingConfirmation: noSubscription,
    onExit: noSubscription,
    onStatus: noSubscription,
    getStatusSnapshot: async () => ({}),
  };
  // oxlint-disable-next-line typescript/no-explicit-any -- a stand-in: the bridge's own types say what subscribers get
  const shellEvents = channel<any>();
  const shellAPI: Window['shellAPI'] = {
    attach: async ({ instanceId, cols, rows }) => ({
      replay: 'Demo shell · commands are simulated.\r\n$ ',
      cols,
      rows,
      sequence,
      exited: false,
      cwd: cwdFor(instanceId),
    }),
    restart: async (options) => shellAPI.attach(options),
    input: (instanceId, data) => {
      shellEvents.emit({
        instanceId,
        data: data === '\r' ? '\r\nThis sample shell does not execute commands.\r\n$ ' : data,
        sequence: ++sequence,
      });
    },
    resize: () => {},
    onData: shellEvents.subscribe,
    onExit: noSubscription,
  };
  const dialogAPI: Window['dialogAPI'] = {
    selectFolder: async () => {
      notify('A sample folder is selected. The demo cannot access your files.');
      return { name: 'sample-project', path: '/demo/sample/project', isGitRepo: true };
    },
    selectFolders: async () => [
      { name: 'sample-project', path: '/demo/sample/project', isGitRepo: true },
    ],
  };
  const conductorAPI: Window['conductorAPI'] = {
    create: async (request) => {
      notify('Sample group created. Automated orchestration is available in the desktop app.');
      return workspaceAPI.createGroup(request.workspaceId, { name: request.name });
    },
  };
  const automationsUnavailable = async (): Promise<never> => {
    throw new Error('Automations run in the desktop app.');
  };
  // The entry desktop's Templates tab previews for review-assigned-prs, as it ships (factoryTemplates.ts).
  const REVIEW_ASSIGNED_PRS_ENTRY = String.raw`- name: review-assigned-prs
  on: { github: [pull_request.review_requested, pull_request.assigned] }
  filter: { authors_not: ["dependabot[bot]"] }
  mode: auto
  steps:
    - id: fresh
      run: |
        reviewed=$(gh api graphql -f url="$PR" -f query='
          query($url: URI!) { resource(url: $url) { ... on PullRequest {
            viewerLatestReview { commit { oid } } } } }' \
          --jq '.data.resource.viewerLatestReview.commit.oid // ""')
        if [ "$reviewed" = "$CONSOLA_CHECKOUT_HEAD" ]; then needed=false; else needed=true; fi
        echo "needed=$needed" >> "$CONSOLA_OUTPUT"
      env: { PR: "{{item.url}}" }
      outputs: { needed: boolean }
      dry_run: run
    - id: review
      if: steps.fresh.needed
      prompt: >-
        Review this pull request. Read it with Consola's work_item_context tool, and read the changed files
        in this folder where it helps. Write your review as your handover, in Markdown, addressed to the
        author and under 60,000 characters: what it changes, then each finding with its file and line.
        Then set verdict: approve if you would merge it as it is, request-changes if something must change
        first, comment otherwise.
      outputs:
        verdict: { enum: [approve, comment, request-changes] }
    - id: publish
      if: steps.fresh.needed
      run: |
        event=COMMENT
        if [ "$VERDICT" = "request-changes" ]; then event=REQUEST_CHANGES; fi
        gh api "repos/$REPO/pulls/$NUMBER/reviews" \
          -f commit_id="$CONSOLA_CHECKOUT_HEAD" -f event="$event" -F body=@"$BODY_FILE"
      env:
        REPO: "{{item.repo}}"
        NUMBER: "{{item.number}}"
        VERDICT: "{{steps.review.verdict}}"
        BODY_FILE: "{{steps.review.handover.file}}"`;
  const automationsAPI: Window['automationsAPI'] = {
    getSnapshot: async () => ({
      filePath: '',
      fileExists: false,
      automations: [],
      issues: [],
      notices: [],
      runs: [],
      hasOlder: false,
      queue: {},
      suggestAssignedReviews: false,
      templates: [
        {
          id: 'review-assigned-prs',
          title: 'Review PRs assigned to me',
          description:
            'When a pull request asks for your review or is assigned to you, a read-only agent reviews it in a checkout of its own, and Consola posts the review on GitHub as you, as a comment or a request for changes, never an approval. Skips a commit it already reviewed. Asks once first, with every command shown.',
          category: 'Code review',
          services: ['github', 'git'],
          needs: [
            {
              label: 'GitHub connection',
              met: true,
              fix: { label: 'Connect a GitHub account', section: 'provider' },
            },
          ],
          preview: {
            trigger: 'When a pull request asks for your review or is assigned to you',
            source: 'event',
            onEvent: true,
            kind: 'agent',
            runs: 'Steps: fresh → review → publish',
            target: 'steps',
            mode: 'auto',
            nextRunAt: null,
            steps: [
              {
                id: 'fresh',
                kind: 'run',
                dryRun: true,
                summary: `reviewed=$(gh api graphql -f url="$PR" -f query='`,
              },
              { id: 'review', kind: 'agent', if: 'steps.fresh.needed', summary: 'Prompt' },
              { id: 'publish', kind: 'run', if: 'steps.fresh.needed', summary: 'event=COMMENT' },
            ],
            entry: REVIEW_ASSIGNED_PRS_ENTRY,
          },
        },
        {
          id: 'morning-inbox-digest',
          title: 'Morning inbox digest',
          description: 'Summarises what needs you each weekday morning.',
          category: 'Briefing',
          services: ['github'],
          needs: [
            {
              label: 'A scope to run in',
              met: true,
              fix: { label: 'Add a scope', section: 'scopes' },
            },
          ],
          preview: {
            trigger: 'Weekdays at 8:30',
            schedule: '30 8 * * 1-5',
            source: 'cron',
            onEvent: false,
            kind: 'agent',
            runs: 'Prompt',
            target: 'prompt',
            mode: 'auto',
            nextRunAt: null,
            entry:
              '- name: morning-inbox-digest\n  on: { cron: "30 8 * * 1-5" }\n  run: { prompt: Write a short digest of my Inbox. }\n  mode: auto',
          },
        },
      ],
    }),
    runNow: automationsUnavailable,
    allow: automationsUnavailable,
    listRunTargets: async () => ({
      takesItem: 'item' as const,
      acceptsUrl: false,
      items: [],
      inbox: [],
    }),
    approve: automationsUnavailable,
    dismiss: automationsUnavailable,
    openFile: automationsUnavailable,
    recheck: automationsUnavailable,
    addAssignedReviews: automationsUnavailable,
    getRun: async () => null,
    readConversation: async () => ({ readable: false }),
    readStepConversation: async () => ({ readable: false }),
    listRuns: async () => ({ runs: [], hasOlder: false }),
    getRunDefinition: async () => null,
    getStepDetail: async () => null,
    readStepLog: async () => null,
    readArtifact: async () => null,
    openRunCheckout: automationsUnavailable,
    retry: automationsUnavailable,
    checkServer: async (_workspaceId: string, _name: string, server: string) => ({
      server,
      at: new Date().toISOString(),
      steps: [],
      problem: 'The demo starts no servers.',
    }),
    getGate: async () => null,
    answerGate: automationsUnavailable,
    stop: async () => {},
    addTemplate: automationsUnavailable,
    startAuthoring: automationsUnavailable,
    acknowledge: async () => {},
    getEntry: async () => null,
    getEntryAgents: async () => null,
    onChanged: () => () => {},
  };
  // "Open in" offers two apps, with no icons, and opens nothing.
  // The public site shows what everyone sees: every lab off, so no Automations.
  const labsAPI: Window['labsAPI'] = { automations: false };

  const openInAPI: Window['openInAPI'] = {
    list: async () => [
      { id: 'vscode', label: 'VS Code', kind: 'app' },
      { id: 'finder', label: 'Finder', kind: 'file-manager' },
    ],
    open: async () => ({ ok: true }),
  };
  // The demo runs no machine host. Its conversations are recorded threads, drawn from memory
  // by the stand-in vite.config.mjs puts in place of the renderer's connection to the host
  // (conversation/sessionConversation.ts), so nothing asks for a port: one asked for says no.
  const conversationAPI: Window['conversationAPI'] = {
    openPort: async () => ({
      status: 'unavailable',
      reason: 'The demo has no machine host.',
    }),
    answerFolder: async () => ({
      status: 'refused',
      reason: 'The demo has no machine host.',
    }),
    // No host runs, so no app document is served.
    appDocumentAddress: async () => null,
    // The page reads no file of the visitor's computer.
    readImage: async () => null,
    // No host runs, so no conversation gets a worktree of its own: only the current checkout.
    checkoutOptions: async (sessionId) => {
      const session = workspaces.flatMap((w) => w.sessions).find((s) => s.id === sessionId);
      return {
        folder: session?.cwd ?? '',
        offersWorktrees: false,
        current: { branch: null, isWorktree: false },
        bases: [],
        defaultBase: null,
        hasRemote: false,
        previous: null,
        defaultChoice: 'current',
      };
    },
    // No agent runs, so none is signed out: nothing offers to sign one in.
    signIn: async () => ({ status: 'refused', reason: 'The demo runs no agent.' }),
    cancelSignIn: async () => undefined,
    signInState: async () => ({ phase: 'signed_out' }),
    onSignInChanged: () => () => {},
  };
  // The demo has no secrets: no automation names one, and nothing is bound.
  const secretsAPI: Window['secretsAPI'] = {
    list: async () => ({ secrets: [] }),
    bind: async () => undefined,
    unbind: async () => undefined,
  };
  const browserAPI = browserMock({
    snapshots: browserEvents,
    workspaceOf: (sessionId) =>
      workspaces.find((w) => w.sessions.some((s) => s.id === sessionId))?.id,
    windowWorkspace: () => windowWorkspace,
    notify,
  });
  const bridge: DemoBridge = {
    windowAPI,
    workspaceAPI,
    harnessStateAPI,
    harnessAPI,
    inboxAPI,
    providerAPI,
    gitAPI,
    fileAPI,
    terminalAPI,
    shellAPI,
    dialogAPI,
    conductorAPI,
    automationsAPI,
    secretsAPI,
    browserAPI,
    openInAPI,
    conversationAPI,
    labsAPI,
  };
  Object.assign(window, bridge);
  // Sample repository links are illustrative; do not take visitors to invented PRs.
  document.addEventListener('click', (event) => {
    const link = (event.target as Element).closest?.('a');
    if (link) {
      event.preventDefault();
      notify('This is a sample repository. GitHub links open the real PR in the desktop app.');
    }
  });
}
