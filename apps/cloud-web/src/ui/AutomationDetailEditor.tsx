import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  Copy,
  FileCode,
  Filter,
  Info,
  Plus,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import type { Factory, FactorySave, FactoryVersion } from '../domain/factories';
import {
  applyAutomationDraftToFiles,
  checkAutomationName,
  deleteAutomationFromFiles,
  draftTriggerCount,
  EMPTY_FILTER,
  filterPillsOf,
  gitHubPrEventSpec,
  humanizeAutomationName,
  isEditorDraftEqual,
  serializeAutomationDraft,
} from '../domain/factoryAutomations';
import type {
  AutomationEditorDraft,
  AutomationRecord,
  FactoryAutomationsSnapshot,
  GitHubPrEventId,
  TriggerFilterDraft,
} from '../domain/factoryAutomations';
import { messageForAutomationSave, savedWords } from '../domain/factoryMessages';
import { hashOfFactoryPage } from '../domain/factoryNav';
import { hashOfFactoryRuns } from '../domain/factoryPicker';
import { problemOf } from '../domain/factoryProblems';
import type { FactoryProblem } from '../domain/factoryProblems';
import { copyText } from '../services/clipboard';
import { factoriesService } from '../services/factories';
import { ServiceMark } from './serviceMarks';
import { TriggerEventsPicker } from './TriggerEventsPicker';
import { TriggerFilterBuilder } from './TriggerFilterBuilder';
import { useNow } from './usePoll';

const MOMENT_MS = 1800;
const COPIED_MS = 1600;

const PR_CONTEXT_FIELDS = [
  'repository',
  'number',
  'url',
  'title',
  'author',
  'draft',
  'base branch',
  'head branch',
  'head commit',
  'labels',
  'action',
] as const;

/**
 * Detail and structured editor view for one factory automation (`automations/<name>/automation.md`).
 *
 * Works for inspecting & editing an existing automation, creating one from scratch, or customizing
 * a template before its first save. Every edit updates the live `When -> Filter -> Run` schematic
 * and the generated `automation.md` preview in real time, and validates against `@consola/factory-spec`
 * before saving a new factory version.
 */
export function AutomationDetailEditor({
  workspaceId,
  factory,
  version,
  snapshot,
  personId,
  mode,
  record,
  initialDraft,
  templateTitle,
  onBack,
  onSaved,
  onDeleted,
  onReload,
}: {
  workspaceId: string;
  factory: Factory;
  version: FactoryVersion;
  snapshot: FactoryAutomationsSnapshot;
  personId: string;
  mode: 'edit' | 'create';
  /** The existing parsed automation when `mode === 'edit'`; null when creating. */
  record: AutomationRecord | null;
  initialDraft: AutomationEditorDraft;
  /** Optional template title when seeded from a template ("From template: PR code review"). */
  templateTitle?: string | null;
  onBack: () => void;
  onSaved: (
    nextVersion: FactoryVersion,
    savedName: string,
    info: { scaffoldedOrchestrator: boolean; renamedFrom: string | null },
  ) => void;
  onDeleted: (nextVersion: FactoryVersion, deletedName: string) => void;
  onReload: () => Promise<void>;
}) {
  const id = useId();
  const [draft, setDraft] = useState<AutomationEditorDraft>(initialDraft);
  const [baseline, setBaseline] = useState<AutomationEditorDraft>(initialDraft);
  const [scaffoldOrchestrator, setScaffoldOrchestrator] = useState(
    () => snapshot.orchestrator === null,
  );
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [rolled, setRolled] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [apiIssues, setApiIssues] = useState<FactoryProblem[] | null>(null);
  const [movedVersion, setMovedVersion] = useState<number | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [filterResetKey, setFilterResetKey] = useState(0);
  const [showFilePreview, setShowFilePreview] = useState(false);
  const [showContextHint, setShowContextHint] = useState(false);
  const [copied, setCopied] = useState(false);
  const [liveStatus, setLiveStatus] = useState('');
  const ruleCounter = useRef(initialDraft.rules.length + 1);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const now = useNow(30_000);

  const originalName = mode === 'edit' ? (record?.name ?? baseline.name) : null;
  const existingNames = useMemo(
    () => new Set(snapshot.automations.map((item) => item.name)),
    [snapshot.automations],
  );

  const dirty = mode === 'create' || !isEditorDraftEqual(baseline, draft);
  const nameCheck = useMemo(
    () => checkAutomationName(draft.name, originalName, existingNames),
    [draft.name, originalName, existingNames],
  );
  const triggerCount = draftTriggerCount(draft);
  const needsOrchestrator = draft.agent === null && snapshot.orchestrator === null;

  const previewResult = useMemo(() => {
    if (!nameCheck.ok || triggerCount === 0) return null;
    return applyAutomationDraftToFiles(version.files, {
      originalName,
      draft,
      scaffoldOrchestrator: needsOrchestrator && scaffoldOrchestrator,
    });
  }, [
    version.files,
    originalName,
    draft,
    nameCheck.ok,
    triggerCount,
    needsOrchestrator,
    scaffoldOrchestrator,
  ]);

  const generatedMarkdown = useMemo(() => serializeAutomationDraft(draft), [draft]);
  const validationIssues = apiIssues ?? previewResult?.issues ?? [];
  const hasBlockingError =
    !nameCheck.ok || triggerCount === 0 || validationIssues.length > 0 || movedVersion !== null;
  const canSave = dirty && !hasBlockingError && saving !== 'saving' && !deleting;

  useEffect(() => () => clearTimeout(copiedTimer.current), []);

  useEffect(() => {
    if (saving !== 'saved') return;
    const timer = window.setTimeout(() => setSaving('idle'), MOMENT_MS);
    return () => window.clearTimeout(timer);
  }, [saving]);

  const updateDraft = (updater: (current: AutomationEditorDraft) => AutomationEditorDraft) => {
    setDraft(updater);
    setApiIssues(null);
    setSaveError(null);
    setConfirmLeave(false);
  };

  const handleSave = async () => {
    if (!canSave || !previewResult) return;
    setSaving('saving');
    setSaveError(null);
    setApiIssues(null);
    const answer: FactorySave = await factoriesService.saveFactory(
      { id: workspaceId },
      factory.id,
      {
        baseVersion: version.version,
        files: previewResult.files,
      },
    );
    switch (answer.kind) {
      case 'saved': {
        const renamedFrom =
          originalName !== null && originalName !== draft.name ? originalName : null;
        setBaseline(draft);
        setRolled(true);
        setSaving('saved');
        setMovedVersion(null);
        setLiveStatus(`Saved ${draft.name} in version ${answer.version.version}.`);
        onSaved(answer.version, draft.name, {
          scaffoldedOrchestrator: previewResult.scaffoldedOrchestrator,
          renamedFrom,
        });
        return;
      }
      case 'invalid':
        setApiIssues(answer.issues.map(problemOf));
        setSaving('idle');
        setLiveStatus('Could not save: fix the problems shown below.');
        return;
      case 'version-moved':
        setMovedVersion(answer.latestVersion);
        setSaving('idle');
        return;
      default:
        setSaveError(messageForAutomationSave(answer));
        setSaving('idle');
    }
  };

  const onSaveShortcut = useEffectEvent(() => {
    void handleSave();
  });

  // ⌘S / Ctrl+S saves from anywhere inside the editor.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        onSaveShortcut();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleDelete = async () => {
    if (!originalName || deleting) return;
    setDeleting(true);
    setSaveError(null);
    const result = deleteAutomationFromFiles(version.files, originalName);
    const answer = await factoriesService.saveFactory({ id: workspaceId }, factory.id, {
      baseVersion: version.version,
      files: result.files,
    });
    setDeleting(false);
    switch (answer.kind) {
      case 'saved':
        onDeleted(answer.version, originalName);
        return;
      case 'version-moved':
        setMovedVersion(answer.latestVersion);
        setConfirmDelete(false);
        return;
      case 'invalid':
        setApiIssues(answer.issues.map(problemOf));
        setConfirmDelete(false);
        return;
      default:
        setSaveError(messageForAutomationSave(answer));
        setConfirmDelete(false);
    }
  };

  const handleBackClick = () => {
    if (dirty && saving !== 'saved') {
      setConfirmLeave(true);
      return;
    }
    onBack();
  };

  const toggleEvent = (ruleId: string, eventId: GitHubPrEventId) => {
    updateDraft((current) => ({
      ...current,
      rules: current.rules.map((rule) => {
        if (rule.id !== ruleId) return rule;
        const has = rule.events.includes(eventId);
        const events = has
          ? rule.events.filter((item) => item !== eventId)
          : [...rule.events, eventId];
        return { ...rule, events };
      }),
    }));
  };

  const setRuleEvents = (ruleId: string, events: readonly GitHubPrEventId[]) => {
    updateDraft((current) => ({
      ...current,
      rules: current.rules.map((rule) => (rule.id === ruleId ? { ...rule, events } : rule)),
    }));
  };

  const updateRuleFilter = (
    ruleId: string,
    updater: (filter: TriggerFilterDraft) => TriggerFilterDraft,
  ) => {
    updateDraft((current) => ({
      ...current,
      rules: current.rules.map((rule) =>
        rule.id === ruleId ? { ...rule, filter: updater(rule.filter) } : rule,
      ),
    }));
  };

  const addTriggerRule = () => {
    const nextId = `rule-${ruleCounter.current++}`;
    updateDraft((current) => ({
      ...current,
      rules: [...current.rules, { id: nextId, events: [], filter: EMPTY_FILTER }],
    }));
  };

  const removeTriggerRule = (ruleId: string) => {
    updateDraft((current) => ({
      ...current,
      rules: current.rules.filter((rule) => rule.id !== ruleId),
    }));
  };

  const removeCustomTrigger = (customId: string) => {
    updateDraft((current) => ({
      ...current,
      customTriggers: current.customTriggers.filter((item) => item.id !== customId),
    }));
  };

  const handleCopyFile = async () => {
    const ok = await copyText(generatedMarkdown);
    if (!ok) return;
    setCopied(true);
    clearTimeout(copiedTimer.current);
    copiedTimer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };

  const resolvedAgentName =
    draft.agent ?? snapshot.orchestrator ?? (scaffoldOrchestrator ? 'orchestrator' : null);
  const selectedAgent = snapshot.agents.find((agent) => agent.name === resolvedAgentName) ?? null;
  const savedStamp = savedWords(version, new Date(now), personId);

  const allSelectedEvents = useMemo(() => {
    const labels: string[] = [];
    for (const rule of draft.rules) {
      for (const event of rule.events) {
        const label = gitHubPrEventSpec(event)?.shortLabel ?? event;
        if (!labels.includes(label)) labels.push(label);
      }
    }
    return labels;
  }, [draft.rules]);

  const allFilterPills = useMemo(() => {
    const pills: string[] = [];
    for (const rule of draft.rules) {
      for (const pill of filterPillsOf(rule.filter)) {
        if (!pills.includes(pill)) pills.push(pill);
      }
    }
    return pills;
  }, [draft.rules]);

  const hasLiveGitHubEvent = allSelectedEvents.length > 0;

  return (
    <div className="auto-editor-shell">
      <div className="auto-editor-bar">
        <div className="auto-editor-bar-left">
          <button type="button" className="auto-back-button" onClick={handleBackClick}>
            <ArrowLeft size={14} aria-hidden="true" />
            Automations
          </button>
          <span className="auto-bar-sep" aria-hidden="true" />
          <code className="auto-bar-path" title={`automations/${draft.name || '…'}/automation.md`}>
            automations/{draft.name || '…'}/automation.md
          </code>
          <span className="auto-bar-version">
            Version{' '}
            <span
              key={version.version}
              className="auto-version-number"
              data-rolled={rolled ? '' : undefined}
            >
              {version.version}
            </span>
            {savedStamp && <span className="auto-bar-saved">, {savedStamp}</span>}
          </span>
        </div>

        <div className="auto-editor-bar-actions">
          {mode === 'edit' && (
            <a className="auto-ghost-link" href={hashOfFactoryRuns(factory.id)}>
              <Zap size={13} aria-hidden="true" />
              Runs
            </a>
          )}
          <a className="auto-ghost-link" href={hashOfFactoryPage(factory.id, 'definition')}>
            <FileCode size={13} aria-hidden="true" />
            Factory definition
          </a>
          {mode === 'edit' && dirty && saving !== 'saving' && (
            <button
              type="button"
              className="button auto-small-button"
              onClick={() => {
                setDraft(baseline);
                setFilterResetKey((count) => count + 1);
                setApiIssues(null);
                setSaveError(null);
                setConfirmLeave(false);
              }}
            >
              Discard
            </button>
          )}
          <button
            type="button"
            className="button primary auto-small-button auto-save-button"
            data-state={saving}
            disabled={!canSave}
            onClick={() => void handleSave()}
          >
            {saving === 'saved' ? (
              <>
                <Check className="auto-check-draw" size={14} aria-hidden="true" />
                Saved
              </>
            ) : saving === 'saving' ? (
              'Saving…'
            ) : mode === 'create' ? (
              'Create automation'
            ) : (
              'Save changes'
            )}
          </button>
        </div>
      </div>

      <p className="sr-only" aria-live="polite">
        {liveStatus}
      </p>

      {confirmLeave && (
        <div className="auto-strip" role="alert">
          <p>You have unsaved changes to this automation.</p>
          <div className="auto-strip-actions">
            <button
              type="button"
              className="button auto-small-button"
              onClick={() => setConfirmLeave(false)}
            >
              Keep editing
            </button>
            <button
              type="button"
              className="button auto-small-button auto-danger-button"
              onClick={onBack}
            >
              Discard &amp; leave
            </button>
          </div>
        </div>
      )}

      {movedVersion !== null && (
        <div className="auto-strip" data-tone="warning" role="alert">
          <p>
            Version {movedVersion} was saved while you were editing. Reload the latest version
            before saving so nothing is overwritten.
          </p>
          <div className="auto-strip-actions">
            <button
              type="button"
              className="button primary auto-small-button"
              onClick={() => {
                setMovedVersion(null);
                void onReload();
              }}
            >
              Reload version {movedVersion}
            </button>
          </div>
        </div>
      )}

      {saveError && (
        <div className="auto-strip" data-tone="danger" role="alert">
          <p>{saveError}</p>
        </div>
      )}

      {record?.parseError && (
        <div className="auto-strip" data-tone="warning" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <p>
            This file’s YAML frontmatter couldn’t be read cleanly. Saving here replaces it with
            valid frontmatter, or you can inspect the raw file in Factory definition.
          </p>
        </div>
      )}

      <div className="auto-editor-scroll">
        <div className="auto-editor-body">
          <header className="auto-editor-head">
            <div className="auto-editor-title-row">
              <div>
                {templateTitle && (
                  <p className="auto-template-origin">
                    <Sparkles size={12} aria-hidden="true" />
                    Starting from template · {templateTitle}
                  </p>
                )}
                <h1 className="auto-editor-title">
                  {draft.name ? humanizeAutomationName(draft.name) : 'Untitled automation'}
                </h1>
              </div>

              <div className="auto-status-toggle-wrap">
                <span
                  className="auto-status-badge"
                  data-state={draft.enabled ? 'active' : 'paused'}
                >
                  <span className="auto-status-dot" aria-hidden="true" />
                  {draft.enabled ? 'Active' : 'Paused'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draft.enabled}
                  aria-label={draft.enabled ? 'Pause automation' : 'Enable automation'}
                  className="auto-switch"
                  onClick={() =>
                    updateDraft((current) => ({ ...current, enabled: !current.enabled }))
                  }
                >
                  <span className="auto-switch-thumb" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Live schematic: When -> Filter -> Run, updated on every change. */}
            <section
              className="auto-schematic"
              data-state={draft.enabled && hasLiveGitHubEvent ? 'live' : 'paused'}
              aria-label="Automation flow summary"
            >
              <div className="auto-schematic-node">
                <span className="auto-schematic-label">When</span>
                <div className="auto-schematic-value">
                  {hasLiveGitHubEvent ? (
                    <>
                      <ServiceMark service="github" size={13} />
                      <span>PR {allSelectedEvents.join(', ')}</span>
                    </>
                  ) : draft.customTriggers.length > 0 ? (
                    <span>
                      {draft.customTriggers
                        .map((item) => `${item.provider}: ${item.event}`)
                        .join(', ')}
                    </span>
                  ) : (
                    <span className="auto-schematic-muted">Pick a trigger event</span>
                  )}
                </div>
              </div>

              <span className="auto-schematic-arrow" aria-hidden="true">
                <ArrowRight size={13} />
              </span>

              <div className="auto-schematic-node">
                <span className="auto-schematic-label">Filter</span>
                <div className="auto-schematic-value">
                  <Filter size={12} aria-hidden="true" />
                  <span>
                    {allFilterPills.length > 0 ? allFilterPills.join(' · ') : 'Skip bots (default)'}
                  </span>
                </div>
              </div>

              <span className="auto-schematic-arrow" aria-hidden="true">
                <ArrowRight size={13} />
              </span>

              <div className="auto-schematic-node">
                <span className="auto-schematic-label">Run</span>
                <div className="auto-schematic-value">
                  <Bot size={13} aria-hidden="true" />
                  <span className="auto-schematic-agent">
                    {resolvedAgentName ?? 'No orchestrator yet'}
                  </span>
                </div>
              </div>
            </section>
          </header>

          {/* Section 1: Identity & target agent */}
          <section className="auto-form-section" aria-labelledby={`${id}-identity`}>
            <div className="auto-form-section-head">
              <h2 id={`${id}-identity`} className="auto-form-section-title">
                Identity &amp; target agent
              </h2>
              <p className="auto-form-section-hint">
                The folder name identifies this automation in your factory files and run history.
              </p>
            </div>

            <div className="auto-form-grid">
              <div className="field">
                <label className="label" htmlFor={`${id}-name`}>
                  Automation name
                </label>
                <div className="auto-slug-field" data-invalid={!nameCheck.ok || undefined}>
                  <span className="auto-slug-affix" aria-hidden="true">
                    automations/
                  </span>
                  <input
                    id={`${id}-name`}
                    type="text"
                    className="auto-slug-input"
                    value={draft.name}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="review-pull-requests"
                    aria-invalid={!nameCheck.ok || undefined}
                    aria-describedby={`${id}-name-note`}
                    onChange={(event) =>
                      updateDraft((current) => ({ ...current, name: event.target.value }))
                    }
                  />
                  <span className="auto-slug-affix auto-slug-suffix" aria-hidden="true">
                    /automation.md
                  </span>
                </div>
                <p id={`${id}-name-note`} className={!nameCheck.ok ? 'error' : 'hint'}>
                  {!nameCheck.ok
                    ? nameCheck.message
                    : 'Lowercase letters, numbers, and dashes. Changing this renames its folder.'}
                </p>
              </div>

              <div className="field">
                <label className="label" htmlFor={`${id}-agent`}>
                  Target agent
                </label>
                <select
                  id={`${id}-agent`}
                  className="input select"
                  value={draft.agent ?? ''}
                  onChange={(event) => {
                    const value = event.target.value;
                    updateDraft((current) => ({
                      ...current,
                      agent: value === '' ? null : value,
                    }));
                  }}
                >
                  <option value="">
                    {snapshot.orchestrator
                      ? `Default · ${snapshot.orchestrator} (orchestrator)`
                      : 'Default · orchestrator (none in factory yet)'}
                  </option>
                  {snapshot.agents.map((agent) => (
                    <option key={agent.name} value={agent.name}>
                      {agent.name}
                      {agent.agentType === 'ORCHESTRATOR' ? ' (orchestrator)' : ''}
                      {agent.hasIssues ? ' — has issues' : ''}
                    </option>
                  ))}
                  {draft.agent !== null &&
                    !snapshot.agents.some((agent) => agent.name === draft.agent) && (
                      <option value={draft.agent}>{draft.agent} (missing from factory)</option>
                    )}
                </select>
                {selectedAgent ? (
                  <p className="hint">
                    {selectedAgent.description ||
                      'Takes the first turn when this automation fires.'}
                    {(selectedAgent.harness || selectedAgent.model) && (
                      <>
                        {' '}
                        ·{' '}
                        <code>
                          {[selectedAgent.harness, selectedAgent.model].filter(Boolean).join(' / ')}
                        </code>
                      </>
                    )}
                  </p>
                ) : (
                  <p className="hint">
                    Every automation hands its event to an agent in <code>agents/</code>.
                  </p>
                )}
              </div>
            </div>

            {needsOrchestrator && (
              <div className="auto-orchestrator-banner">
                <label className="auto-checkbox-row">
                  <input
                    type="checkbox"
                    checked={scaffoldOrchestrator}
                    onChange={(event) => setScaffoldOrchestrator(event.target.checked)}
                  />
                  <span>
                    <strong>Create a starter orchestrator agent on save</strong> — this factory has
                    no orchestrator yet, so saving will add{' '}
                    <code>agents/orchestrator/agent.md</code> to take these events.
                  </span>
                </label>
              </div>
            )}
          </section>

          {/* Section 2: Triggers & filters */}
          <section className="auto-form-section" aria-labelledby={`${id}-triggers`}>
            <div className="auto-form-section-head">
              <div className="auto-form-section-title-row">
                <h2 id={`${id}-triggers`} className="auto-form-section-title">
                  Triggers
                </h2>
              </div>
              <p className="auto-form-section-hint">
                Choose which GitHub pull request events start this automation, and narrow them with
                optional filters.
              </p>
            </div>

            <div className="auto-rules-stack">
              {draft.rules.map((rule, ruleIndex) => (
                <div key={rule.id} className="auto-rule-block">
                  {draft.rules.length > 1 && (
                    <div className="auto-rule-head">
                      <span className="auto-rule-index">Trigger rule {ruleIndex + 1}</span>
                      <button
                        type="button"
                        className="auto-ghost-button auto-ghost-danger"
                        onClick={() => removeTriggerRule(rule.id)}
                      >
                        <Trash2 size={12} aria-hidden="true" />
                        Remove rule
                      </button>
                    </div>
                  )}

                  <TriggerEventsPicker
                    events={rule.events}
                    onToggle={(eventId) => toggleEvent(rule.id, eventId)}
                    onSetEvents={(events) => setRuleEvents(rule.id, events)}
                  />

                  <TriggerFilterBuilder
                    key={`${rule.id}:${filterResetKey}`}
                    filter={rule.filter}
                    repositories={snapshot.repositories}
                    onChange={(updater) => updateRuleFilter(rule.id, updater)}
                  />
                </div>
              ))}
            </div>

            {draft.customTriggers.length > 0 && (
              <div className="auto-custom-triggers">
                <p className="auto-custom-triggers-label">
                  Other triggers in this file (preserved on save, don’t fire automatically yet)
                </p>
                <ul className="auto-custom-triggers-list">
                  {draft.customTriggers.map((custom) => (
                    <li key={custom.id} className="auto-custom-trigger-row">
                      <code>
                        {custom.provider}: {custom.event}
                      </code>
                      <button
                        type="button"
                        className="auto-ghost-button auto-ghost-danger"
                        onClick={() => removeCustomTrigger(custom.id)}
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="auto-rule-add-row">
              <button type="button" className="auto-ghost-button" onClick={addTriggerRule}>
                <Plus size={13} aria-hidden="true" />
                Add trigger rule with separate filters
              </button>
              {triggerCount === 0 && (
                <p className="error" role="alert">
                  Select at least one trigger event to save.
                </p>
              )}
            </div>
          </section>

          {/* Section 3: Starting prompt */}
          <section className="auto-form-section" aria-labelledby={`${id}-prompt`}>
            <div className="auto-form-section-head">
              <div className="auto-form-section-title-row">
                <h2 id={`${id}-prompt`} className="auto-form-section-title">
                  Starting prompt
                </h2>
                <button
                  type="button"
                  className="auto-ghost-button"
                  aria-expanded={showContextHint}
                  onClick={() => setShowContextHint((open) => !open)}
                >
                  <Info size={13} aria-hidden="true" />
                  Event context Consola passes
                </button>
              </div>
              <p className="auto-form-section-hint">
                Markdown instructions handed to the target agent when the automation fires.
              </p>
            </div>

            <div className="auto-accordion" data-open={showContextHint || undefined}>
              <div className="auto-accordion-inner">
                <div className="auto-context-hint">
                  <p>
                    Consola automatically checks out the pull request’s head commit and appends the
                    event’s metadata as fenced data after your prompt:
                  </p>
                  <div className="auto-context-fields">
                    {PR_CONTEXT_FIELDS.map((field) => (
                      <code key={field}>{field}</code>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="field">
              <label className="sr-only" htmlFor={`${id}-prompt-input`}>
                Starting prompt
              </label>
              <textarea
                id={`${id}-prompt-input`}
                className="auto-prompt-textarea"
                rows={9}
                value={draft.prompt}
                placeholder="Tell the agent what to inspect, which skills or conventions to follow, and what to post or report when it finishes…"
                onChange={(event) =>
                  updateDraft((current) => ({ ...current, prompt: event.target.value }))
                }
              />
            </div>
          </section>

          {/* Live validation problems (if any) */}
          {validationIssues.length > 0 && (
            <section className="auto-issues-box" role="alert" aria-label="Validation problems">
              <div className="auto-issues-head">
                <AlertTriangle size={14} aria-hidden="true" />
                <span>
                  {validationIssues.length === 1
                    ? '1 problem must be fixed before saving'
                    : `${validationIssues.length} problems must be fixed before saving`}
                </span>
              </div>
              <ul className="auto-issues-list">
                {validationIssues.map((issue) => (
                  <li key={`${issue.file ?? 'file'}:${issue.line ?? '0'}:${issue.message}`}>
                    {issue.file && <code>{issue.file}</code>}
                    <span>{issue.message}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Section 4: Generated file preview (progressive disclosure) */}
          <section className="auto-form-section auto-preview-section">
            <div className="auto-preview-head">
              <button
                type="button"
                className="auto-preview-toggle"
                aria-expanded={showFilePreview}
                onClick={() => setShowFilePreview((open) => !open)}
              >
                <FileCode size={13} aria-hidden="true" />
                <span>Preview generated automation.md</span>
                <ChevronDown
                  size={13}
                  aria-hidden="true"
                  className="auto-chevron"
                  data-open={showFilePreview || undefined}
                />
              </button>
              {showFilePreview && (
                <button
                  type="button"
                  className="auto-ghost-button"
                  onClick={() => void handleCopyFile()}
                >
                  {copied ? (
                    <>
                      <Check size={13} aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy size={13} aria-hidden="true" />
                      Copy file
                    </>
                  )}
                </button>
              )}
            </div>

            <div className="auto-accordion" data-open={showFilePreview || undefined}>
              <div className="auto-accordion-inner">
                <pre className="auto-file-preview">
                  <code>{generatedMarkdown}</code>
                </pre>
              </div>
            </div>
          </section>

          {/* Section 5: Delete automation (in-place confirm, matching Settings) */}
          {mode === 'edit' && originalName && (
            <section className="auto-form-section">
              {!confirmDelete ? (
                <div className="auto-danger-row">
                  <div>
                    <h2 className="auto-form-section-title">Delete automation</h2>
                    <p className="auto-form-section-hint">
                      Removes <code>automations/{originalName}/automation.md</code> in the next
                      factory version. Past runs remain in Runs.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="button auto-small-button auto-danger-outline"
                    disabled={saving === 'saving' || deleting}
                    onClick={() => setConfirmDelete(true)}
                  >
                    <Trash2 size={13} aria-hidden="true" />
                    Delete automation
                  </button>
                </div>
              ) : (
                <fieldset
                  className="factory-confirm"
                  onKeyDown={(event) => {
                    if (event.key !== 'Escape') return;
                    event.preventDefault();
                    if (!deleting) setConfirmDelete(false);
                  }}
                >
                  <legend className="sr-only">Delete {originalName}?</legend>
                  <p>
                    Delete <strong>{originalName}</strong>? This saves a new version of{' '}
                    {factory.name} without <code>automations/{originalName}/automation.md</code>.
                  </p>
                  <div className="actions">
                    <button
                      type="button"
                      className="button auto-small-button"
                      disabled={deleting}
                      onClick={() => setConfirmDelete(false)}
                    >
                      Keep
                    </button>
                    <button
                      type="button"
                      className="button auto-small-button auto-danger-button"
                      disabled={deleting}
                      onClick={() => void handleDelete()}
                    >
                      {deleting ? 'Deleting…' : 'Delete automation'}
                    </button>
                  </div>
                </fieldset>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
