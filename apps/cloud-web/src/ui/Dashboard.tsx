import {
  memo,
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { crumbsOf } from '../domain/crumbs';
import {
  closeOverlayHash,
  factoryNamedBy,
  openRowsOf,
  overlayOfHash,
  placeOf,
  sheetHashOf,
} from '../domain/dashboardPlace';
import type { NamedFactory } from '../domain/dashboardPlace';
import { FACTORY_PAGE_LABELS } from '../domain/factoryMessages';
import { FACTORIES_ID, factoryRouteOfHash, hashOfFactoryPage } from '../domain/factoryNav';
import { currentFactoryOf, destinationOfPick } from '../domain/factoryPicker';
import { shownWithPresses, starredOf } from '../domain/factoryStars';
import { runsHashOfOldSession } from '../domain/runsRoute';
import { chooseSection, hashOfSection, sectionIdOfHash } from '../domain/sections';
import { pagesOf, panelToggleWords, railSectionOf } from '../domain/shell';
import type { FactoriesState, Factory } from '../domain/factories';
import type { MyInvitation } from '../domain/invites';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { currentHash, openHash, replaceHash } from '../services/address';
import { onEscape, onPanelShortcut } from '../services/keyboard';
import { readPanelShown, writePanelShown } from '../services/panelStore';
import { readPickedFactory, writePickedFactory } from '../services/pickedFactoryStore';
import { onRunsAddressChange } from '../services/runsAddress';
import { isNarrowWindow, onNarrowWindowChange } from '../services/viewport';
import { Crumbs } from './Crumbs';
import { FactoryOnboarding } from './FactoryOnboarding';
import type { OnboardingResume } from './FactoryOnboarding';
import { FactoriesContext } from './factoriesContext';
import type { CreateFactoryOptions, HeldFactories } from './factoriesContext';
import { FactoryGroup } from './FactoryGroup';
import { FactorySettingsDialog } from './FactorySettingsDialog';
import { FactoryView, factoryLayout } from './FactoryView';
import type { FactorySheetPageId } from './FactoryView';
import { GitHubReturnContext } from './gitHubReturnContext';
import type { SheetGitHubReturn } from './gitHubReturnContext';
import { PanelToggle } from './PanelToggle';
import { Rail } from './Rail';
import { RAIL_SECTIONS } from './railSections';
import { useRunKnown } from './runCrumbs';
import { SectionPanel } from './SectionPanel';
import { SECTIONS } from './sections';
import type { Section, SectionProps } from './sections';
import { SettingsDialog } from './SettingsDialog';
import { StarredGroup } from './StarredGroup';
import { useFactories } from './useFactories';
import { useFactoryStars } from './useFactoryStars';
import { WorkspaceAccountMenu } from './WorkspaceAccountMenu';

/**
 * The address's hash, kept in step with it: a link followed, back and forward, and what the Runs
 * section writes in place (its filters, a run's view), which fires no `hashchange`
 * (`runsAddress.ts`), so the bar and the panel follow a factory picked in the list too.
 */
function useHash(): string {
  return useSyncExternalStore(onRunsAddressChange, currentHash);
}

/** Whether the window is narrow, kept in step with it. */
function useNarrowWindow(): boolean {
  return useSyncExternalStore(onNarrowWindowChange, isNarrowWindow);
}

/**
 * The factory last picked in the workspace, as this browser keeps it (`pickedFactoryStore`), and
 * what keeps another: read again for each workspace, written only when it changes.
 */
function usePickedFactory(workspaceId: string): [string | null, (factoryId: string) => void] {
  const [kept, setKept] = useState(() => ({ workspaceId, id: readPickedFactory(workspaceId) }));
  const id = kept.workspaceId === workspaceId ? kept.id : readPickedFactory(workspaceId);
  const keep = useCallback(
    (factoryId: string) => {
      setKept((before) =>
        before.workspaceId === workspaceId && before.id === factoryId
          ? before
          : { workspaceId, id: factoryId },
      );
      if (readPickedFactory(workspaceId) !== factoryId) writePickedFactory(workspaceId, factoryId);
    },
    [workspaceId],
  );
  return [id, keep];
}

/**
 * The open workspace's pages, in the shell: the rail down the window's left edge (`Rail`), the
 * open rail section's panel beside it (`SectionPanel`), the panel's toggle in one place at the
 * top just right of the rail (`PanelToggle`), the breadcrumb bar beside it on the chrome, level with
 * the panel's name (`Crumbs`, `crumbsOf`), on every page, and under them the page the address
 * names, on a sheet of its own beside the panel.
 *
 * The rail holds the sections (`RAIL_SECTIONS`): Agents under Consola's C, and Customize at its
 * foot, over the workspace's tile and the person's picture, which open the workspace and account
 * menu (`WorkspaceAccountMenu`: Settings, Members, switching workspaces, invites, a new workspace,
 * Sign out). The Agents panel lists Overview, Runs and Factories (`SECTIONS`), then the Factory
 * group: the picker's trigger for the current factory and only that factory's rows under it
 * (`FactoryGroup`); the Customize panel lists MCPs. Every row is a link and the address picks the
 * page, so a reload, a shared link and the browser's back and forward all land where they point.
 * The address names pages, never a rail section: the page says which section is open
 * (`railSectionOf`). `workspaces` is null when they could not be listed.
 *
 * The current factory is the one the address names (a factory's page, Runs narrowed to one, or a
 * run once its record says its factory, `runCrumbs.ts`), else the one last picked in the
 * workspace, as this browser keeps it, else the first listed (`currentFactoryOf`). A factory the
 * address names becomes the one last picked. Picking another, in the panel or the bar, keeps the
 * kind of page (`destinationOfPick`).
 *
 * The panel shows unless the person hid it, with its toggle or ⌘\ (Ctrl+\), and this
 * browser remembers which (`panelStore`). On a narrow window it never takes the page's room: it
 * starts hidden and opens over the page, and a page chosen in it, Escape or the shade over the
 * page closes it again, without touching what is remembered for a wide window.
 *
 * The factories are read once here (`useFactories`) for the panel, the bar, the Factories page
 * (`FactoriesContext`) and a factory's page alike, so they always agree, and read again after any
 * create, rename or move. New factory is a dialog over the dashboard (`FactoryOnboarding`), opened
 * from the group's +, the picker, the Factories page, or a name typed that no factory has. The
 * list is read again as soon as the factory is made, so the panel shows it behind the dialog, and
 * once made, closing the dialog picks it and opens the page the dialog names.
 *
 * Stars are the person's own and come with the list (`starredAt`). A press of one shows at once
 * everywhere (`useFactoryStars`, laid over the list with `shownWithPresses`) until the list read
 * after it agrees. The Starred group, above the Factory group, lists them; choosing one picks it
 * by the picker's rule.
 *
 * A page is keyed by the workspace too, so switching workspaces starts it again rather than
 * showing what it loaded for the last one.
 *
 * Settings is no page of its own: the menu's Settings… and Members… open it as a dialog over the
 * page that was open (`#/settings/<page>`), as in the desktop app, and closing it goes back to
 * that page. An address that opens Settings directly (the API's GitHub callback) has the first
 * section behind it.
 */
/** Non-Settings GitHub OAuth return handed from `App` to `Dashboard`. */
export type DashboardGitHubArrival =
  | {
      kind: 'factory-dialog';
      workspaceId: string;
      firstRun: boolean;
      resume: OnboardingResume;
    }
  | SheetGitHubReturn;

export function Dashboard({
  me,
  workspace,
  workspaces,
  onSwitched,
  onCreate,
  invites,
  initialGitHubReturn = null,
  onClearGitHubReturn,
}: Omit<SectionProps, 'onWorkspaceChanged'> & {
  workspaces: MyWorkspace[] | null;
  onSwitched: () => Promise<void>;
  onCreate: () => void;
  invites: MyInvitation[] | null;
  initialGitHubReturn?: DashboardGitHubArrival | null;
  onClearGitHubReturn?: () => void;
}) {
  const address = useHash();
  // An address of the Sessions section, which is gone, leads to Runs, in place of itself.
  const moved = runsHashOfOldSession(address);
  useEffect(() => {
    if (moved !== null) replaceHash(moved);
  }, [moved]);
  const hash = moved ?? address;
  const overlay = overlayOfHash(hash);
  const settingsOpen = overlay?.kind === 'settings';
  const factorySettings = overlay?.kind === 'factory-settings' ? overlay : null;
  const overlayOpen = overlay !== null;
  // The page under Settings or Factory Settings: the last non-overlay address before it opened,
  // or null when the person landed directly on an overlay URL.
  const behind = useRef<string | null>(null);
  if (!overlayOpen) behind.current = hash;
  const shown = sheetHashOf(hash, overlay, behind.current);
  const rawFactoryRoute = factoryRouteOfHash(shown);
  const factoryRoute =
    rawFactoryRoute && rawFactoryRoute.page !== 'settings' ? rawFactoryRoute : null;
  const section = chooseSection(SECTIONS, factoryRoute ? null : sectionIdOfHash(shown));
  const place = placeOf(shown, section.id);
  const rail = railSectionOf(
    RAIL_SECTIONS,
    factoryRoute ? { kind: 'factory' } : { kind: 'page', rail: section.rail },
  );
  const factories = useFactories(workspace.id);
  const stars = useFactoryStars(workspace.id, factories.reload);
  // The list with the person's presses of stars on their way, which every place shows.
  const shownState = useMemo(
    () =>
      factories.state?.kind === 'listed'
        ? {
            ...factories.state,
            factories: shownWithPresses(factories.state.factories, stars.presses),
          }
        : factories.state,
    [factories.state, stars.presses],
  );
  // New factory open, with the name/template it opened with, optional resumed GitHub OAuth state,
  // and the factory once it is made.
  const [creating, setCreating] = useState<{
    name: string;
    templateId?: string;
    firstRun?: boolean;
    resume?: OnboardingResume;
    made: Factory | null;
  } | null>(() =>
    initialGitHubReturn?.kind === 'factory-dialog' &&
    initialGitHubReturn.workspaceId === workspace.id
      ? {
          name: initialGitHubReturn.resume.snapshot.factoryName,
          templateId: initialGitHubReturn.resume.snapshot.originId ?? undefined,
          firstRun: initialGitHubReturn.firstRun,
          resume: initialGitHubReturn.resume,
          made: null,
        }
      : null,
  );
  const sheetGitHubReturn: SheetGitHubReturn | null =
    initialGitHubReturn !== null && initialGitHubReturn.kind !== 'factory-dialog'
      ? initialGitHubReturn
      : null;
  const clearSheetGitHubReturn = useCallback(() => {
    onClearGitHubReturn?.();
  }, [onClearGitHubReturn]);
  const gitHubReturnContext = useMemo(
    () => ({ pending: sheetGitHubReturn, clear: clearSheetGitHubReturn }),
    [sheetGitHubReturn, clearSheetGitHubReturn],
  );
  const listed = shownState?.kind === 'listed' ? shownState : null;
  // The teams the list last named in this workspace. New factory keeps them while a read fails
  // (the one it asks for after a refused create, say), rather than close and lose the draft.
  const [listedTeams, setListedTeams] = useState<{ workspaceId: string; teams: Team[] } | null>(
    null,
  );
  if (listed && (listedTeams?.teams !== listed.teams || listedTeams.workspaceId !== workspace.id)) {
    setListedTeams({ workspaceId: workspace.id, teams: listed.teams });
  }
  const teams =
    listed?.teams ?? (listedTeams?.workspaceId === workspace.id ? listedTeams.teams : null);

  // Which factory is current, and the rows and crumbs that follow from it.
  const run = useRunKnown(workspace.id, place.kind === 'run' ? place.runId : null);
  const runFactoryId = typeof run === 'object' ? run.factory.id : null;
  const named = factoryNamedBy(place, runFactoryId);
  const [picked, keepPicked] = usePickedFactory(workspace.id);
  const current = listed ? currentFactoryOf(listed.factories, named, picked) : null;
  const namedListed = named !== null && listed?.factories.some((factory) => factory.id === named);
  useEffect(() => {
    if (namedListed && named !== null) keepPicked(named);
  }, [namedListed, named, keepPicked]);
  const open = openRowsOf(place, current?.id ?? null, runFactoryId);
  const crumbs = crumbsOf({
    place,
    sectionLabel: section.label,
    home: hashOfSection(SECTIONS[0].id),
    factories: listed ? listed.factories : factories.state === null ? 'loading' : 'unread',
    run,
  });

  const create = (options?: CreateFactoryOptions) => {
    if (typeof options === 'string') {
      setCreating({ name: options, made: null });
    } else {
      setCreating({
        name: options?.name ?? '',
        templateId: options?.templateId,
        made: null,
      });
    }
  };
  const pickFactory = (factory: NamedFactory) => {
    keepPicked(factory.id);
    openHash(destinationOfPick(place, factory.id));
  };
  const showAllFactories = () => openHash(hashOfSection(FACTORIES_ID));
  const held: HeldFactories = {
    state: shownState,
    reload: factories.reload,
    create,
    setStar: stars.setStar,
    starFailure: stars.failure,
  };

  const openFactory =
    factoryRoute && factoryRoute.page !== 'settings'
      ? { ...factoryRoute, page: factoryRoute.page }
      : null;
  const openName = listed?.factories.find((factory) => factory.id === openFactory?.factoryId)?.name;
  const label = openFactory
    ? openFactory.page === 'automations' && openFactory.automation
      ? `${openName ?? 'Factory'} · ${openFactory.automation}`
      : `${openName ?? 'Factory'} · ${FACTORY_PAGE_LABELS[openFactory.page]}`
    : typeof run === 'object' && place.kind === 'run'
      ? run.title
      : section.label;
  const settingsFactoryName = factorySettings
    ? listed?.factories.find((factory) => factory.id === factorySettings.factoryId)?.name
    : undefined;
  const pageTitle = settingsOpen
    ? 'Settings'
    : factorySettings
      ? `${settingsFactoryName ?? 'Factory'} · ${FACTORY_PAGE_LABELS.settings}`
      : label;

  const closeOverlay = () => {
    if (overlay) openHash(closeOverlayHash(overlay, behind.current, hashOfSection(SECTIONS[0].id)));
  };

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
      <title>{`${pageTitle} · ${workspace.name} · Consola Cloud`}</title>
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
        current={overlayOpen ? null : open.section}
        shown={panelShown}
        panelRef={panel}
      >
        {rail.factories && (
          <StarredGroup
            starred={listed ? starredOf(listed.factories) : []}
            currentId={current?.id ?? null}
            hrefOf={(factory) => destinationOfPick(place, factory.id)}
            onChoose={(factory) => keepPicked(factory.id)}
            onStar={stars.setStar}
            failure={stars.failure}
          />
        )}
        {rail.factories && (
          <FactoryGroup
            workspaceId={workspace.id}
            state={shownState}
            current={current}
            open={
              settingsOpen
                ? null
                : factorySettings
                  ? factorySettings.factoryId === current?.id
                    ? 'settings'
                    : null
                  : open.factory
            }
            onPick={pickFactory}
            onAll={showAllFactories}
            onNew={create}
            onRetry={() => void factories.reload()}
            onStar={stars.setStar}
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
      <Crumbs
        key={shown}
        crumbs={crumbs}
        workspace={workspace}
        factories={listed?.factories ?? null}
        current={current}
        onPick={pickFactory}
        onAll={showAllFactories}
        onNew={create}
      />
      <div className="content">
        <div className="content-scroll">
          <main
            className="content-inner"
            data-layout={openFactory ? factoryLayout(openFactory.page) : section.layout}
          >
            <FactoriesContext value={held}>
              <GitHubReturnContext value={gitHubReturnContext}>
                <SheetPage
                  me={me}
                  workspace={workspace}
                  onWorkspaceChanged={onSwitched}
                  section={section}
                  factoryId={openFactory?.factoryId ?? null}
                  factoryPage={openFactory?.page ?? null}
                  factoryAutomation={openFactory?.automation ?? null}
                  opening={moved !== null ? 'Opening Runs…' : null}
                  factories={factories.state}
                  onFactoriesChanged={factories.reload}
                />
              </GitHubReturnContext>
            </FactoriesContext>
          </main>
        </div>
      </div>
      {settingsOpen && (
        <SettingsDialog
          key={workspace.id}
          me={me}
          workspace={workspace}
          onWorkspaceChanged={onSwitched}
          onClose={closeOverlay}
        />
      )}
      {factorySettings && (
        <FactorySettingsDialog
          key={`${workspace.id} ${factorySettings.factoryId}`}
          factoryId={factorySettings.factoryId}
          section={factorySettings.section}
          state={factories.state}
          workspace={workspace}
          onChanged={factories.reload}
          onClose={closeOverlay}
        />
      )}
      {creating && (teams || creating.made) && (
        <FactoryOnboarding
          key={`${workspace.id}-${creating.templateId ?? ''}-${creating.resume ? 'resume' : 'new'}`}
          teams={teams ?? []}
          workspace={workspace}
          initialName={creating.name}
          initialTemplateId={creating.templateId}
          initialResume={creating.resume ?? null}
          firstRun={creating.firstRun ?? listed?.factories.length === 0}
          onStale={factories.reload}
          onMade={(factory) => {
            setCreating((last) => last && { ...last, made: factory });
            void factories.reload();
          }}
          onClose={(destination) => {
            const { made, resume } = creating;
            setCreating(null);
            if (resume) onClearGitHubReturn?.();
            if (made === null) return;
            keepPicked(made.id);
            openHash(destination ?? hashOfFactoryPage(made.id));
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
  factoryAutomation,
  opening,
  factories,
  onFactoriesChanged,
}: SectionProps & {
  section: Section;
  factoryId: string | null;
  factoryPage: FactorySheetPageId | null;
  factoryAutomation: string | null;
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
        automation={factoryAutomation}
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
