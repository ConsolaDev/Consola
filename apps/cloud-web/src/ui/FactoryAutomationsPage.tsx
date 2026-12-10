import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Check,
  ChevronRight,
  FileCode,
  Filter,
  LayoutTemplate,
  Plus,
  Workflow,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Factory, FactoryRead, FactoryVersion } from '../domain/factories';
import {
  applyAutomationDraftToFiles,
  blankAutomationDraft,
  editorDraftFromRecord,
  humanizeAutomationName,
  promptSummary,
  readFactoryAutomations,
  summarizeTriggers,
  toggleAutomationInFiles,
} from '../domain/factoryAutomations';
import type {
  AutomationEditorDraft,
  AutomationRecord,
  FactoryAutomationsSnapshot,
} from '../domain/factoryAutomations';
import {
  draftFromReadyTemplate,
  READY_AUTOMATION_TEMPLATES,
} from '../domain/factoryAutomationTemplates';
import type { ReadyAutomationTemplate } from '../domain/factoryAutomationTemplates';
import {
  FACTORY_GONE,
  messageForAutomationSave,
  messageForFactoriesState,
} from '../domain/factoryMessages';
import {
  hashOfFactoryAutomation,
  hashOfFactoryPage,
  hashOfFactorySettings,
} from '../domain/factoryNav';
import { isInstalled } from '../domain/slack';
import type { SlackApp, SlackAppAnswer } from '../domain/slack';
import { installedWhere } from '../domain/slackMessages';
import type { MyWorkspace } from '../domain/workspace';
import { openHash } from '../services/address';
import { factoriesService } from '../services/factories';
import { slackService } from '../services/slack';
import { AutomationDetailEditor } from './AutomationDetailEditor';
import { AutomationTemplatesGallery } from './AutomationTemplatesGallery';
import { useHasUnsavedEdits } from './factoryDrafts';
import { FactoryTile } from './FactoryTile';
import { ServiceMark } from './serviceMarks';
import './FactoryAutomations.css';

type OverviewTab = 'defined' | 'templates';

type CreateDraftState = {
  readonly key: number;
  readonly draft: AutomationEditorDraft;
  readonly templateTitle: string | null;
};

type FlashBanner = {
  readonly tone: 'done' | 'warning' | 'danger';
  readonly message: string;
  readonly actionLabel?: string;
  readonly onAction?: () => void;
};

const ROW_SAVED_MS = 2200;

/**
 * A factory's Automations page (`#/factories/<id>/automations` and
 * `#/factories/<id>/automations/<name>`).
 *
 * Lists every automation defined in `automations/<name>/automation.md` with its live/paused state,
 * lets people toggle an automation on or off in one click (optimistic save to the next factory
 * version), open any automation to inspect and edit its triggers, filters, target agent and prompt,
 * and adopt ready-made templates.
 */
export function FactoryAutomationsPage({
  factory,
  automationName,
  personId,
  workspace,
  onChanged,
}: {
  factory: Factory;
  /** Automation slug from `#/factories/<id>/automations/<name>`, or null on the overview. */
  automationName: string | null;
  personId: string;
  workspace: MyWorkspace;
  onChanged: () => Promise<void>;
}) {
  const [read, setRead] = useState<FactoryRead | null>(null);
  const [slackAnswer, setSlackAnswer] = useState<SlackAppAnswer | null>(null);
  const latest = useRef(0);
  const workspaceId = workspace.id;
  const factoryId = factory.id;

  const load = useCallback(async () => {
    const asked = ++latest.current;
    const [factoryRead, slackRead] = await Promise.all([
      factoriesService.loadFactory({ id: workspaceId }, factoryId),
      slackService.loadApp({ id: workspaceId }, factoryId),
    ]);
    if (asked !== latest.current) return;
    setRead(factoryRead);
    setSlackAnswer(slackRead);
    if (factoryRead.kind === 'not-found') await onChanged();
  }, [workspaceId, factoryId, onChanged]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      const [factoryRead, slackRead] = await Promise.all([
        factoriesService.loadFactory({ id: workspaceId }, factoryId),
        slackService.loadApp({ id: workspaceId }, factoryId),
      ]);
      if (!active) return;
      setRead(factoryRead);
      setSlackAnswer(slackRead);
      if (factoryRead.kind === 'not-found') await onChanged();
    };
    void run();
    return () => {
      active = false;
    };
  }, [workspaceId, factoryId, onChanged]);

  if (read?.kind === 'found') {
    return (
      <AutomationsWorkspace
        factory={factory}
        automationName={automationName}
        personId={personId}
        workspace={workspace}
        initialVersion={read.version}
        slackApp={slackAnswer?.kind === 'found' ? slackAnswer.app : null}
        onChanged={onChanged}
        onReload={load}
      />
    );
  }

  return (
    <div className="auto-page">
      <div className="auto-container">
        <header className="auto-page-head">
          <div className="auto-page-identity">
            <FactoryTile factory={factory} size={32} />
            <div>
              <h1 className="auto-page-title">Automations</h1>
            </div>
          </div>
        </header>

        {read === null ? (
          <div className="auto-skeleton" role="status" aria-busy="true">
            <span className="sr-only">Loading automations…</span>
            {[64, 48, 56].map((width) => (
              <div key={width} className="auto-skeleton-row">
                <span className="auto-skeleton-dot" />
                <span className="auto-skeleton-lines">
                  <span className="auto-skeleton-bar" style={{ width: `${width}%` }} />
                  <span className="auto-skeleton-bar auto-skeleton-short" />
                </span>
                <span className="auto-skeleton-switch" />
              </div>
            ))}
          </div>
        ) : (
          <div className="factory-notice" role="alert">
            <p>{read.kind === 'not-found' ? FACTORY_GONE : messageForFactoriesState(read)}</p>
            {read.kind === 'unavailable' && (
              <button type="button" className="button" onClick={() => void load()}>
                Try again
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function AutomationsWorkspace({
  factory,
  automationName,
  personId,
  workspace,
  initialVersion,
  slackApp,
  onChanged,
  onReload,
}: {
  factory: Factory;
  automationName: string | null;
  personId: string;
  workspace: MyWorkspace;
  initialVersion: FactoryVersion;
  slackApp: SlackApp | null;
  onChanged: () => Promise<void>;
  onReload: () => Promise<void>;
}) {
  const tabId = useId();
  const [localVersion, setLocalVersion] = useState<FactoryVersion>(initialVersion);
  const version = initialVersion.version > localVersion.version ? initialVersion : localVersion;
  const setVersion = setLocalVersion;
  const [tab, setTab] = useState<OverviewTab>('defined');
  const [creating, setCreating] = useState<CreateDraftState | null>(null);
  const [optimistic, setOptimistic] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const [toggling, setToggling] = useState<ReadonlySet<string>>(() => new Set());
  const [rowSaved, setRowSaved] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [addingTemplateId, setAddingTemplateId] = useState<string | null>(null);
  const [justAddedTemplates, setJustAddedTemplates] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const [banner, setBanner] = useState<FlashBanner | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const createCounter = useRef(0);
  const rowTimers = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const hasUnsavedDefinition = useHasUnsavedEdits(workspace.id, factory.id);

  // Refresh quietly on the overview when another save bumped `factory.latestVersion`.
  const listedVersion = factory.latestVersion;
  const currentVersionNumber = version.version;
  useEffect(() => {
    if (
      listedVersion <= currentVersionNumber ||
      automationName !== null ||
      creating !== null ||
      toggling.size > 0 ||
      addingTemplateId !== null
    ) {
      return;
    }
    let live = true;
    void factoriesService.loadFactory({ id: workspace.id }, factory.id).then((next) => {
      if (live && next.kind === 'found') setLocalVersion(next.version);
    });
    return () => {
      live = false;
    };
  }, [
    listedVersion,
    currentVersionNumber,
    workspace.id,
    factory.id,
    automationName,
    creating,
    toggling.size,
    addingTemplateId,
  ]);

  useEffect(() => {
    const timers = rowTimers.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const snapshot: FactoryAutomationsSnapshot = useMemo(
    () => readFactoryAutomations(version.files),
    [version.files],
  );

  const existingSlugs = useMemo(
    () => new Set(snapshot.automations.map((item) => item.name)),
    [snapshot.automations],
  );

  const effectiveEnabled = (record: AutomationRecord): boolean =>
    optimistic.get(record.name) ?? record.enabled;

  const activeCount = snapshot.automations.filter((item) => effectiveEnabled(item)).length;
  const pausedCount = snapshot.automations.length - activeCount;

  const markRowSaved = (name: string, savedVersion: number) => {
    const prior = rowTimers.current.get(name);
    if (prior) clearTimeout(prior);
    setRowSaved((current) => {
      const next = new Map(current);
      next.set(name, savedVersion);
      return next;
    });
    const timer = setTimeout(() => {
      setRowSaved((current) => {
        if (!current.has(name)) return current;
        const next = new Map(current);
        next.delete(name);
        return next;
      });
      rowTimers.current.delete(name);
    }, ROW_SAVED_MS);
    rowTimers.current.set(name, timer);
  };

  /** Optimistic enable/disable switch: updates immediately and saves a new factory version. */
  const handleToggle = async (record: AutomationRecord) => {
    if (toggling.has(record.name) || record.parseError) return;
    const nextEnabled = !effectiveEnabled(record);
    const toggled = toggleAutomationInFiles(version.files, record.name, nextEnabled);
    if (!toggled.ok) {
      const message =
        toggled.reason === 'invalid' && toggled.issues?.[0]
          ? `Couldn’t update ${record.name}: ${toggled.issues[0].message}`
          : `Couldn’t toggle ${record.name}. Open it to inspect its file.`;
      setBanner({
        tone: 'danger',
        message,
        actionLabel: 'Open automation',
        onAction: () => openHash(hashOfFactoryAutomation(factory.id, record.name)),
      });
      return;
    }

    setBanner(null);
    setOptimistic((current) => new Map(current).set(record.name, nextEnabled));
    setToggling((current) => new Set(current).add(record.name));

    const answer = await factoriesService.saveFactory({ id: workspace.id }, factory.id, {
      baseVersion: version.version,
      files: toggled.files,
    });

    setToggling((current) => {
      const next = new Set(current);
      next.delete(record.name);
      return next;
    });

    if (answer.kind === 'saved') {
      setVersion(answer.version);
      setOptimistic((current) => {
        const next = new Map(current);
        next.delete(record.name);
        return next;
      });
      markRowSaved(record.name, answer.version.version);
      setAnnouncement(
        `${record.name} ${nextEnabled ? 'enabled' : 'paused'} in version ${answer.version.version}.`,
      );
      void onChanged();
      return;
    }

    // Roll back the optimistic switch on any refusal.
    setOptimistic((current) => {
      const next = new Map(current);
      next.delete(record.name);
      return next;
    });

    if (answer.kind === 'version-moved') {
      setBanner({
        tone: 'warning',
        message: `Version ${answer.latestVersion} was saved elsewhere. Refreshed to the latest version — try toggling again.`,
      });
      await onReload();
      return;
    }

    if (answer.kind === 'invalid') {
      const first = answer.issues[0]?.message ?? 'The factory files have validation problems.';
      setBanner({
        tone: 'danger',
        message: `Couldn’t save: ${first}`,
        actionLabel: 'Open automation',
        onAction: () => openHash(hashOfFactoryAutomation(factory.id, record.name)),
      });
      return;
    }

    setBanner({
      tone: 'danger',
      message: messageForAutomationSave(answer),
    });
  };

  /** 1-click "Add" from a template card: saves into the factory so the person can review and enable it. */
  const handleAddTemplate = async (template: ReadyAutomationTemplate) => {
    if (addingTemplateId !== null) return;
    setAddingTemplateId(template.id);
    setBanner(null);

    const draft = draftFromReadyTemplate(template, existingSlugs, { enabled: false });
    const needsOrchestrator = snapshot.orchestrator === null;
    const applied = applyAutomationDraftToFiles(version.files, {
      originalName: null,
      draft,
      scaffoldOrchestrator: needsOrchestrator,
    });

    if (applied.issues.length > 0) {
      setAddingTemplateId(null);
      setBanner({
        tone: 'danger',
        message: `Couldn’t add ${template.title}: ${applied.issues[0]?.message ?? 'Fix existing factory issues first.'}`,
        actionLabel: 'Customize instead',
        onAction: () => openCustomizeTemplate(template),
      });
      return;
    }

    const answer = await factoriesService.saveFactory({ id: workspace.id }, factory.id, {
      baseVersion: version.version,
      files: applied.files,
    });
    setAddingTemplateId(null);

    if (answer.kind === 'saved') {
      setVersion(answer.version);
      setJustAddedTemplates((current) => new Map(current).set(template.id, draft.name));
      const suffix = applied.scaffoldedOrchestrator
        ? ' (along with a starter orchestrator agent)'
        : '';
      const message = `Added “${draft.name}” in version ${answer.version.version}${suffix}. Enable it whenever you’re ready.`;
      setAnnouncement(message);
      setBanner({
        tone: 'done',
        message,
        actionLabel: 'Open',
        onAction: () => openHash(hashOfFactoryAutomation(factory.id, draft.name)),
      });
      void onChanged();
      return;
    }

    if (answer.kind === 'version-moved') {
      setBanner({
        tone: 'warning',
        message: `Version ${answer.latestVersion} was saved elsewhere. Refreshed — try adding again.`,
      });
      await onReload();
      return;
    }

    if (answer.kind === 'invalid') {
      setBanner({
        tone: 'danger',
        message: `Couldn’t add template: ${answer.issues[0]?.message ?? 'The factory files have problems.'}`,
      });
      return;
    }

    setBanner({
      tone: 'danger',
      message: messageForAutomationSave(answer),
    });
  };

  const openNewBlank = () => {
    setBanner(null);
    setCreating({
      key: ++createCounter.current,
      draft: blankAutomationDraft(existingSlugs),
      templateTitle: null,
    });
  };

  const openCustomizeTemplate = (template: ReadyAutomationTemplate) => {
    setBanner(null);
    setCreating({
      key: ++createCounter.current,
      draft: draftFromReadyTemplate(template, existingSlugs, { enabled: false }),
      templateTitle: template.title,
    });
  };

  // Mode A: Creating a new automation (from scratch or seeded from a template).
  if (creating !== null && automationName === null) {
    return (
      <AutomationDetailEditor
        key={`create-${creating.key}`}
        workspaceId={workspace.id}
        factory={factory}
        version={version}
        snapshot={snapshot}
        personId={personId}
        mode="create"
        record={null}
        initialDraft={creating.draft}
        templateTitle={creating.templateTitle}
        onBack={() => setCreating(null)}
        onSaved={(nextVersion, savedName, { scaffoldedOrchestrator }) => {
          setVersion(nextVersion);
          setCreating(null);
          setTab('defined');
          const extra = scaffoldedOrchestrator ? ' and a starter orchestrator agent' : '';
          setBanner({
            tone: 'done',
            message: `Created “${savedName}”${extra} in version ${nextVersion.version}.`,
          });
          openHash(hashOfFactoryAutomation(factory.id, savedName));
          void onChanged();
        }}
        onDeleted={() => {}}
        onReload={onReload}
      />
    );
  }

  // Mode B: Inspecting / editing an automation named in `#/factories/<id>/automations/<name>`.
  if (automationName !== null) {
    const found = snapshot.automations.find((item) => item.name === automationName) ?? null;
    if (!found) {
      return (
        <div className="auto-page">
          <div className="auto-container">
            <div className="auto-missing">
              <span className="auto-missing-icon" aria-hidden="true">
                <Workflow size={20} />
              </span>
              <h1 className="auto-missing-title">Automation “{automationName}” isn’t here</h1>
              <p className="auto-missing-words">
                It may have been renamed or deleted from {factory.name}’s files.
              </p>
              <div className="auto-missing-actions">
                <a className="button" href={hashOfFactoryPage(factory.id, 'automations')}>
                  Back to automations
                </a>
                <button
                  type="button"
                  className="button primary"
                  onClick={() => {
                    openHash(hashOfFactoryPage(factory.id, 'automations'));
                    setCreating({
                      key: ++createCounter.current,
                      draft: {
                        ...blankAutomationDraft(existingSlugs),
                        name: automationName,
                      },
                      templateTitle: null,
                    });
                  }}
                >
                  <Plus size={14} aria-hidden="true" />
                  Create “{automationName}”
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <AutomationDetailEditor
        key={`edit-${found.name}-${version.version}`}
        workspaceId={workspace.id}
        factory={factory}
        version={version}
        snapshot={snapshot}
        personId={personId}
        mode="edit"
        record={found}
        initialDraft={editorDraftFromRecord(found)}
        onBack={() => openHash(hashOfFactoryPage(factory.id, 'automations'))}
        onSaved={(nextVersion, savedName, { scaffoldedOrchestrator, renamedFrom }) => {
          setVersion(nextVersion);
          if (renamedFrom !== null) {
            openHash(hashOfFactoryAutomation(factory.id, savedName));
          }
          if (scaffoldedOrchestrator) {
            setBanner({
              tone: 'done',
              message: `Saved “${savedName}” and created a starter orchestrator agent.`,
            });
          }
          void onChanged();
        }}
        onDeleted={(nextVersion, deletedName) => {
          setVersion(nextVersion);
          setBanner({
            tone: 'done',
            message: `Deleted “${deletedName}” in version ${nextVersion.version}.`,
          });
          openHash(hashOfFactoryPage(factory.id, 'automations'));
          void onChanged();
        }}
        onReload={onReload}
      />
    );
  }

  // Mode C: Automations Overview (Defined list + Slack entry point + Templates tab).
  return (
    <div className="auto-page">
      <div className="auto-container">
        <p className="sr-only" aria-live="polite">
          {announcement}
        </p>

        <header className="auto-page-head">
          <div className="auto-page-identity">
            <FactoryTile factory={factory} size={34} />
            <div className="auto-page-heading">
              <div className="auto-page-title-row">
                <h1 className="auto-page-title">Automations</h1>
                {snapshot.automations.length > 0 && (
                  <span className="auto-tally">
                    {activeCount > 0 && (
                      <span className="auto-tally-active">
                        <span className="auto-status-dot" aria-hidden="true" />
                        {activeCount} active
                      </span>
                    )}
                    {activeCount > 0 && pausedCount > 0 && (
                      <span className="auto-meta-dot" aria-hidden="true" />
                    )}
                    {pausedCount > 0 && <span>{pausedCount} paused</span>}
                  </span>
                )}
              </div>
              <p className="auto-page-subtitle">
                Event-driven workflows defined in <code>automations/</code> that dispatch{' '}
                {factory.name}’s agents automatically.
              </p>
            </div>
          </div>

          <div className="auto-page-actions">
            <a
              className="button auto-small-button"
              href={hashOfFactoryPage(factory.id, 'definition')}
            >
              <FileCode size={14} aria-hidden="true" />
              Factory definition
            </a>
            <button
              type="button"
              className="button primary auto-small-button"
              onClick={openNewBlank}
            >
              <Plus size={14} aria-hidden="true" />
              New automation
            </button>
          </div>
        </header>

        {hasUnsavedDefinition && (
          <div className="auto-inline-notice" role="status">
            <p>
              You have unsaved edits waiting in <strong>Factory definition</strong>. Changes saved
              here write over version {version.version}; finish or bring them in from Factory
              definition if you’re editing the same files.
            </p>
            <a
              className="auto-inline-notice-link"
              href={hashOfFactoryPage(factory.id, 'definition')}
            >
              Open definition
              <ArrowRight size={12} aria-hidden="true" />
            </a>
          </div>
        )}

        {banner && (
          <div className="auto-flash" data-tone={banner.tone} role="status">
            <span className="auto-flash-icon" aria-hidden="true">
              {banner.tone === 'done' ? <Check size={14} /> : <AlertTriangle size={14} />}
            </span>
            <p>{banner.message}</p>
            {banner.actionLabel && banner.onAction && (
              <button
                type="button"
                className="auto-flash-action"
                onClick={() => {
                  const action = banner.onAction;
                  setBanner(null);
                  action?.();
                }}
              >
                {banner.actionLabel}
                <ArrowRight size={12} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="auto-flash-close"
              aria-label="Dismiss"
              onClick={() => setBanner(null)}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="auto-tabs" role="tablist" aria-label="Automations views">
          <button
            type="button"
            role="tab"
            id={`${tabId}-defined`}
            aria-selected={tab === 'defined'}
            aria-controls={`${tabId}-panel`}
            className="auto-tab"
            onClick={() => setTab('defined')}
          >
            <Workflow size={14} aria-hidden="true" />
            <span>Automations</span>
            <span className="auto-tab-count">{snapshot.automations.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            id={`${tabId}-templates`}
            aria-selected={tab === 'templates'}
            aria-controls={`${tabId}-panel`}
            className="auto-tab"
            onClick={() => setTab('templates')}
          >
            <LayoutTemplate size={14} aria-hidden="true" />
            <span>Templates</span>
            <span className="auto-tab-count">{READY_AUTOMATION_TEMPLATES.length}</span>
          </button>
        </div>

        <div
          id={`${tabId}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabId}-${tab}`}
          className="auto-tabpanel"
        >
          {tab === 'defined' ? (
            <div className="auto-defined-stack">
              {snapshot.automations.length === 0 ? (
                <div className="auto-empty">
                  <div className="auto-empty-head">
                    <span className="auto-empty-tile" aria-hidden="true">
                      <Workflow size={20} />
                    </span>
                    <div className="auto-empty-copy">
                      <h2 className="auto-empty-title">No automations defined yet</h2>
                      <p className="auto-empty-words">
                        Start with a ready-made GitHub pull request template below, or write one
                        from scratch. Everything saves cleanly to{' '}
                        <code>automations/&lt;name&gt;/automation.md</code>.
                      </p>
                    </div>
                    <div className="auto-empty-actions">
                      <button
                        type="button"
                        className="button auto-small-button"
                        onClick={() => setTab('templates')}
                      >
                        Browse all templates
                      </button>
                      <button
                        type="button"
                        className="button primary auto-small-button"
                        onClick={openNewBlank}
                      >
                        <Plus size={13} aria-hidden="true" />
                        Create from scratch
                      </button>
                    </div>
                  </div>

                  <AutomationTemplatesGallery
                    compact
                    existingSlugs={existingSlugs}
                    addingId={addingTemplateId}
                    justAdded={justAddedTemplates}
                    onAdd={(template) => void handleAddTemplate(template)}
                    onCustomize={openCustomizeTemplate}
                    onOpenExisting={(slug) => openHash(hashOfFactoryAutomation(factory.id, slug))}
                  />
                </div>
              ) : (
                <ul className="auto-list" aria-label="Defined automations">
                  {snapshot.automations.map((record, index) => (
                    <li
                      key={record.name}
                      className="auto-list-item auto-stagger"
                      data-stagger={Math.min(index, 5)}
                    >
                      <AutomationRow
                        factoryId={factory.id}
                        record={record}
                        enabled={effectiveEnabled(record)}
                        toggling={toggling.has(record.name)}
                        savedVersion={rowSaved.get(record.name) ?? null}
                        onToggle={() => void handleToggle(record)}
                      />
                    </li>
                  ))}
                </ul>
              )}

              {slackApp && (
                <SlackEntryCard
                  factoryId={factory.id}
                  app={slackApp}
                  orchestrator={snapshot.orchestrator}
                />
              )}

              {snapshot.automations.length > 0 && (
                <div className="auto-browse-cta">
                  <div className="auto-browse-cta-text">
                    <LayoutTemplate size={15} aria-hidden="true" />
                    <span>
                      Want more workflows? Pick from {READY_AUTOMATION_TEMPLATES.length} ready-made
                      GitHub pull request templates.
                    </span>
                  </div>
                  <button
                    type="button"
                    className="auto-ghost-button"
                    onClick={() => setTab('templates')}
                  >
                    Explore templates
                    <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
              )}
            </div>
          ) : (
            <AutomationTemplatesGallery
              existingSlugs={existingSlugs}
              addingId={addingTemplateId}
              justAdded={justAddedTemplates}
              onAdd={(template) => void handleAddTemplate(template)}
              onCustomize={openCustomizeTemplate}
              onOpenExisting={(slug) => openHash(hashOfFactoryAutomation(factory.id, slug))}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** One defined automation row: clickable detail link beside a direct optimistic enable switch. */
function AutomationRow({
  factoryId,
  record,
  enabled,
  toggling,
  savedVersion,
  onToggle,
}: {
  factoryId: string;
  record: AutomationRecord;
  enabled: boolean;
  toggling: boolean;
  savedVersion: number | null;
  onToggle: () => void;
}) {
  const triggerSummary = summarizeTriggers(record.triggers);
  const preview = promptSummary(record.prompt);
  const hasIssues = record.issues.length > 0;
  const stateTone = hasIssues
    ? 'issue'
    : enabled
      ? record.hasLiveTrigger
        ? 'active'
        : 'idle'
      : 'paused';

  return (
    <div className="auto-row" data-state={stateTone}>
      <a className="auto-row-link" href={hashOfFactoryAutomation(factoryId, record.name)}>
        <span className="auto-row-indicator" data-state={stateTone} aria-hidden="true">
          {hasIssues ? <AlertTriangle size={13} /> : <span className="auto-status-dot" />}
        </span>

        <div className="auto-row-main">
          <div className="auto-row-title-line">
            <span className="auto-row-title">{humanizeAutomationName(record.name)}</span>
            <code className="auto-row-slug">{record.name}</code>
            {hasIssues && (
              <span className="auto-row-badge" data-tone="danger">
                {record.issues.length === 1 ? '1 issue' : `${record.issues.length} issues`}
              </span>
            )}
            {!hasIssues && enabled && !record.hasLiveTrigger && (
              <span className="auto-row-badge" data-tone="muted">
                Custom trigger
              </span>
            )}
          </div>

          {preview && <p className="auto-row-preview">{preview}</p>}

          <div className="auto-row-meta">
            <span className="auto-row-trigger">
              {triggerSummary.provider === 'github' && <ServiceMark service="github" size={12} />}
              {triggerSummary.eventLabels.length > 0
                ? `PR ${triggerSummary.eventLabels.join(', ')}`
                : triggerSummary.customSummary.length > 0
                  ? triggerSummary.customSummary.join(', ')
                  : 'No triggers'}
            </span>
            {triggerSummary.filterCount > 0 && (
              <>
                <span className="auto-meta-dot" aria-hidden="true" />
                <span className="auto-row-filter">
                  <Filter size={11} aria-hidden="true" />
                  {triggerSummary.filterCount === 1
                    ? '1 filter'
                    : `${triggerSummary.filterCount} filters`}
                </span>
              </>
            )}
            <span className="auto-meta-dot" aria-hidden="true" />
            <span className="auto-row-agent">
              <Bot size={12} aria-hidden="true" />
              {record.resolvedAgent ?? record.explicitAgent ?? 'No orchestrator'}
            </span>
          </div>
        </div>

        <ChevronRight className="auto-row-chevron" size={15} aria-hidden="true" />
      </a>

      <div className="auto-row-controls">
        {savedVersion !== null && (
          <span className="auto-row-saved" role="status">
            <Check className="auto-check-draw" size={11} aria-hidden="true" />v{savedVersion}
          </span>
        )}
        <span className="auto-row-state-word" data-state={enabled ? 'active' : 'paused'}>
          {enabled ? 'Active' : 'Paused'}
        </span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label={`${enabled ? 'Pause' : 'Enable'} ${record.name}`}
          className="auto-switch"
          disabled={toggling || record.parseError}
          title={
            record.parseError
              ? 'Open this automation to fix its file before toggling'
              : enabled
                ? 'Pause automation'
                : 'Enable automation'
          }
          onClick={onToggle}
        >
          <span className="auto-switch-thumb" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

/**
 * Live status strip for Slack @mentions, DMs, and thread replies — which route directly to the
 * factory's orchestrator today via Settings › Slack rather than an `automation.md` file.
 */
function SlackEntryCard({
  factoryId,
  app,
  orchestrator,
}: {
  factoryId: string;
  app: SlackApp;
  orchestrator: string | null;
}) {
  const connected = isInstalled(app) && app.state === 'installed';
  const needsReinstall = app.state === 'needs_reinstall';
  return (
    <section className="auto-slack-strip" aria-label="Slack conversational trigger">
      <div className="auto-slack-mark" aria-hidden="true">
        <ServiceMark service="slack" size={16} />
      </div>
      <div className="auto-slack-text">
        <div className="auto-slack-head">
          <span className="auto-slack-title">
            {connected ? `Slack · ${installedWhere(app)}` : 'Slack mentions & direct messages'}
          </span>
          <span
            className="auto-slack-chip"
            data-state={connected ? 'active' : needsReinstall ? 'warning' : 'idle'}
          >
            {connected ? 'Live' : needsReinstall ? 'Needs reinstall' : 'Not connected'}
          </span>
        </div>
        <p className="auto-slack-desc">
          {connected
            ? `Mentions, DMs, and thread replies start a run directly with ${orchestrator ? orchestrator : 'your orchestrator'} and answer in-thread.`
            : 'Connect a Slack app in Factory settings so teammates can trigger this factory via @mentions and DMs.'}
        </p>
      </div>
      <a className="auto-ghost-link" href={hashOfFactorySettings(factoryId, 'slack')}>
        {connected ? 'Configure' : 'Set up Slack'}
        <ArrowRight size={13} aria-hidden="true" />
      </a>
    </section>
  );
}
