/**
 * A typed fake of every `window.*API` the preload exposes, for the renderer's
 * browser tests (AGENTS.md, "Testing"). `setup.ts` installs one before any
 * renderer module loads, since some read a bridge, or `navigator.platform`, as
 * they load; a test reaches it as `fake` (`bridge.ts`).
 *
 * - **The world.** The default answers read `fake.world`: the workspaces,
 *   harnesses, attention, git status and the rest main would hold. Seed it
 *   before mounting (`seed.ts` does, and then hydrates the stores as
 *   `main.tsx` does), or change it and push the change (`publishWorkspaces`).
 * - **Scripts.** `fake.script(bridge, { method })` replaces methods for the
 *   rest of the test: a held answer (`deferred`), a failure, a count.
 * - **Calls.** Every method call is recorded, with its arguments:
 *   `fake.calls('gitAPI', 'getStatus')`.
 * - **Pushes.** An `on…` method subscribes as main's channels do;
 *   `fake.emit(bridge, 'onChanged', payload)` reaches every listener.
 *
 * Writes the renderer makes to records (`workspaceAPI.updateSession` and the
 * like) and to preferences change the world and push it back, as main does,
 * without main's field filters, which main's own tests prove. Anything that needs a decision (a
 * harness switch, an automation's write) throws until a test scripts it, so
 * a test never passes on an answer it did not choose.
 *
 * `Bridge` holds every bridge, so a bridge or a member added to the app is a
 * type error here until the fake answers it.
 */
import type { Bridge, BridgeName } from '../types/bridge';
import type { GitDiffResult, GitStatusResult } from '../types/electron';
import type { AttentionState } from '../../shared/attention';
import type { BranchFacts } from '../../shared/branchFacts';
import type { BranchPullRequestAnswer } from '../../shared/branchPullRequest';
import type { BrowserSnapshotMessage } from '../../shared/browser';
import {
  withDefaultProfile,
  withNewProfile,
  withProfileRemoved,
  withProfileRenamed,
} from '../../shared/browserProfiles';
import type { BrowserProfileSettings } from '../../shared/browserProfiles';
import { DEFAULT_DIMENSIONS } from '../../shared/constants';
import type { Harness } from '../../shared/harness';
import type { Labs } from '../../shared/labs';
import type { OpenInTarget } from '../../shared/openIn';
import { DEFAULT_PREFERENCES } from '../../shared/preferences';
import type { Preferences } from '../../shared/preferences';
import type { CheckoutInfo } from '../../shared/sessionCheckout';
import type { TerminalStatusSnapshot, WindowContext } from '../../shared/types';
import type { UsageLimitsState } from '../../shared/usageLimits';
import type { InboxSnapshot } from '../../shared/workItems';
import type { WorkItemDetails } from '../../shared/workItemDetails';
import { generateUuid } from '../../shared/workspace';
import type { Session, Workspace } from '../../shared/workspace';
import { browserStandIn } from './browserStandIn';

/** What main holds, as far as the renderer can ask. Each test starts from `emptyWorld()`. */
export interface FakeWorld {
  /** What the window opened with (`windowAPI.context`), read as the stores load. */
  window: WindowContext;
  workspaces: Workspace[];
  harnesses: Harness[];
  attention: AttentionState;
  preferences: Preferences;
  usageLimits: UsageLimitsState;
  terminalStatus: TerminalStatusSnapshot;
  /** What a session's terminal repaints on mount (`terminalAPI.create`), by instance id. */
  terminalReplays: Record<string, string>;
  /** `gitAPI.getStatus` by folder; a folder not named is a clean checkout on `main`. */
  gitStatus: Record<string, GitStatusResult>;
  /** `gitAPI.getCheckout` by folder; a folder not named is its repository's own checkout. */
  checkouts: Record<string, CheckoutInfo>;
  /** `gitAPI.getBranchFacts` by folder; a folder not named has none. */
  branchFacts: Record<string, BranchFacts>;
  /** `gitAPI.getDiff` by `diffKey(folder, file, staged)`; one not named is empty. */
  diffs: Record<string, GitDiffResult>;
  /** `fileAPI.readFile` by path. */
  files: Record<string, string>;
  /** `inboxAPI.getInbox` by workspace. */
  inbox: Record<string, InboxSnapshot>;
  /** `inboxAPI.getDetails` by `detailsKeyOf(workspace, ref)`. */
  workItemDetails: Record<string, WorkItemDetails>;
  /** `providerAPI.findBranchPullRequest` by folder; one not named has none. */
  branchPullRequests: Record<string, BranchPullRequestAnswer>;
  /** `openInAPI.list`. */
  openInTargets: OpenInTarget[];
  /** `labsAPI`: every lab on, as in a test run of the app. */
  labs: Labs;
}

export function emptyWorld(): FakeWorld {
  return {
    window: { workspaceId: null, activeSessionId: null, overlay: null },
    workspaces: [],
    harnesses: [],
    attention: { records: {}, attention: {}, snoozes: {} },
    preferences: structuredClone(DEFAULT_PREFERENCES),
    usageLimits: { sessions: {}, harnesses: {} },
    terminalStatus: {},
    terminalReplays: {},
    gitStatus: {},
    checkouts: {},
    branchFacts: {},
    diffs: {},
    files: {},
    inbox: {},
    workItemDetails: {},
    branchPullRequests: {},
    openInTargets: [],
    labs: { automations: true },
  };
}

/** The key `world.diffs` is read by. */
export function diffKey(folder: string, file: string, staged: boolean): string {
  return `${folder}\0${file}\0${staged ? 'staged' : 'unstaged'}`;
}

/** The key `world.workItemDetails` is read by. */
export function detailsKeyOf(
  workspaceId: string,
  ref: { repo: string; type: string; number: number },
): string {
  return `${workspaceId}:${ref.type}:${ref.repo}#${ref.number}`;
}

/** A promise a test settles when it chooses: a held answer, for what happens while one is awaited. */
export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

// oxlint-disable-next-line typescript/no-explicit-any -- any function, whatever it takes
type AnyFunction = (...args: any[]) => unknown;

/** The members of a bridge that are methods. */
export type MethodOf<N extends BridgeName> = {
  [K in keyof Bridge[N]]-?: Bridge[N][K] extends AnyFunction ? K : never;
}[keyof Bridge[N]] &
  string;

/** The members of a bridge that subscribe to one of main's pushes. */
export type ListenerOf<N extends BridgeName> = {
  [K in keyof Bridge[N]]-?: Bridge[N][K] extends (callback: AnyFunction) => () => void
    ? K extends `on${string}`
      ? K
      : never
    : never;
}[keyof Bridge[N]] &
  string;

/** What a push hands its listeners. */
export type Pushed<N extends BridgeName, M extends ListenerOf<N>> = Bridge[N][M] extends (
  callback: (...payload: infer P) => void,
) => () => void
  ? P
  : never;

/** The arguments a method was called with. */
export type ArgsOf<N extends BridgeName, M extends MethodOf<N>> = Bridge[N][M] extends (
  ...args: infer A
) => unknown
  ? A
  : never;

export interface FakeBridge {
  /** What the default answers read and the record writes change. */
  readonly world: FakeWorld;
  /** Replaces some of a bridge's methods (or values) until the next reset. */
  script<N extends BridgeName>(name: N, members: Partial<Bridge[N]>): void;
  /** Every call to a method since the last reset, oldest first, as its arguments. */
  calls<N extends BridgeName, M extends MethodOf<N>>(name: N, method: M): Array<ArgsOf<N, M>>;
  /** Pushes to every listener of an `on…` method, as main's channel would. */
  emit<N extends BridgeName, M extends ListenerOf<N>>(
    name: N,
    method: M,
    ...payload: Pushed<N, M>
  ): void;
  /** How many listeners an `on…` method has now. */
  listeners<N extends BridgeName>(name: N, method: ListenerOf<N>): number;
  /** Pushes `world.workspaces`, as main does after every write to a record. */
  publishWorkspaces(): void;
  /** A fresh world, no scripts, no calls, no listeners: what every test starts from. */
  reset(): void;
}

/** Thrown by an answer a test has to choose; names the member to script. */
function unscripted(name: string, method: string): never {
  throw new Error(`fakeBridge: ${name}.${method} needs an answer; give it one with fake.script.`);
}

/**
 * Installs a fake of every bridge on `target` and returns the handle tests use.
 * The installed objects never change: a module that keeps `window.gitAPI`
 * still reaches the current script.
 */
export function installFakeBridge(target: Window = window): FakeBridge {
  let world = emptyWorld();
  let callLog = new Map<string, unknown[][]>();
  let listenerSets = new Map<string, Set<AnyFunction>>();
  let current = defaults();

  const keyOf = (name: string, method: string) => `${name}.${method}`;

  function listen<N extends BridgeName, M extends ListenerOf<N>>(name: N, method: M) {
    return ((callback: AnyFunction) => {
      const key = keyOf(name, method);
      const set = listenerSets.get(key) ?? new Set<AnyFunction>();
      listenerSets.set(key, set);
      set.add(callback);
      return () => {
        set.delete(callback);
      };
    }) as Bridge[N][M];
  }

  function emitTo(name: string, method: string, payload: unknown[]) {
    for (const callback of [...(listenerSets.get(keyOf(name, method)) ?? [])]) {
      callback(...payload.map((value) => structuredClone(value)));
    }
  }

  function publish() {
    emitTo('workspaceAPI', 'onChanged', [world.workspaces]);
  }

  function workspace(id: string): Workspace {
    const found = world.workspaces.find((candidate) => candidate.id === id);
    if (!found) throw new Error(`fakeBridge: no workspace ${id} in the world.`);
    return found;
  }

  function session(workspaceId: string, sessionId: string): Session {
    const found = workspace(workspaceId).sessions.find((candidate) => candidate.id === sessionId);
    if (!found) throw new Error(`fakeBridge: no session ${sessionId} in ${workspaceId}.`);
    return found;
  }

  /** Changes the world, then pushes it, as main applies a write and broadcasts. */
  function write<T>(change: () => T): Promise<T> {
    const result = change();
    publish();
    return Promise.resolve(structuredClone(result));
  }

  /** Changes the preferences, then pushes them whole to every window, as main does. */
  function writePreferences(change: () => void): Promise<void> {
    change();
    emitTo('preferencesAPI', 'onChanged', [world.preferences]);
    return Promise.resolve();
  }

  /** Changes the browser profiles by main's own rules (`browserProfiles.ts`), then pushes them. */
  function writeProfiles(
    change: (settings: BrowserProfileSettings) => BrowserProfileSettings,
  ): Promise<void> {
    return writePreferences(() => {
      Object.assign(world.preferences, change(world.preferences));
    });
  }

  function defaults(): Bridge {
    const browserSnapshots = {
      subscribe: listen('browserAPI', 'onSnapshot'),
      emit: (message: BrowserSnapshotMessage) => emitTo('browserAPI', 'onSnapshot', [message]),
    };
    return {
      windowAPI: {
        get context() {
          return world.window;
        },
        activateWorkspace: async () => ({
          verdict: 'took',
          view: { activeSessionId: null, overlay: null },
        }),
        openWindow: async () => {},
        setView: () => {},
        onOpenSettings: listen('windowAPI', 'onOpenSettings'),
        onShowAutomations: listen('windowAPI', 'onShowAutomations'),
        onWorkspaceChanged: listen('windowAPI', 'onWorkspaceChanged'),
        onActivateSession: listen('windowAPI', 'onActivateSession'),
        onQuitShortcut: listen('windowAPI', 'onQuitShortcut'),
        getComputerName: async () => null,
      },
      workspaceAPI: {
        getSnapshot: async () => ({
          workspaces: structuredClone(world.workspaces),
          needsImport: false,
        }),
        importState: async () => false,
        onChanged: listen('workspaceAPI', 'onChanged'),
        createWorkspace: (name, path, isGitRepo, defaultHarnessId) =>
          write(() => {
            const id = generateUuid();
            const created: Workspace = {
              id,
              name,
              defaultHarnessId: defaultHarnessId ?? world.harnesses[0]?.id ?? 'claude',
              scopes: [{ id: `${id}-scope`, name, path, isGitRepo, createdAt: Date.now() }],
              groups: [],
              actions: [],
              sectionDefaults: {},
              sessions: [],
              createdAt: Date.now(),
              updatedAt: Date.now(),
            };
            world.workspaces.push(created);
            return created;
          }),
        updateWorkspace: (id, updates) => write(() => void Object.assign(workspace(id), updates)),
        deleteWorkspace: (id) =>
          write(() => {
            world.workspaces = world.workspaces.filter((candidate) => candidate.id !== id);
          }),
        moveWorkspace: (id, beforeId) =>
          write(() => {
            const moving = workspace(id);
            world.workspaces.splice(world.workspaces.indexOf(moving), 1);
            const index = world.workspaces.findIndex((candidate) => candidate.id === beforeId);
            world.workspaces.splice(index < 0 ? world.workspaces.length : index, 0, moving);
          }),
        createSession: (workspaceId, fields) =>
          write(() => {
            // The window names the rest (`NewSessionFields`); main adds identity and dates.
            const id = generateUuid();
            const created: Session = {
              id,
              claudeSessionId: generateUuid(),
              hasStarted: false,
              kind: 'interactive',
              createdAt: Date.now(),
              lastActiveAt: Date.now(),
              ...fields,
            };
            workspace(workspaceId).sessions.push(created);
            return created;
          }),
        updateSession: (workspaceId, sessionId, updates) =>
          write(() => void Object.assign(session(workspaceId, sessionId), updates)),
        regenerateSessionTitle: async () => {},
        previewSessionDelete: async () => ({ worktree: null }),
        deleteSession: (workspaceId, sessionId) =>
          write(() => {
            const owner = workspace(workspaceId);
            owner.sessions = owner.sessions.filter((candidate) => candidate.id !== sessionId);
            return undefined;
          }),
        forkSession: async () => unscripted('workspaceAPI', 'forkSession'),
        previewHarnessSwitch: async () => [],
        switchHarness: async () => unscripted('workspaceAPI', 'switchHarness'),
        addScope: (workspaceId, fields) =>
          write(() => {
            const scope = { id: generateUuid(), createdAt: Date.now(), ...fields };
            workspace(workspaceId).scopes.push(scope);
            return scope;
          }),
        updateScope: (workspaceId, scopeId, updates) =>
          write(() => {
            const scope = workspace(workspaceId).scopes.find(
              (candidate) => candidate.id === scopeId,
            );
            if (scope) Object.assign(scope, updates);
          }),
        removeScope: (workspaceId, scopeId) =>
          write(() => {
            const owner = workspace(workspaceId);
            owner.scopes = owner.scopes.filter((candidate) => candidate.id !== scopeId);
          }),
        setProviderBinding: (workspaceId, binding) =>
          write(() => {
            workspace(workspaceId).provider = binding ?? undefined;
          }),
        setActions: (workspaceId, actions, sectionDefaults) =>
          write(() => void Object.assign(workspace(workspaceId), { actions, sectionDefaults })),
        createGroup: (workspaceId, fields) =>
          write(() => {
            const group = { id: generateUuid(), createdAt: Date.now(), ...fields };
            workspace(workspaceId).groups.push(group);
            return group;
          }),
        updateGroup: (workspaceId, groupId, updates) =>
          write(() => {
            const group = workspace(workspaceId).groups.find(
              (candidate) => candidate.id === groupId,
            );
            if (group) Object.assign(group, updates);
          }),
        archiveGroup: (workspaceId, groupId) =>
          write(() => {
            const group = workspace(workspaceId).groups.find(
              (candidate) => candidate.id === groupId,
            );
            if (group) group.archivedAt = Date.now();
          }),
        restoreGroup: (workspaceId, groupId) =>
          write(() => {
            const group = workspace(workspaceId).groups.find(
              (candidate) => candidate.id === groupId,
            );
            if (group) delete group.archivedAt;
          }),
        fanOut: async () => unscripted('workspaceAPI', 'fanOut'),
        listScopeRepos: async (workspaceId) =>
          workspace(workspaceId).scopes.map((scope) => ({ name: scope.name, path: scope.path })),
        checkoutContext: async () => ({ refs: [], localBranches: [], worktrees: [] }),
      },
      harnessStateAPI: {
        getSnapshot: async () => ({
          harnesses: structuredClone(world.harnesses),
          needsImport: false,
        }),
        importState: async () => false,
        onChanged: listen('harnessStateAPI', 'onChanged'),
        addHarness: async () => unscripted('harnessStateAPI', 'addHarness'),
        updateHarness: async () => unscripted('harnessStateAPI', 'updateHarness'),
        archiveHarness: async () => unscripted('harnessStateAPI', 'archiveHarness'),
        restoreHarness: async () => unscripted('harnessStateAPI', 'restoreHarness'),
      },
      harnessAPI: {
        probe: async (fields) => ({
          available: true,
          resolvedBinary: fields.binaryOverride ?? fields.driverId ?? 'claude',
        }),
        getSessionModel: async () => null,
        getCapabilities: async () => ({ supported: false, reason: 'Not asked in this test.' }),
      },
      inboxAPI: {
        getInbox: async (workspaceId) => structuredClone(world.inbox[workspaceId] ?? null),
        refreshInbox: async () => {},
        onInboxChanged: listen('inboxAPI', 'onInboxChanged'),
        getDetails: async (workspaceId, ref) => {
          const details = world.workItemDetails[detailsKeyOf(workspaceId, ref)];
          if (!details) unscripted('inboxAPI', 'getDetails');
          return structuredClone(details);
        },
        mutateItem: async () => unscripted('inboxAPI', 'mutateItem'),
      },
      providerAPI: {
        probe: async () => ({ available: true, accounts: [] }),
        resolveRepos: async (_workspaceId, repos) =>
          Object.fromEntries(repos.map((repo) => [repo, null])),
        launchWorkItem: async () => unscripted('providerAPI', 'launchWorkItem'),
        runActionInSession: async () => unscripted('providerAPI', 'runActionInSession'),
        cloneRepo: async () => unscripted('providerAPI', 'cloneRepo'),
        findBranchPullRequest: async (_workspaceId, dir) =>
          structuredClone(
            world.branchPullRequests[dir] ?? {
              kind: 'none',
              branch: branchOf(world.checkouts[dir]),
            },
          ),
      },
      gitAPI: {
        getStatus: async (path) =>
          structuredClone(
            world.gitStatus[path] ?? {
              files: [],
              stats: { modifiedCount: 0, addedLines: 0, removedLines: 0 },
              isGitRepo: true,
              branch: branchOf(world.checkouts[path]),
            },
          ),
        getCheckout: async (dir) =>
          structuredClone(
            world.checkouts[dir] ?? { kind: 'main', root: dir, mainCheckout: dir, branch: 'main' },
          ),
        getBranchFacts: async (dir) =>
          structuredClone(world.branchFacts[dir] ?? { upstream: null, base: null }),
        getDiff: async (path, file, staged) =>
          structuredClone(
            world.diffs[diffKey(path, file, staged)] ?? {
              filePath: file,
              staged,
              oldContent: '',
              newContent: '',
              hunks: [],
              isBinary: false,
              isNew: false,
              isDeleted: false,
            },
          ),
        stageFile: async () => ({ success: true }),
        unstageFile: async () => ({ success: true }),
        commit: async () => unscripted('gitAPI', 'commit'),
        getStagedDiff: async () => ({ stagedFiles: [], diff: '' }),
        generateCommitMessage: async () => unscripted('gitAPI', 'generateCommitMessage'),
      },
      fileAPI: {
        readFile: async (path) => {
          const text = world.files[path];
          if (text === undefined) throw new Error(`ENOENT: no such file, open '${path}'`);
          return text;
        },
        listDirectory: async (path) => {
          const prefix = path.endsWith('/') ? path : `${path}/`;
          const children = new Map<string, boolean>();
          for (const file of Object.keys(world.files)) {
            if (!file.startsWith(prefix)) continue;
            const parts = file.slice(prefix.length).split('/');
            children.set(parts[0], (children.get(parts[0]) ?? false) || parts.length > 1);
          }
          return [...children].map(([name, isDirectory]) => ({
            name,
            path: `${prefix}${name}`,
            isDirectory,
          }));
        },
      },
      terminalAPI: {
        create: async (options) => ({
          replay: world.terminalReplays[options.instanceId] ?? '',
          cols: options.cols ?? DEFAULT_DIMENSIONS.cols,
          rows: options.rows ?? DEFAULT_DIMENSIONS.rows,
          exited: false,
        }),
        sendInput: () => {},
        paste: () => {},
        resize: () => {},
        restart: () => {},
        destroy: () => {},
        detach: () => {},
        pathForFile: () => '',
        onData: listen('terminalAPI', 'onData'),
        onActivity: listen('terminalAPI', 'onActivity'),
        onAwaitingConfirmation: listen('terminalAPI', 'onAwaitingConfirmation'),
        onExit: listen('terminalAPI', 'onExit'),
        onStatus: listen('terminalAPI', 'onStatus'),
        getStatusSnapshot: async () => structuredClone(world.terminalStatus),
      },
      shellAPI: {
        attach: async ({ cols, rows }) => ({
          replay: '',
          cols,
          rows,
          sequence: 0,
          exited: false,
          cwd: '/',
        }),
        restart: async ({ cols, rows }) => ({
          replay: '',
          cols,
          rows,
          sequence: 0,
          exited: false,
          cwd: '/',
        }),
        input: () => {},
        resize: () => {},
        // An idle shell: nothing runs in it, so closing it ends it.
        processes: async () => [],
        close: async () => ({ closed: true }),
        onData: listen('shellAPI', 'onData'),
        onExit: listen('shellAPI', 'onExit'),
      },
      dialogAPI: {
        selectFolder: async () => null,
        selectFolders: async () => [],
      },
      conductorAPI: {
        create: async () => unscripted('conductorAPI', 'create'),
      },
      automationsAPI: {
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
          templates: [],
        }),
        runNow: async () => unscripted('automationsAPI', 'runNow'),
        allow: async () => unscripted('automationsAPI', 'allow'),
        listRunTargets: async () => ({
          takesItem: 'item' as const,
          acceptsUrl: false,
          items: [],
          inbox: [],
        }),
        approve: async () => unscripted('automationsAPI', 'approve'),
        dismiss: async () => unscripted('automationsAPI', 'dismiss'),
        openFile: async () => unscripted('automationsAPI', 'openFile'),
        recheck: async () => {},
        addAssignedReviews: async () => unscripted('automationsAPI', 'addAssignedReviews'),
        getRun: async () => null,
        readConversation: async () => ({ readable: false }),
        readStepConversation: async () => ({ readable: false }),
        listRuns: async () => ({ runs: [], hasOlder: false }),
        getRunDefinition: async () => null,
        getStepDetail: async () => null,
        readStepLog: async () => null,
        readArtifact: async () => null,
        openRunCheckout: async () => unscripted('automationsAPI', 'openRunCheckout'),
        retry: async () => unscripted('automationsAPI', 'retry'),
        checkServer: async () => unscripted('automationsAPI', 'checkServer'),
        getGate: async () => null,
        answerGate: async () => unscripted('automationsAPI', 'answerGate'),
        stop: async () => unscripted('automationsAPI', 'stop'),
        addTemplate: async () => unscripted('automationsAPI', 'addTemplate'),
        startAuthoring: async () => unscripted('automationsAPI', 'startAuthoring'),
        acknowledge: async () => {},
        getEntry: async () => null,
        getEntryAgents: async () => null,
        onChanged: listen('automationsAPI', 'onChanged'),
      },
      secretsAPI: {
        list: async () => ({ secrets: [] }),
        bind: async () => unscripted('secretsAPI', 'bind'),
        unbind: async () => unscripted('secretsAPI', 'unbind'),
      },
      browserAPI: browserStandIn({
        snapshots: browserSnapshots,
        workspaceOf: (sessionId) =>
          world.workspaces.find((candidate) =>
            candidate.sessions.some((each) => each.id === sessionId),
          )?.id,
        windowWorkspace: () => world.window.workspaceId,
      }),
      openInAPI: {
        list: async () => structuredClone(world.openInTargets),
        open: async () => ({ ok: true }),
      },
      conversationAPI: {
        openPort: async () => ({ status: 'unavailable', reason: 'No machine host in this test.' }),
        answerFolder: async () => unscripted('conversationAPI', 'answerFolder'),
        appDocumentAddress: async () => null,
        readImage: async () => null,
        signIn: async () => unscripted('conversationAPI', 'signIn'),
        cancelSignIn: async () => {},
        signInState: async () => ({ phase: 'signed_out' }),
        onSignInChanged: listen('conversationAPI', 'onSignInChanged'),
        // No machine host makes worktrees here: the session's folder, and nothing more to choose.
        checkoutOptions: async (sessionId) => ({
          folder:
            world.workspaces.flatMap((each) => each.sessions).find((each) => each.id === sessionId)
              ?.cwd ?? '',
          offersWorktrees: false,
          current: { branch: null, isWorktree: false },
          bases: [],
          defaultBase: null,
          hasRemote: false,
          previous: null,
          defaultChoice: 'current',
        }),
      },
      labsAPI: {
        get automations() {
          return world.labs.automations;
        },
      },
      attentionAPI: {
        getSnapshot: async () => structuredClone(world.attention),
        onChanged: listen('attentionAPI', 'onChanged'),
        setViewing: () => {},
        setFocused: () => {},
        settle: async () => unscripted('attentionAPI', 'settle'),
        unsettle: async () => unscripted('attentionAPI', 'unsettle'),
        restore: async () => unscripted('attentionAPI', 'restore'),
        snooze: async () => unscripted('attentionAPI', 'snooze'),
        wake: async () => unscripted('attentionAPI', 'wake'),
        settleMany: async () => unscripted('attentionAPI', 'settleMany'),
        unsettleMany: async () => unscripted('attentionAPI', 'unsettleMany'),
      },
      preferencesAPI: {
        get: async () => structuredClone(world.preferences),
        setWorktreeCleanup: (rules) =>
          writePreferences(() => {
            world.preferences.worktreeCleanup = rules;
          }),
        setLinkTarget: (target) =>
          writePreferences(() => {
            world.preferences.linkTarget = target;
          }),
        setBrowserDefaultViewport: (viewport) =>
          writePreferences(() => {
            world.preferences.browserDefaultViewport = viewport;
          }),
        setAutoShowBrowser: (on) =>
          writePreferences(() => {
            world.preferences.autoShowBrowser = on;
          }),
        setBrowserDefaultZoom: (zoom) =>
          writePreferences(() => {
            world.preferences.browserDefaultZoom = zoom;
          }),
        setBrowserDefaultAppearance: (appearance) =>
          writePreferences(() => {
            world.preferences.browserDefaultAppearance = appearance;
          }),
        setAutoSettleDays: (days) =>
          writePreferences(() => {
            world.preferences.autoSettleDays = days;
          }),
        acknowledgeAutoSettle: () =>
          writePreferences(() => {
            world.preferences.hasExplainedAutoSettle = true;
          }),
        setSnoozePresets: (presets) =>
          writePreferences(() => {
            world.preferences.snoozePresets = presets;
          }),
        setSnoozeAtUsageLimit: (on) =>
          writePreferences(() => {
            world.preferences.snoozeAtUsageLimit = on;
          }),
        setConversationRuntimeMode: (mode) =>
          writePreferences(() => {
            world.preferences.conversationRuntimeMode = mode;
          }),
        addBrowserProfile: async () => {
          const added = withNewProfile(world.preferences, generateUuid());
          if (!added) return null;
          await writeProfiles(() => added.settings);
          return structuredClone(added.profile);
        },
        renameBrowserProfile: (id, name) =>
          writeProfiles((settings) => withProfileRenamed(settings, id, name)),
        setBrowserDefaultProfile: (id) =>
          writeProfiles((settings) => withDefaultProfile(settings, id)),
        // Main clears each workspace's partition of it; the renderer only waits.
        clearBrowserProfileData: async () => {},
        removeBrowserProfile: (id) => writeProfiles((settings) => withProfileRemoved(settings, id)),
        setAgentBrowserAccess: (on) =>
          writePreferences(() => {
            world.preferences.agentBrowserAccess = on;
          }),
        setBrowserSearchEngine: (engine) =>
          writePreferences(() => {
            world.preferences.browserSearchEngine = engine;
          }),
        setBrowserCustomSearchUrl: (url) =>
          writePreferences(() => {
            world.preferences.browserCustomSearchUrl = url;
          }),
        onChanged: listen('preferencesAPI', 'onChanged'),
      },
      worktreeCleanupAPI: {
        preview: async () => ({ entries: [], removable: 0, summary: '' }),
        run: async () => unscripted('worktreeCleanupAPI', 'run'),
        history: async () => [],
        isManaged: async () => false,
        onDeleted: listen('worktreeCleanupAPI', 'onDeleted'),
        onChanged: listen('worktreeCleanupAPI', 'onChanged'),
      },
      usageLimitsAPI: {
        getSnapshot: async () => structuredClone(world.usageLimits),
        resumeAtReset: async () => unscripted('usageLimitsAPI', 'resumeAtReset'),
        onChanged: listen('usageLimitsAPI', 'onChanged'),
      },
      appUpdateAPI: {
        getState: async () => ({ status: 'disabled', currentVersion: '0.0.0' }),
        check: async () => ({ status: 'disabled', currentVersion: '0.0.0' }),
        install: async () => unscripted('appUpdateAPI', 'install'),
        onChanged: listen('appUpdateAPI', 'onChanged'),
      },
    };
  }

  /** What `window[name]` is: every member of the bridge, each read through to the current answer. */
  function installed<N extends BridgeName>(name: N): Bridge[N] {
    const surface: Record<string, unknown> = {};
    for (const member of Object.keys(current[name])) {
      Object.defineProperty(surface, member, {
        enumerable: true,
        get: () => {
          const bridge = current[name] as unknown as Record<string, unknown>;
          const value = bridge[member];
          if (typeof value !== 'function') return value;
          return (...args: unknown[]) => {
            const key = keyOf(name, member);
            callLog.set(key, [...(callLog.get(key) ?? []), args]);
            return (value as AnyFunction).apply(bridge, args);
          };
        },
      });
    }
    return surface as unknown as Bridge[N];
  }

  for (const name of Object.keys(current) as BridgeName[]) {
    Object.defineProperty(target, name, {
      configurable: true,
      enumerable: true,
      value: installed(name),
    });
  }

  return {
    get world() {
      return world;
    },
    script(name, members) {
      const bridge = current[name] as object;
      for (const [member, value] of Object.entries(members)) {
        Object.defineProperty(bridge, member, {
          configurable: true,
          enumerable: true,
          writable: true,
          value,
        });
      }
    },
    calls(name, method) {
      return [...(callLog.get(keyOf(name, method)) ?? [])] as Array<
        ArgsOf<typeof name, typeof method>
      >;
    },
    emit(name, method, ...payload) {
      emitTo(name, method, payload);
    },
    listeners(name, method) {
      return listenerSets.get(keyOf(name, method))?.size ?? 0;
    },
    publishWorkspaces: publish,
    reset() {
      world = emptyWorld();
      callLog = new Map();
      listenerSets = new Map();
      current = defaults();
    },
  };
}

/** The branch a checkout names, or `main` when the world says nothing about it. */
function branchOf(checkout: CheckoutInfo | undefined): string {
  return checkout && checkout.kind !== 'none' ? (checkout.branch ?? 'main') : 'main';
}
