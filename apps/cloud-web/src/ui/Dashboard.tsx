import {
  memo,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { FACTORY_PAGE_LABELS } from '../domain/factoryMessages';
import { factoryLanding, factoryRouteOfHash, hashOfFactoryPage } from '../domain/factoryNav';
import { pluginsHashOfOldPart } from '../domain/pluginsRoute';
import { runsHashOfOldSession } from '../domain/runsRoute';
import { chooseSection, hashOfSection, sectionIdOfHash } from '../domain/sections';
import { SETTINGS_SECTION_ID } from '../domain/settings';
import { pagesOf, panelToggleWords, railSectionOf } from '../domain/shell';
import type { FactoriesState } from '../domain/factories';
import type { FactoryPageId } from '../domain/factoryNav';
import type { MyInvitation } from '../domain/invites';
import type { MyWorkspace } from '../domain/workspace';
import { currentHash, onHashChange, openHash, replaceHash } from '../services/address';
import { onEscape, onPanelShortcut } from '../services/keyboard';
import { readPanelShown, writePanelShown } from '../services/panelStore';
import { isNarrowWindow, onNarrowWindowChange } from '../services/viewport';
import { FactoriesNav } from './FactoriesNav';
import { FactoryView, factoryLayout } from './FactoryView';
import { NewFactoryDialog } from './NewFactoryDialog';
import { PanelToggle, SheetNotch } from './PanelToggle';
import { Rail } from './Rail';
import { RAIL_SECTIONS } from './railSections';
import { SectionPanel } from './SectionPanel';
import { SECTIONS } from './sections';
import type { Section, SectionProps } from './sections';
import { SettingsDialog } from './SettingsDialog';
import { useFactories } from './useFactories';
import { WorkspaceAccountMenu } from './WorkspaceAccountMenu';

/** The address's hash, kept in step with it. */
function useHash(): string {
  return useSyncExternalStore(onHashChange, currentHash);
}

/** Whether the window is narrow, kept in step with it. */
function useNarrowWindow(): boolean {
  return useSyncExternalStore(onNarrowWindowChange, isNarrowWindow);
}

/**
 * The open workspace's pages, in the shell: the rail down the window's left edge (`Rail`), the
 * open rail section's panel beside it (`SectionPanel`), the panel's toggle in one place at the
 * top just right of the rail (`PanelToggle`), and the page the address names on a sheet of its
 * own beside the panel, which wraps around the toggle while the panel hides (`SheetNotch`).
 *
 * The rail holds the sections (`RAIL_SECTIONS`): Agents under Consola's C, and Customize at its
 * foot, over the workspace's tile and the person's picture, which open the workspace and account
 * menu (`WorkspaceAccountMenu`: Settings, Members, switching workspaces, invites, a new workspace,
 * Sign out). The Agents panel lists Overview and Runs (`SECTIONS`), then the Factories
 * group, every factory the person sees with its pages under it (`FactoriesNav`,
 * `#/factories/<id>/<page>`); the Customize panel lists MCPs. Every row is a link and the address
 * picks the page, so a reload, a shared link and the browser's back and forward all land where
 * they point. The address names pages, never a rail section: the page says which section is open
 * (`railSectionOf`). `workspaces` is null when they could not be listed.
 *
 * The panel shows unless the person hid it, with its toggle or ⌘\ (Ctrl+\), and this
 * browser remembers which (`panelStore`). On a narrow window it never takes the page's room: it
 * starts hidden and opens over the page, and a page chosen in it, Escape or the shade over the
 * page closes it again, without touching what is remembered for a wide window.
 *
 * The factories are read once here (`useFactories`) for the panel and a factory's page alike, so
 * the two always agree, and read again after any create, rename or move. `#/factories` alone
 * lands on the first factory's definition, or Overview when there is none. New factory is a
 * dialog over the dashboard, opened from the group's +.
 *
 * A page is keyed by the workspace too, so switching workspaces starts it again rather than
 * showing what it loaded for the last one.
 *
 * Settings is no page of its own: the menu's Settings… and Members… open it as a dialog over the
 * page that was open (`#/settings/<page>`), as in the desktop app, and closing it goes back to
 * that page. An address that opens Settings directly (the API's GitHub callback) has the first
 * section behind it.
 */
export function Dashboard({
  me,
  workspace,
  workspaces,
  onSwitched,
  onCreate,
  invites,
}: Omit<SectionProps, 'onWorkspaceChanged'> & {
  workspaces: MyWorkspace[] | null;
  onSwitched: () => Promise<void>;
  onCreate: () => void;
  invites: MyInvitation[] | null;
}) {
  const address = useHash();
  // An address of a section that is gone leads to where it went, in place of itself: Sessions to
  // Runs, and Customize's Subagents, Commands and Hooks to Plugins.
  const moved = runsHashOfOldSession(address) ?? pluginsHashOfOldPart(address);
  useEffect(() => {
    if (moved !== null) replaceHash(moved);
  }, [moved]);
  const hash = moved ?? address;
  const settingsOpen = sectionIdOfHash(hash) === SETTINGS_SECTION_ID;
  // The page under Settings: the last address before it opened.
  const behind = useRef('');
  if (!settingsOpen) behind.current = hash;
  const shown = settingsOpen ? behind.current : hash;
  const factoryRoute = factoryRouteOfHash(shown);
  const section = chooseSection(SECTIONS, factoryRoute ? null : sectionIdOfHash(shown));
  const rail = railSectionOf(
    RAIL_SECTIONS,
    factoryRoute ? { kind: 'factory' } : { kind: 'page', rail: section.rail },
  );
  const factories = useFactories(workspace.id);
  const [creating, setCreating] = useState(false);
  const listed = factories.state?.kind === 'listed' ? factories.state : null;

  // `#/factories` alone names no page: it lands on the first factory, or the first section,
  // once the factories are read, in place of the address that named it.
  const landing = factoryRoute?.kind === 'landing' && !settingsOpen;
  const state = factories.state;
  useEffect(() => {
    if (!landing || state === null) return;
    const first = state.kind === 'listed' ? factoryLanding(state.factories) : null;
    replaceHash(first ?? hashOfSection(SECTIONS[0].id));
  }, [landing, state]);

  const openFactory = factoryRoute?.kind === 'page' ? factoryRoute : null;
  const openName = listed?.factories.find((factory) => factory.id === openFactory?.factoryId)?.name;
  const label = openFactory
    ? `${openName ?? 'Factory'} · ${FACTORY_PAGE_LABELS[openFactory.page]}`
    : section.label;

  // The panel: kept shown or hidden on a wide window; on a narrow one, open over the page only
  // from the moment it was asked for until the address moves on.
  const panelId = useId();
  const panel = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const narrow = useNarrowWindow();
  const [kept, setKept] = useState(readPanelShown);
  const [openedAt, setOpenedAt] = useState<string | null>(null);
  const panelShown = narrow ? openedAt === hash : kept;

  function showPanel(show: boolean) {
    // Hiding the panel with the keyboard in it hands the keyboard to the toggle, not the page.
    if (!show && panel.current?.contains(document.activeElement)) toggle.current?.focus();
    if (narrow) {
      setOpenedAt(show ? hash : null);
    } else {
      setKept(show);
      writePanelShown(show);
    }
  }

  const togglePanel = useEffectEvent(() => showPanel(!panelShown));
  useEffect(() => onPanelShortcut(togglePanel), []);

  const closeOverPage = useEffectEvent(() => {
    if (narrow && panelShown) showPanel(false);
  });
  useEffect(() => onEscape(closeOverPage), []);

  return (
    <div className="shell" data-panel={panelShown ? 'shown' : 'hidden'}>
      <title>{`${settingsOpen ? 'Settings' : label} · ${workspace.name} · Consola Cloud`}</title>
      <Rail
        active={rail.id}
        foot={
          <WorkspaceAccountMenu
            me={me}
            workspace={workspace}
            workspaces={workspaces}
            invites={invites}
            onSwitched={onSwitched}
            onCreate={onCreate}
          />
        }
      />
      <PanelToggle
        panelId={panelId}
        panelLabel={rail.label}
        shown={panelShown}
        onToggle={() => showPanel(!panelShown)}
        toggleRef={toggle}
      />
      <SectionPanel
        id={panelId}
        rail={rail}
        pages={pagesOf(SECTIONS, rail.id)}
        current={!factoryRoute && !settingsOpen ? section.id : null}
        shown={panelShown}
        panelRef={panel}
      >
        {rail.factories && (
          <FactoriesNav
            key={workspace.id}
            workspace={workspace}
            state={factories.state}
            open={openFactory}
            current={!settingsOpen}
            onNew={() => setCreating(true)}
            onRetry={() => void factories.reload()}
          />
        )}
      </SectionPanel>
      {narrow && panelShown && (
        <button
          type="button"
          className="panel-shade"
          aria-label={panelToggleWords(true)}
          tabIndex={-1}
          onClick={() => showPanel(false)}
        />
      )}
      <SheetNotch />
      <div className="content">
        <main
          className="content-inner"
          data-layout={openFactory ? factoryLayout(openFactory.page) : section.layout}
        >
          <SheetPage
            me={me}
            workspace={workspace}
            onWorkspaceChanged={onSwitched}
            section={section}
            factoryId={openFactory?.factoryId ?? null}
            factoryPage={openFactory?.page ?? null}
            opening={
              moved !== null
                ? `Opening ${section.label}…`
                : factoryRoute?.kind === 'landing'
                  ? 'Opening your factories…'
                  : null
            }
            factories={factories.state}
            onFactoriesChanged={factories.reload}
          />
        </main>
      </div>
      {settingsOpen && (
        <SettingsDialog
          key={workspace.id}
          me={me}
          workspace={workspace}
          onWorkspaceChanged={onSwitched}
          onClose={() =>
            openHash(
              sectionIdOfHash(behind.current) ? behind.current : hashOfSection(SECTIONS[0].id),
            )
          }
        />
      )}
      {creating && listed && (
        <NewFactoryDialog
          key={workspace.id}
          teams={listed.teams}
          workspace={workspace}
          onStale={factories.reload}
          onClose={() => setCreating(false)}
          onCreated={async (factory) => {
            await factories.reload();
            setCreating(false);
            openHash(hashOfFactoryPage(factory.id));
          }}
        />
      )}
    </div>
  );
}

/**
 * The page the address names, on the sheet: a factory's page, an address on its way elsewhere, or a
 * section's page. Memoised on what it shows, so showing or hiding the panel, which renders the
 * dashboard again, does not render a heavy page (the definition's editor, a chat) again with it.
 */
const SheetPage = memo(function SheetPage({
  me,
  workspace,
  onWorkspaceChanged,
  section,
  factoryId,
  factoryPage,
  opening,
  factories,
  onFactoriesChanged,
}: SectionProps & {
  section: Section;
  factoryId: string | null;
  factoryPage: FactoryPageId | null;
  /** What the page says while its address gives way to the one it leads to; null otherwise. */
  opening: string | null;
  factories: FactoriesState | null;
  onFactoriesChanged: () => Promise<void>;
}) {
  if (factoryId !== null && factoryPage !== null) {
    return (
      <FactoryView
        key={`${workspace.id} ${factoryId}`}
        factoryId={factoryId}
        page={factoryPage}
        state={factories}
        personId={me.user.id}
        workspace={workspace}
        onChanged={onFactoriesChanged}
      />
    );
  }
  if (opening !== null) {
    return (
      <p className="muted" role="status">
        {opening}
      </p>
    );
  }
  const { View } = section;
  return (
    <View
      key={`${workspace.id} ${section.id}`}
      me={me}
      workspace={workspace}
      onWorkspaceChanged={onWorkspaceChanged}
    />
  );
});
