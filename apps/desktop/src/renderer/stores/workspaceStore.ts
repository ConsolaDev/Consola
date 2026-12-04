import type { SessionDeleteOutcome } from '../../shared/worktreeCleanup';
import type { SessionCheckout } from '../../shared/sessionCheckout';
import { create } from 'zustand';
import { workspaceBridge } from '../services/workspaceBridge';
import { forgetSessionLocally, keepOnlySessionsOf } from '../utils/forgetSession';
import { vanishedSessions } from '../utils/vanishedSessions';
import { useNavigationStore } from './navigationStore';
import { writeLayoutsOnlyFor } from './sidePanelStore';
import type { InboxSection } from '../../shared/inboxSections';
import type { WorkItemAction } from '../../shared/workItemActions';
import type {
  Group,
  DeletedLabel,
  Label,
  NewGroupFields,
  NewLabelFields,
  NewSessionFields,
  Scope,
  Session,
  SessionUpdates,
  Workspace,
  WorkspaceProvider,
  WorkspaceUpdates,
} from '../../shared/workspace';

export type { Group, Label, Scope, Session, Workspace } from '../../shared/workspace';
export { migrateWorkspaceState } from '../../shared/workspace';

interface WorkspaceState {
  workspaces: Workspace[];
  createWorkspace: (
    name: string,
    path: string,
    isGitRepo: boolean,
    defaultHarnessId?: string,
  ) => Promise<Workspace>;
  deleteWorkspace: (id: string) => Promise<void>;
  moveWorkspace: (id: string, beforeId: string | null) => Promise<void>;
  updateWorkspace: (id: string, updates: WorkspaceUpdates) => Promise<void>;
  getWorkspace: (id: string) => Workspace | undefined;
  createSession: (
    workspaceId: string,
    fields: NewSessionFields,
    checkout?: SessionCheckout,
  ) => Promise<Session | undefined>;
  updateSession: (workspaceId: string, sessionId: string, updates: SessionUpdates) => Promise<void>;
  deleteSession: (
    workspaceId: string,
    sessionId: string,
  ) => Promise<SessionDeleteOutcome | undefined>;
  getSession: (workspaceId: string, sessionId: string) => Session | undefined;
  getWorkspaceSessions: (workspaceId: string) => Session[];
  addScope: (
    workspaceId: string,
    fields: { name: string; path: string; isGitRepo: boolean },
  ) => Promise<Scope>;
  updateScope: (
    workspaceId: string,
    scopeId: string,
    updates: Partial<Pick<Scope, 'name' | 'path'>>,
  ) => Promise<void>;
  removeScope: (workspaceId: string, scopeId: string) => Promise<void>;
  setProviderBinding: (workspaceId: string, binding: WorkspaceProvider | null) => Promise<void>;
  /** Replaces actions and section defaults in one validated write; rejects with the message. */
  setActions: (
    workspaceId: string,
    actions: WorkItemAction[],
    sectionDefaults: Partial<Record<InboxSection, string>>,
  ) => Promise<void>;
  createGroup: (workspaceId: string, fields: NewGroupFields) => Promise<Group>;
  updateGroup: (
    workspaceId: string,
    groupId: string,
    updates: Partial<Pick<Group, 'name' | 'emoji'>>,
  ) => Promise<void>;
  archiveGroup: (workspaceId: string, groupId: string) => Promise<void>;
  restoreGroup: (workspaceId: string, groupId: string) => Promise<void>;
  createLabel: (workspaceId: string, fields: NewLabelFields) => Promise<Label>;
  updateLabel: (
    workspaceId: string,
    labelId: string,
    updates: Partial<Pick<Label, 'name' | 'emoji' | 'color'>>,
  ) => Promise<void>;
  deleteLabel: (workspaceId: string, labelId: string) => Promise<DeletedLabel | null>;
  assignLabel: (workspaceId: string, sessionId: string, labelId: string) => Promise<void>;
  unassignLabel: (workspaceId: string, sessionId: string, labelId: string) => Promise<void>;
}

/**
 * A read-through cache over the records the main process owns.
 *
 * Reads are synchronous against the last snapshot main pushed, so every
 * component that selects `workspaces` is unchanged. Writes are intents: main
 * applies them and broadcasts, and this store replaces its snapshot wholesale.
 * No renderer ever sends a snapshot back, which is what makes two windows safe.
 */
export const useWorkspaceStore = create<WorkspaceState>()((_set, get) => ({
  workspaces: [],

  createWorkspace: (name, path, isGitRepo, defaultHarnessId) =>
    workspaceBridge.createWorkspace(name, path, isGitRepo, defaultHarnessId),

  deleteWorkspace: (id) => workspaceBridge.deleteWorkspace(id),
  moveWorkspace: (id, beforeId) => workspaceBridge.moveWorkspace(id, beforeId),

  updateWorkspace: (id, updates) => workspaceBridge.updateWorkspace(id, updates),

  getWorkspace: (id) => get().workspaces.find((workspace) => workspace.id === id),

  createSession: (workspaceId, fields, checkout) =>
    workspaceBridge.createSession(workspaceId, fields, checkout),

  updateSession: (workspaceId, sessionId, updates) =>
    workspaceBridge.updateSession(workspaceId, sessionId, updates),

  deleteSession: (workspaceId, sessionId) => workspaceBridge.deleteSession(workspaceId, sessionId),

  getSession: (workspaceId, sessionId) =>
    get()
      .workspaces.find((workspace) => workspace.id === workspaceId)
      ?.sessions.find((session) => session.id === sessionId),

  getWorkspaceSessions: (workspaceId) =>
    get().workspaces.find((workspace) => workspace.id === workspaceId)?.sessions ?? [],

  addScope: (workspaceId, fields) => workspaceBridge.addScope(workspaceId, fields),

  updateScope: (workspaceId, scopeId, updates) =>
    workspaceBridge.updateScope(workspaceId, scopeId, updates),

  removeScope: (workspaceId, scopeId) => workspaceBridge.removeScope(workspaceId, scopeId),

  setProviderBinding: (workspaceId, binding) =>
    workspaceBridge.setProviderBinding(workspaceId, binding),

  setActions: (workspaceId, actions, sectionDefaults) =>
    workspaceBridge.setActions(workspaceId, actions, sectionDefaults),

  createGroup: (workspaceId, fields) => workspaceBridge.createGroup(workspaceId, fields),

  updateGroup: (workspaceId, groupId, updates) =>
    workspaceBridge.updateGroup(workspaceId, groupId, updates),

  archiveGroup: (workspaceId, groupId) => workspaceBridge.archiveGroup(workspaceId, groupId),

  restoreGroup: (workspaceId, groupId) => workspaceBridge.restoreGroup(workspaceId, groupId),

  createLabel: (workspaceId, fields) => workspaceBridge.createLabel(workspaceId, fields),

  updateLabel: (workspaceId, labelId, updates) =>
    workspaceBridge.updateLabel(workspaceId, labelId, updates),

  deleteLabel: (workspaceId, labelId) => workspaceBridge.deleteLabel(workspaceId, labelId),

  assignLabel: (workspaceId, sessionId, labelId) =>
    workspaceBridge.assignLabel(workspaceId, sessionId, labelId),

  unassignLabel: (workspaceId, sessionId, labelId) =>
    workspaceBridge.unassignLabel(workspaceId, sessionId, labelId),
}));

/**
 * Whether a session is one of the workspace this window shows: the only
 * sessions whose side panel layouts this window writes (`writeLayoutsOnlyFor`).
 */
export function sessionShownHere(sessionId: string): boolean {
  const workspaceId = useNavigationStore.getState().activeWorkspaceId;
  return (
    workspaceId !== null &&
    useWorkspaceStore.getState().getSession(workspaceId, sessionId) !== undefined
  );
}

const LEGACY_STORAGE_KEY = 'consola-workspaces';

/**
 * The records as zustand's persist middleware left them.
 *
 * Read raw rather than through the middleware because the middleware is gone:
 * this is an archaeology function, and it runs once.
 */
function readLegacyState(): { workspaces: Workspace[]; version: number } | null {
  const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
  if (!raw) return null;

  try {
    const envelope = JSON.parse(raw) as {
      state?: { workspaces?: Workspace[] };
      version?: number;
    };
    const workspaces = envelope.state?.workspaces;
    if (!Array.isArray(workspaces)) return null;
    return { workspaces, version: envelope.version ?? 0 };
  } catch {
    // A localStorage blob we cannot parse is not worth failing launch over:
    // main starts empty, and the raw value stays on disk to look at.
    return null;
  }
}

/**
 * Load the records from main, importing localStorage the first time.
 *
 * Called before the first render so no component ever sees an empty list it
 * would mistake for "no workspaces yet". The localStorage copy is deliberately
 * left in place after a successful import — it is the fallback for one release.
 * Once main's snapshot is in, the side panel layouts stored for sessions in
 * none of its workspaces are dropped, and the side panel store is told which
 * sessions' layouts this window writes: those of the workspace it shows.
 */
export async function hydrateWorkspaceStore(): Promise<void> {
  let snapshot = await workspaceBridge.getSnapshot();

  if (snapshot.needsImport) {
    const legacy = readLegacyState();
    if (legacy) {
      await workspaceBridge.importState(legacy.workspaces, legacy.version);
      snapshot = await workspaceBridge.getSnapshot();
    }
  }

  useWorkspaceStore.setState({ workspaces: snapshot.workspaces });
  keepOnlySessionsOf(snapshot.workspaces);
  writeLayoutsOnlyFor(sessionShownHere);

  workspaceBridge.onChanged((workspaces) => {
    const gone = vanishedSessions(useWorkspaceStore.getState().workspaces, workspaces);
    useWorkspaceStore.setState({ workspaces });
    gone.forEach(forgetSessionLocally);
  });
}
