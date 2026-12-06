/**
 * Mount helpers: the parts of the window the browser tests draw, each seeded
 * the way the app starts (`seed.ts`) and pointed at a workspace and session
 * through the navigation store's own actions. Each draws inside the providers
 * `router.tsx` puts around the layout, and inside the layout's own grid, so
 * the app's CSS lays it out as the window does (the side bar hidden, unless
 * the helper draws it).
 */
import { useEffect } from 'react';
import type { ReactNode } from 'react';
import { BrowserHost } from '../components/Browser';
import { Layout } from '../components/Layout';
import { Sidebar } from '../components/Sidebar';
import { ContentView } from '../components/Views/ContentView';
import type { SettingsSection } from '../components/Dialogs/settingsSections';
import { CommandPaletteProvider } from '../contexts/CommandPaletteContext';
import { SettingsProvider, useSettings } from '../contexts/SettingsContext';
import { useNavigationStore } from '../stores/navigationStore';
import { useWorkspaceStore } from '../stores/workspaceStore';
import type { Session, Workspace } from '../../shared/workspace';
import { workspaceWithSessions } from './builders';
import { holdFakeConversation } from './conversation';
import type { FakeConversation } from './conversation';
import type { FakeWorld } from './fakeBridge';
import { render } from './render';
import type { Rendered, RenderOptions } from './render';
import { seed } from './seed';

export interface MountSeed extends RenderOptions {
  /**
   * What main holds. With no workspaces, one workspace (`sprocket`) with one
   * terminal session (`fix-search`) that has run before.
   */
  world?: Partial<FakeWorld>;
  /** The workspace the window shows: the first one, unless named. */
  workspaceId?: string;
  /** The session the window shows: the workspace's first, unless named; null for none. */
  sessionId?: string | null;
}

export interface Mounted extends Rendered {
  readonly workspaceId: string;
  /** The session shown, or null. */
  readonly sessionId: string | null;
  /** The shown workspace's record as the store holds it now. */
  workspace(): Workspace;
  /** The shown session's record as the store holds it now. */
  session(): Session;
  /**
   * The fake conversation of each conversation session of the world
   * (`onMachineHost`), by session id, held before anything was drawn.
   */
  readonly conversations: ReadonlyMap<string, FakeConversation>;
}

/** The providers `router.tsx` puts around the layout. */
function AppProviders({ children }: { children: ReactNode }) {
  return (
    <SettingsProvider>
      <CommandPaletteProvider>{children}</CommandPaletteProvider>
    </SettingsProvider>
  );
}

/** Seeds, holds fake conversations, and points the window at the workspace and session. */
async function prepare(options: MountSeed) {
  const workspaces = options.world?.workspaces ?? [workspaceWithSessions([{}])];
  await seed({ ...options.world, workspaces });
  const workspace =
    workspaces.find((candidate) => candidate.id === options.workspaceId) ?? workspaces[0];
  if (!workspace) throw new Error('mount: the world holds no workspace.');
  const sessionId =
    options.sessionId === undefined ? (workspace.sessions[0]?.id ?? null) : options.sessionId;
  const conversations = new Map<string, FakeConversation>();
  for (const session of workspaces.flatMap((candidate) => candidate.sessions)) {
    if (session.onMachineHost) conversations.set(session.id, holdFakeConversation(session));
  }
  const navigation = useNavigationStore.getState();
  await navigation.setActiveWorkspace(workspace.id);
  navigation.setActiveSession(sessionId);
  return { workspaceId: workspace.id, sessionId, conversations };
}

function mounted(
  rendered: Rendered,
  { workspaceId, sessionId, conversations }: Awaited<ReturnType<typeof prepare>>,
): Mounted {
  const workspace = () => {
    const found = useWorkspaceStore.getState().getWorkspace(workspaceId);
    if (!found) throw new Error(`mount: no workspace ${workspaceId} in the store.`);
    return found;
  };
  return {
    ...rendered,
    workspaceId,
    sessionId,
    conversations,
    workspace,
    session: () => {
      const found = workspace().sessions.find((candidate) => candidate.id === sessionId);
      if (!found) throw new Error(`mount: no session ${String(sessionId)} in the store.`);
      return found;
    },
  };
}

/**
 * A session's pane as the window draws it: `ContentView` (the conversation's
 * terminal, or for a conversation session its pane over a fake conversation,
 * then the info panel and the side panel) in the layout's content area, and
 * `BrowserHost` beside it, where the layout keeps every page.
 */
export async function renderContentView(
  options: MountSeed = {},
): Promise<Mounted & { readonly sessionId: string }> {
  const prepared = await prepare(options);
  if (prepared.sessionId === null) throw new Error('renderContentView: name a session to show.');
  const sessionId = prepared.sessionId;
  const rendered = await render(
    <AppProviders>
      <div className="layout sidebar-hidden">
        <main className="content-area">
          <ContentView workspaceId={prepared.workspaceId} sessionId={sessionId} />
        </main>
        <BrowserHost />
      </div>
    </AppProviders>,
    options,
  );
  return { ...mounted(rendered, prepared), sessionId };
}

/** The sidebar of the window's workspace, in the layout's grid with the side bar shown. */
export async function renderSidebar(options: MountSeed = {}): Promise<Mounted> {
  const prepared = await prepare(options);
  const rendered = await render(
    <AppProviders>
      <div className="layout">
        <Sidebar />
      </div>
    </AppProviders>,
    options,
  );
  return mounted(rendered, prepared);
}

/** The Settings dialog, open on `section` (where it last was, unless named). */
export async function renderSettings(
  options: MountSeed & { section?: SettingsSection } = {},
): Promise<Mounted> {
  const prepared = await prepare(options);
  const rendered = await render(
    <AppProviders>
      <OpenSettings section={options.section} />
    </AppProviders>,
    options,
  );
  return mounted(rendered, prepared);
}

function OpenSettings({ section }: { section?: SettingsSection }) {
  const { openSettings } = useSettings();
  useEffect(() => openSettings(section), [openSettings, section]);
  return null;
}

/**
 * The whole window (`Layout`, as `router.tsx` draws it): the header, the
 * workspace rail, the sidebar, the session's pane, the pages, the dialogs, and
 * the window's keyboard shortcuts (`useKeyboardShortcuts`). For a test of a
 * chord or of something that crosses those parts; a narrower helper otherwise.
 */
export async function renderApp(options: MountSeed = {}): Promise<Mounted> {
  const prepared = await prepare(options);
  const rendered = await render(
    <AppProviders>
      <Layout />
    </AppProviders>,
    options,
  );
  return mounted(rendered, prepared);
}
