/**
 * Records for tests: a workspace, its sessions, a harness. Plain data with no
 * browser in it, so unit tests (Node) and browser tests both build their
 * worlds from it. Names are the fixtures' fictional org: `sprocket`'s
 * `catalog-portal` repository.
 */
import { createBuiltInHarness } from '../../shared/harness';
import type { Harness } from '../../shared/harness';
import type { Scope, Session, Workspace } from '../../shared/workspace';

/** Fixed, so a record built twice is the same record. */
const AT = Date.UTC(2026, 10, 1, 9, 0, 0);

/** The repository every fixture workspace holds, unless a test gives another. */
export const REPOSITORY_PATH = '/work/sprocket/catalog-portal';

export function harnessFixture(overrides: Partial<Harness> = {}): Harness {
  return { ...createBuiltInHarness(), createdAt: AT, updatedAt: AT, ...overrides };
}

export function scopeFixture(overrides: Partial<Scope> = {}): Scope {
  return {
    id: 'catalog-portal',
    name: 'catalog-portal',
    path: REPOSITORY_PATH,
    isGitRepo: true,
    createdAt: AT,
    ...overrides,
  };
}

/** A workspace with one repository, the built-in harness as its default and no sessions. */
export function workspaceFixture(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: 'sprocket',
    name: 'Sprocket',
    defaultHarnessId: harnessFixture().id,
    scopes: [scopeFixture()],
    groups: [],
    labels: [],
    actions: [],
    sectionDefaults: {},
    sessions: [],
    createdAt: AT,
    updatedAt: AT,
    ...overrides,
  };
}

/**
 * A terminal session of `workspace`, in its first repository, that has run
 * before (`hasStarted`). Give `onMachineHost: true` for a conversation.
 */
export function sessionFixture(
  workspace: Pick<Workspace, 'id' | 'defaultHarnessId' | 'scopes'>,
  overrides: Partial<Session> = {},
): Session {
  const id = overrides.id ?? 'fix-search';
  return {
    id,
    name: 'Fix the search results page',
    nameIsUserSet: true,
    workspaceId: workspace.id,
    instanceId: `workspace-${workspace.id}-session-${id}`,
    claudeSessionId: `claude-${id}`,
    hasStarted: true,
    harnessId: workspace.defaultHarnessId,
    scopeId: workspace.scopes[0]?.id ?? 'catalog-portal',
    kind: 'interactive',
    createdAt: AT,
    lastActiveAt: AT,
    ...overrides,
  };
}

/** A workspace holding `sessions`, each built by `sessionFixture` from its overrides. */
export function workspaceWithSessions(
  sessions: Array<Partial<Session>>,
  overrides: Partial<Workspace> = {},
): Workspace {
  const workspace = workspaceFixture(overrides);
  return {
    ...workspace,
    sessions: sessions.map((session) => sessionFixture(workspace, session)),
  };
}
