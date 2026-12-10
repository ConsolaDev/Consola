import { ArrowRight, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { afterQuietRead, refreshesOnShow } from '../domain/connections';
import type { ConnectionsState, GitHubReturn } from '../domain/connections';
import { gitHubStatus } from '../domain/connectionsCatalogue';
import { checkNewFactory } from '../domain/factories';
import type { Factory, TemplatesAnswer } from '../domain/factories';
import { messagesForFactoryChange } from '../domain/factoryMessages';
import { hashOfFactoryPage } from '../domain/factoryNav';
import {
  canContinue,
  createRefusalStep,
  creationAfter,
  defaultOriginOf,
  factoryOf,
  filesFor,
  IDLE,
  mayCreate,
  mayRetry,
  newOnboardingDraft,
  readiness,
  saveOf,
  SCRATCH,
  startsSession,
  STEP_PHASE,
  stepsFor,
  viewOf,
  withAlias,
  withHarness,
  withName,
  withOrigin,
  withRepositories,
  withTeam,
  withTeams,
} from '../domain/factoryOnboarding';
import type {
  CreateRefusal,
  Creation,
  CreationEvent,
  OnboardingDraft,
  Origin,
  StepId,
} from '../domain/factoryOnboarding';
import {
  ACTION_WORDS,
  continueRefusalWords,
  createRefusalWords,
  DESCRIBED_WORDS,
  fillRefusalWords,
  HIDE_PRIMER,
  HOW_FACTORIES_WORK,
  INTRO_SLIDES,
  PROGRESS_LABEL,
  progressWords,
} from '../domain/factoryOnboardingMessages';
import {
  backStep,
  goalIdOf,
  goalOptions,
  keyStateOf,
  keyUsable,
  likelyHandle,
  nextStep,
  progressOf,
  shownGoal,
  shownName,
} from '../domain/factoryOnboardingView';
import { hashOfSection } from '../domain/sections';
import { isInstalled } from '../domain/slack';
import type { SlackAppAnswer } from '../domain/slack';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { currentHash } from '../services/address';
import { loadConnections } from '../services/api';
import { factoriesService } from '../services/factories';
import { modelKeysService } from '../services/modelKeys';
import { saveGitHubReturnIntent } from '../services/onboardingStore';
import type { OnboardingDraftSnapshot } from '../services/onboardingStore';
import { onPageVisibilityChange } from '../services/pageVisibility';
import { slackService } from '../services/slack';
import { GitHubStep, SlackStep } from './FactoryOnboardingConnections';
import { ModelStep } from './FactoryOnboardingModel';
import type { KeysRead, PendingKeyHandle } from './FactoryOnboardingModel';
import { FactoryOnboardingPreview } from './FactoryOnboardingPreview';
import { ReadyStep } from './FactoryOnboardingReady';
import { DetailsStep, GoalStep, IntroStep } from './FactoryOnboardingSteps';
import './FactoryOnboarding.css';

export type OnboardingMode = 'dialog' | 'workspace-onboarding';

/** Restored draft/step and GitHub callback outcome when returning from same-tab GitHub OAuth. */
export type OnboardingResume = {
  snapshot: OnboardingDraftSnapshot;
  gitHubReturn: GitHubReturn | null;
};

/**
 * What the onboarding reads besides the person's answers: the templates, the workspace's
 * connections, its model keys, and, once the factory is made, its Slack app. Connections and the
 * Slack app are read again, quietly, as the page comes back into view, since the person finishes
 * GitHub and Slack in their own tabs.
 */
function useReads(
  workspaceId: string,
  factoryId: string | null,
  onTemplatesLoaded: (answer: TemplatesAnswer) => void,
) {
  const [templates, setTemplates] = useState<TemplatesAnswer | null>(null);
  const [connections, setConnections] = useState<ConnectionsState | null>(null);
  const [keys, setKeys] = useState<KeysRead | null>(null);
  const [slackApp, setSlackApp] = useState<SlackAppAnswer | null>(null);
  const connectionsAsked = useRef(0);
  const connectionsReadAt = useRef<number | null>(null);

  const loadTemplates = useCallback(async () => {
    const answer = await factoriesService.loadTemplates({ id: workspaceId });
    setTemplates(answer);
    onTemplatesLoaded(answer);
  }, [workspaceId, onTemplatesLoaded]);

  const readConnections = useCallback(
    async (quiet: boolean) => {
      const asked = ++connectionsAsked.current;
      connectionsReadAt.current = Date.now();
      const read = await loadConnections({ id: workspaceId });
      if (asked !== connectionsAsked.current) return;
      setConnections((shown) => (quiet ? afterQuietRead(shown, read) : read));
    },
    [workspaceId],
  );

  const loadKeys = useCallback(async () => {
    const read = await modelKeysService.load({ id: workspaceId });
    setKeys((shown) => (read.kind === 'unavailable' && shown?.kind === 'loaded' ? shown : read));
  }, [workspaceId]);

  const loadSlackApp = useCallback(async () => {
    if (factoryId === null) return;
    const read = await slackService.loadApp({ id: workspaceId }, factoryId);
    setSlackApp((shown) => (read.kind === 'unavailable' && shown?.kind === 'found' ? shown : read));
  }, [workspaceId, factoryId]);

  useEffect(() => {
    void loadTemplates();
    void readConnections(false);
    void loadKeys();
  }, [loadTemplates, readConnections, loadKeys]);

  useEffect(() => {
    void loadSlackApp();
  }, [loadSlackApp]);

  useEffect(
    () =>
      onPageVisibilityChange((visible) => {
        if (!visible) return;
        if (refreshesOnShow(connectionsReadAt.current, Date.now())) void readConnections(true);
        void loadSlackApp();
        void loadKeys();
      }),
    [readConnections, loadSlackApp, loadKeys],
  );

  return {
    templates,
    connections,
    keys,
    slackApp,
    loadTemplates,
    refreshConnections: useCallback(() => readConnections(false), [readConnections]),
    loadKeys,
    loadSlackApp,
  };
}

/**
 * Whether the step's body has more below what shows, so the action row draws a hairline over
 * what scrolls under it. Measured as the body scrolls and as it or its content changes size.
 */
function useScrolledUnder(scroller: RefObject<HTMLElement | null>, step: StepId): boolean {
  const [under, setUnder] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each step's body is a new element, measured afresh.
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    // Only content counts: the body's own padding below it may sit under the row unremarked.
    const measure = () => {
      const padding = Number.parseFloat(getComputedStyle(element).paddingBottom) || 0;
      setUnder(element.scrollTop + element.clientHeight < element.scrollHeight - padding - 1);
    };
    measure();
    element.addEventListener('scroll', measure, { passive: true });
    const sizes = new ResizeObserver(measure);
    sizes.observe(element);
    if (element.firstElementChild) sizes.observe(element.firstElementChild);
    return () => {
      element.removeEventListener('scroll', measure);
      sizes.disconnect();
    };
  }, [scroller, step]);
  return under;
}

/**
 * Making the factory, one event at a time through the domain's machine, with the state kept in a
 * ref too, so an answer that lands after a re-render reads where the making stands now.
 */
function useCreation(): {
  creation: Creation;
  dispatch: (event: CreationEvent) => Creation;
  now: () => Creation;
} {
  const [creation, setCreation] = useState<Creation>(IDLE);
  const current = useRef<Creation>(IDLE);
  const dispatch = useCallback((event: CreationEvent) => {
    const next = creationAfter(current.current, event);
    current.current = next;
    setCreation(next);
    return next;
  }, []);
  const now = useCallback(() => current.current, []);
  return { creation, dispatch, now };
}

export type FactoryOnboardingFlowProps = {
  /** The teams the API lets the person make a factory for. */
  teams: Team[];
  workspace: MyWorkspace;
  /** The name it starts with: what the person typed where no factory had it, or none. */
  initialName?: string;
  /** Optional template id (or `scratch`) to pre-select when opened from a template card. */
  initialTemplateId?: string;
  /** Optional restored draft/step and GitHub callback result from a same-tab OAuth return. */
  initialResume?: OnboardingResume | null;
  /** Whether the workspace had no factory as the onboarding opened. */
  firstRun: boolean;
  /** `dialog` for secondary `+ New factory`, `workspace-onboarding` for full-canvas first run. */
  mode?: OnboardingMode;
  /** Accessible heading id wired to the outer dialog or section. */
  headingId: string;
  /** Optional top bar rendered inside the left column above the progress bar (full-canvas mode). */
  topbar?: (state: { step: StepId; busy: boolean; made: Factory | null }) => ReactNode;
  /** Notifies parent as pre-creation step/draft changes so first-run onboarding persists across reloads. */
  onSnapshotChange?: (snapshot: OnboardingDraftSnapshot) => void;
  /** Runs right before navigating to GitHub in the same tab so return intent & draft are saved. */
  onBeforeGitHubConnect?: (snapshot: OnboardingDraftSnapshot) => void;
  onMade: (factory: Factory) => void;
  /** A team the API no longer lists for the person: the dashboard reads the list again. */
  onStale: () => Promise<void>;
  /** Closes onboarding; `destination` is the hash to open, if any. */
  onClose: (destination: string | null) => void;
  /** Reports whether factory creation/saving is in flight so a dialog guards Escape/Close. */
  onBusyChange?: (busy: boolean) => void;
};

/**
 * Shared two-column factory onboarding flow (step column on the left, live preview on the right),
 * used by both the `+ New factory` modal dialog (`FactoryOnboarding`) and the full-canvas
 * first-run flow (`CloudOnboarding`). One domain state machine, zero duplication.
 */
export function FactoryOnboardingFlow({
  teams,
  workspace,
  initialName = '',
  initialTemplateId,
  initialResume = null,
  firstRun: firstRunAtOpen,
  mode = 'dialog',
  headingId,
  topbar,
  onSnapshotChange,
  onBeforeGitHubConnect,
  onMade,
  onStale,
  onClose,
  onBusyChange,
}: FactoryOnboardingFlowProps) {
  const body = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const pendingKeyRef = useRef<PendingKeyHandle | null>(null);
  const isWorkspaceOnboarding = mode === 'workspace-onboarding';
  // The intro belongs to the dialog's first factory when not launched from a specific template.
  const [firstRun] = useState(firstRunAtOpen);
  const resumeSnapshot = initialResume?.snapshot ?? null;
  const skipIntro =
    isWorkspaceOnboarding || initialTemplateId !== undefined || resumeSnapshot !== null;
  const inlineDetails = isWorkspaceOnboarding && teams.length === 1;
  const deferSlack = isWorkspaceOnboarding;

  const [introAsked, setIntroAsked] = useState(false);
  const [slide, setSlide] = useState(0);
  const [showPrimer, setShowPrimer] = useState(false);
  const [gitHubReturn, setGitHubReturn] = useState<GitHubReturn | null>(
    () => initialResume?.gitHubReturn ?? null,
  );
  // Target template id to hydrate once templates finish loading (from resume or template card).
  const targetTemplateId =
    resumeSnapshot !== null ? (resumeSnapshot.originId ?? undefined) : initialTemplateId;
  // Start with scratch until templates load; then hydrate the resumed template or default-select
  // the first template (`code-review-team`) unless the person already picked or typed a name.
  const [drafted, setDraft] = useState<OnboardingDraft>(() => {
    if (resumeSnapshot !== null) {
      const base = newOnboardingDraft(teams, resumeSnapshot.factoryName);
      return {
        ...base,
        origin: { kind: 'scratch' },
        name: resumeSnapshot.factoryName,
        nameEdited: resumeSnapshot.nameEdited,
        teamId: resumeSnapshot.teamId ?? base.teamId,
        harness: resumeSnapshot.harness,
        repositories: [...resumeSnapshot.repositories],
      };
    }
    return withOrigin(newOnboardingDraft(teams, initialName), { kind: 'scratch' });
  });
  const keepScratch =
    targetTemplateId === SCRATCH.id ||
    (resumeSnapshot !== null && resumeSnapshot.originId === null);
  const userPickedOrigin = useRef(keepScratch);
  const defaultOriginApplied = useRef(keepScratch);

  // Read over the teams listed now: a team the API stopped listing (a refused create read them
  // again) is dropped, and the only one left is chosen.
  const draft = withTeams(drafted, teams);
  const [step, setStep] = useState<StepId>(() => {
    if (resumeSnapshot !== null && STEP_PHASE[resumeSnapshot.step] !== 'made') {
      return resumeSnapshot.step;
    }
    return firstRun && !skipIntro ? 'intro' : 'goal';
  });
  const [goalQuery, setGoalQuery] = useState('');
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');
  // The step the person last tried to leave and could not: its words follow their answers.
  const [tried, setTried] = useState<StepId | null>(null);
  const [createRefused, setCreateRefused] = useState<CreateRefusal | null>(null);
  const [savingKeyBeforeCreate, setSavingKeyBeforeCreate] = useState(false);
  const { creation, dispatch, now: creationNow } = useCreation();
  const made = factoryOf(creation);
  const onTemplatesLoaded = useCallback(
    (answer: TemplatesAnswer) => {
      if (defaultOriginApplied.current || userPickedOrigin.current) return;
      if (answer.kind !== 'listed') return;
      if (targetTemplateId === undefined && initialName.trim() !== '') {
        defaultOriginApplied.current = true;
        return;
      }
      const preferred = defaultOriginOf(answer.templates, targetTemplateId);
      defaultOriginApplied.current = true;
      if (preferred !== null) {
        setDraft((previous) => withOrigin(previous, preferred));
      }
    },
    [targetTemplateId, initialName],
  );
  const reads = useReads(workspace.id, made?.id ?? null, onTemplatesLoaded);
  const scrolledUnder = useScrolledUnder(body, step);

  // While a resumed template is still waiting for the templates list to arrive, preserve its
  // saved `originId` in snapshots so we never overwrite it with `'scratch'`.
  const pendingResumeOriginId =
    resumeSnapshot !== null &&
    resumeSnapshot.originId !== null &&
    resumeSnapshot.originId !== SCRATCH.id &&
    draft.origin?.kind === 'scratch'
      ? resumeSnapshot.originId
      : null;
  const snapshotOriginId =
    pendingResumeOriginId ?? (draft.origin === null ? null : viewOf(draft.origin).id);

  const snapshotOf = (): OnboardingDraftSnapshot => ({
    step,
    originId: snapshotOriginId,
    factoryName: draft.name,
    nameEdited: draft.nameEdited,
    teamId: draft.teamId,
    harness: draft.harness,
    repositories: draft.repositories,
  });

  useEffect(() => {
    if (!onSnapshotChange || made !== null || STEP_PHASE[step] === 'made') return;
    onSnapshotChange({
      step,
      originId: snapshotOriginId,
      factoryName: draft.name,
      nameEdited: draft.nameEdited,
      teamId: draft.teamId,
      harness: draft.harness,
      repositories: draft.repositories,
    });
  }, [
    onSnapshotChange,
    made,
    step,
    snapshotOriginId,
    draft.name,
    draft.nameEdited,
    draft.teamId,
    draft.harness,
    draft.repositories,
  ]);

  const steps = stepsFor(draft.origin, {
    firstRun: firstRun || introAsked,
    skipIntro: skipIntro && !introAsked,
    inlineDetails,
    deferSlack,
  });
  const index = Math.max(steps.indexOf(step), 0);
  // The bar counts the steps after the intro, whose slides have dots of their own.
  const progress = progressOf(steps, step);
  const progressAt = progress.findIndex((each) => each.state === 'current');
  const busy = creation.kind === 'creating' || creation.kind === 'filling' || savingKeyBeforeCreate;
  const view = draft.origin ? viewOf(draft.origin) : SCRATCH;
  const keysLoaded = reads.keys?.kind === 'loaded' ? reads.keys.keys : null;
  const selectedKeyReady = keyUsable(keyStateOf(keysLoaded, draft.harness));
  const slackFound = reads.slackApp?.kind === 'found' ? reads.slackApp.app : null;
  const gitHubConnected =
    reads.connections?.kind === 'loaded' &&
    reads.connections.connections.github.installations.length > 0;
  // A connection step not done yet waits: Continue lights once it is, and Skip for now goes on.
  const waiting =
    (step === 'github' && !gitHubConnected) ||
    (step === 'slack' && !(slackFound !== null && isInstalled(slackFound)));
  // A search that shows no origin leaves nothing to go on with: Continue and Enter do nothing.
  const listedTemplates = reads.templates?.kind === 'listed' ? reads.templates.templates : [];
  const goalHidden =
    step === 'goal' &&
    shownGoal(goalOptions(listedTemplates, goalQuery, DESCRIBED_WORDS), goalIdOf(draft.origin)) ===
      null;

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  // A step with a field of its own puts the keyboard there as it mounts; any other gives it to
  // the step's main button, so it never falls to the page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs as the step or slide changes.
  useEffect(() => {
    const active = document.activeElement;
    if (body.current?.contains(active) && active !== body.current) return;
    primary.current?.focus();
  }, [step, slide]);

  // The Ready screen reads what may have moved on the way: the Slack app and the keys.
  const { loadSlackApp, loadKeys } = reads;
  useEffect(() => {
    if (step !== 'ready') return;
    void loadSlackApp();
    void loadKeys();
  }, [step, loadSlackApp, loadKeys]);

  function go(to: StepId | null, towards?: 'forward' | 'back') {
    if (to === null) return;
    setDirection(towards ?? (steps.indexOf(to) >= index ? 'forward' : 'back'));
    setStep(to);
    setTried(null);
  }

  function change(next: OnboardingDraft) {
    setDraft(next);
    setCreateRefused(null);
  }

  function chooseOrigin(origin: Origin) {
    userPickedOrigin.current = true;
    change(withOrigin(draft, origin));
  }

  async function fill() {
    const save = saveOf(creationNow());
    if (save === null) return;
    const answer = await factoriesService.saveFactory(workspace, save.factoryId, {
      baseVersion: save.baseVersion,
      files: save.files,
    });
    const next = dispatch({ kind: 'fill-answered', answer });
    if (next.kind === 'created') {
      onMade(next.factory);
      go(nextStep(steps, 'model'), 'forward');
    }
  }

  async function create() {
    if (draft.origin === null) {
      go('goal', 'back');
      setTried('goal');
      return;
    }
    const checked = checkNewFactory(draft, teams);
    if (!checked.ok) {
      const targetStep: StepId = inlineDetails ? 'goal' : 'details';
      go(targetStep, 'back');
      setTried(targetStep);
      return;
    }
    // Decided from where the making stood before this press: a second press while one is on its
    // way, or once it is made, sends no second create.
    if (!mayCreate(creationNow()) || savingKeyBeforeCreate) return;
    // If the person typed a key and clicked Create without pressing Save first, save it cleanly.
    if (pendingKeyRef.current?.hasValue()) {
      setSavingKeyBeforeCreate(true);
      const saved = await pendingKeyRef.current.save();
      setSavingKeyBeforeCreate(false);
      if (!saved) return;
    }
    setCreateRefused(null);
    // Its factory.yml names it as the API is asked to make it, so the save renames nothing.
    dispatch({ kind: 'create', files: filesFor(draft.origin, draft, checked.factory) });
    const answer = await factoriesService.createFactory(workspace, checked.factory);
    const next = dispatch({ kind: 'create-answered', answer });
    if (next.kind === 'create-failed') {
      setCreateRefused(next.reason);
      if (next.reason.kind === 'team-not-found') void onStale();
      const to = createRefusalStep(next.reason.kind, inlineDetails);
      if (to !== 'model') go(to, 'back');
      return;
    }
    if (next.kind === 'filling') {
      onMade(next.factory);
      await fill();
    }
  }

  async function retry() {
    // As Create: a press while a save is on its way sends no second one.
    if (!mayRetry(creationNow())) return;
    dispatch({ kind: 'retry' });
    await fill();
  }

  function close(destination: string | null) {
    if (busy) return;
    onClose(destination);
  }

  /** The step's main action: on, as the step allows, or what the step's button says. */
  function forward() {
    if (busy) return;
    switch (step) {
      case 'intro':
        if (slide < INTRO_SLIDES.length - 1) setSlide(slide + 1);
        else go(nextStep(steps, step));
        return;
      case 'goal':
      case 'details': {
        if (goalHidden) return;
        const verdict = canContinue(step, draft, { teams, inlineDetails });
        if (!verdict.ok) {
          setTried(step);
          return;
        }
        go(nextStep(steps, step));
        return;
      }
      case 'model':
        if (creation.kind === 'fill-failed') {
          if (mayRetry(creation)) void retry();
          else go(nextStep(steps, step), 'forward');
          return;
        }
        void create();
        return;
      case 'github':
      case 'slack':
        // Not done yet: Skip for now goes on; Continue waits for the connection.
        if (!waiting) go(nextStep(steps, step));
        return;
      case 'ready':
        if (made) close(hashOfFactoryPage(made.id, readyPage));
        return;
    }
  }

  // Enter in a field of the step goes on, as a form's would: never in a form of its own inside the
  // step (Slack's credentials), nor while an input method composes, nor once a field took it.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (
      event.key !== 'Enter' ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !(target instanceof HTMLInputElement) ||
      target.form !== null
    ) {
      return;
    }
    event.preventDefault();
    forward();
  }

  const back =
    step === 'intro'
      ? slide > 0
        ? () => setSlide(slide - 1)
        : null
      : (() => {
          const to = backStep(steps, step, made !== null);
          return to === null ? null : () => go(to, 'back');
        })();

  const goalWords =
    tried === 'goal'
      ? (() => {
          const verdict = canContinue('goal', draft, { teams, inlineDetails });
          return verdict.ok ? null : continueRefusalWords(verdict.reason);
        })()
      : null;
  const detailProblems =
    tried === 'details' || (inlineDetails && tried === 'goal')
      ? (() => {
          const checked = checkNewFactory(draft, teams);
          return checked.ok ? [] : checked.problems;
        })()
      : null;
  const createDetailWords =
    createRefused && createRefusalStep(createRefused.kind, false) === 'details'
      ? messagesForFactoryChange(createRefused)
      : null;
  const createModelWords =
    createRefused && createRefusalStep(createRefused.kind, inlineDetails) === 'model'
      ? createRefusalWords(createRefused)
      : null;

  const ready = readiness(
    draft,
    {
      github: gitHubStatus(reads.connections),
      slackApp: slackFound,
      modelKey: keyStateOf(keysLoaded, draft.harness),
    },
    { deferSlack },
  );

  // Ready's main action: a session once its files are saved; else its definition, where they are
  // added, since a session would be refused with no orchestrator to start.
  const readyPage = startsSession(creation) ? 'session' : 'definition';

  const primaryWords = (() => {
    switch (step) {
      case 'model':
        if (savingKeyBeforeCreate) return ACTION_WORDS.creating;
        if (creation.kind === 'creating') return ACTION_WORDS.creating;
        if (creation.kind === 'filling') return ACTION_WORDS.filling;
        if (creation.kind === 'fill-failed') {
          return mayRetry(creation) ? ACTION_WORDS.retry : ACTION_WORDS.continue;
        }
        if (keysLoaded !== null && !selectedKeyReady) return ACTION_WORDS.createWithoutKey;
        return ACTION_WORDS.create;
      case 'ready':
        if (readyPage !== 'session') return ACTION_WORDS.openDefinition;
        if (isWorkspaceOnboarding) {
          return ready.missingRequired
            ? ACTION_WORDS.openSessionAnyway
            : ACTION_WORDS.startFirstSession;
        }
        return ACTION_WORDS.startSession;
      default:
        return ACTION_WORDS.continue;
    }
  })();
  const arrow = step !== 'model' && (step !== 'ready' || isWorkspaceOnboarding);

  const teamName =
    teams.length === 1
      ? (teams[0]?.name ?? null)
      : (teams.find((team) => team.id === draft.teamId)?.name ?? null);

  return (
    <>
      <div className="fo-form">
        {topbar?.({ step, busy, made })}
        {progress.length > 0 && !(isWorkspaceOnboarding && step === 'ready') && (
          <div
            className="fo-progress"
            role="progressbar"
            aria-label={PROGRESS_LABEL}
            aria-valuemin={1}
            aria-valuemax={progress.length}
            aria-valuenow={progressAt + 1}
            aria-valuetext={progressWords(progressAt + 1, progress.length)}
          >
            {progress.map((each) => (
              <span key={each.step} data-state={each.state} />
            ))}
          </div>
        )}

        {/* The step scrolls under a row of actions that stays put. */}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: it hears Enter from the fields inside, which keep their own roles. */}
        <div
          ref={body}
          key={step}
          className="fo-step"
          data-step={step}
          data-direction={direction}
          onKeyDown={onKeyDown}
        >
          <div className="fo-step-content">
            {step === 'intro' && <IntroStep headingId={headingId} slide={slide} />}
            {step === 'goal' && (
              <GoalStep
                headingId={headingId}
                templates={reads.templates}
                chosen={draft.origin}
                query={goalQuery}
                words={goalWords}
                firstWorkspace={isWorkspaceOnboarding}
                inlineDetails={
                  inlineDetails
                    ? {
                        name: draft.name,
                        teamName,
                        problems: detailProblems,
                        apiWords: createDetailWords,
                        onName: (name) => change(withName(draft, name)),
                      }
                    : null
                }
                showPrimer={isWorkspaceOnboarding && showPrimer}
                onChoose={chooseOrigin}
                onQuery={setGoalQuery}
                onRetry={reads.loadTemplates}
              />
            )}
            {step === 'github' && (
              <GitHubStep
                headingId={headingId}
                need={view.connections.github}
                factoryName={shownName(draft)}
                workspace={workspace}
                teams={teams}
                connections={reads.connections}
                repositories={draft.repositories}
                gitHubReturn={gitHubReturn}
                onClearGitHubReturn={() => setGitHubReturn(null)}
                onBeforeGitHubConnect={() => onBeforeGitHubConnect?.(snapshotOf())}
                onRepositories={(repositories) => change(withRepositories(draft, repositories))}
                onRefresh={reads.refreshConnections}
                onSkip={() => go(nextStep(steps, step), 'forward')}
              />
            )}
            {step === 'details' && (
              <DetailsStep
                headingId={headingId}
                name={draft.name}
                alias={draft.alias}
                teamId={draft.teamId}
                teams={teams}
                problems={detailProblems}
                apiWords={createDetailWords}
                onName={(name) => change(withName(draft, name))}
                onAlias={(alias) => change(withAlias(draft, alias))}
                onTeam={(teamId) => change(withTeam(draft, teamId))}
              />
            )}
            {step === 'model' && (
              <ModelStep
                headingId={headingId}
                factoryName={shownName(draft)}
                harness={draft.harness}
                keys={reads.keys}
                workspace={workspace}
                pendingKeyRef={pendingKeyRef}
                createWords={
                  creation.kind === 'fill-failed'
                    ? fillRefusalWords(creation.reason)
                    : createModelWords
                }
                onHarness={(harness) => {
                  if (!busy && made === null) change(withHarness(draft, harness));
                }}
                onKeysChanged={reads.loadKeys}
              />
            )}
            {step === 'slack' && made && (
              <SlackStep
                headingId={headingId}
                need={view.connections.slack}
                factory={made}
                workspace={workspace}
                app={reads.slackApp}
              />
            )}
            {step === 'ready' && made && (
              <ReadyStep
                headingId={headingId}
                factory={made}
                items={ready.items}
                missingRequired={ready.missingRequired}
                firstWorkspace={isWorkspaceOnboarding}
                templateId={draft.origin?.kind === 'template' ? draft.origin.template.id : null}
                showOptionalStrip={deferSlack}
                fillWords={
                  creation.kind === 'fill-failed' ? fillRefusalWords(creation.reason) : null
                }
                onFinish={(address) => close(address)}
              />
            )}
          </div>
        </div>

        <div className="fo-actions" data-scrolled-under={scrolledUnder ? '' : undefined}>
          <button
            ref={primary}
            type="button"
            className="button primary fo-next"
            aria-disabled={busy || waiting || goalHidden || undefined}
            data-busy={busy ? '' : undefined}
            onClick={forward}
          >
            {primaryWords}
            {arrow && <ArrowRight size={14} aria-hidden="true" className="fo-next-arrow" />}
          </button>
          {step === 'model' && mayRetry(creation) && (
            <button
              type="button"
              className="fo-back"
              onClick={() => go(nextStep(steps, step), 'forward')}
            >
              {ACTION_WORDS.continue}
            </button>
          )}
          {step === 'ready' && made && isWorkspaceOnboarding && (
            <button
              type="button"
              className="button"
              onClick={() => close(hashOfSection('overview'))}
            >
              {ACTION_WORDS.openOverview}
            </button>
          )}
          {step === 'ready' && made && readyPage === 'session' && (
            <button
              type="button"
              className="fo-back"
              onClick={() => close(hashOfFactoryPage(made.id, 'definition'))}
            >
              {ACTION_WORDS.openDefinition}
            </button>
          )}
          {back && !busy && (
            <button type="button" className="fo-back" onClick={back}>
              {ACTION_WORDS.back}
            </button>
          )}
          <span className="fo-actions-end">
            {step === 'intro' && (
              <button type="button" className="fo-back" onClick={() => go('goal', 'forward')}>
                {ACTION_WORDS.skipIntro}
              </button>
            )}
            {step === 'goal' && isWorkspaceOnboarding && (
              <button
                type="button"
                className="fo-link"
                aria-expanded={showPrimer}
                onClick={() => setShowPrimer((open) => !open)}
              >
                {showPrimer ? HIDE_PRIMER : HOW_FACTORIES_WORK}
              </button>
            )}
            {step === 'goal' && !isWorkspaceOnboarding && (
              <button
                type="button"
                className="fo-back"
                onClick={() => {
                  setIntroAsked(true);
                  setSlide(0);
                  go('intro', 'back');
                }}
              >
                {ACTION_WORDS.replayIntro}
              </button>
            )}
            {waiting && (
              <button
                type="button"
                className={step === 'github' ? 'button fo-skip-btn' : 'fo-back'}
                onClick={() => go(nextStep(steps, step), 'forward')}
              >
                {ACTION_WORDS.skip}
              </button>
            )}
          </span>
        </div>
      </div>

      <FactoryOnboardingPreview
        step={step}
        slide={slide}
        draft={draft}
        creation={creation}
        teamName={teamName}
        slackHandle={slackFound?.handle ?? likelyHandle(shownName(draft))}
        slackOn={slackFound !== null && isInstalled(slackFound)}
        madeId={made?.id ?? null}
      />
    </>
  );
}

/**
 * New factory, a modal dialog over the dashboard that takes a person from "what should it do?" to
 * a working factory, as the desktop's New workspace dialog does: the step on the left, a picture
 * of what it shapes on the right (`FactoryOnboardingPreview`), a row of bars for how far along.
 *
 * The factory once made, `onMade` tells the dashboard (which reads its list again, so the panel
 * shows it behind), and closing the dialog any way opens it: on the page a Ready button names, or
 * where a line of its checklist is finished, else its definition. Escape and the close button
 * close it, never while it is being made.
 */
export function FactoryOnboarding({
  teams,
  workspace,
  initialName = '',
  initialTemplateId,
  initialResume = null,
  firstRun,
  onMade,
  onStale,
  onClose,
}: {
  /** The teams the API lets the person make a factory for. */
  teams: Team[];
  workspace: MyWorkspace;
  /** The name it starts with: what the person typed where no factory had it, or none. */
  initialName?: string;
  /** Optional template id (or `scratch`) to pre-select when opened from a template card. */
  initialTemplateId?: string;
  /** Optional restored draft/step and GitHub callback result from a same-tab OAuth return. */
  initialResume?: OnboardingResume | null;
  /** Whether the workspace had no factory as the dialog opened: the intro shows then. */
  firstRun: boolean;
  onMade: (factory: Factory) => void;
  /** A team the API no longer lists for the person: the dashboard reads the list again. */
  onStale: () => Promise<void>;
  /** The dialog closes; once the factory is made, `destination` is the hash to open, if any. */
  onClose: (destination: string | null) => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);

  // What had the keyboard as the dialog opened (read before it mounts), which gets it back as the
  // dialog goes, however it is closed.
  const [opener] = useState(() => document.activeElement);

  // A modal dialog, so the dashboard behind it is inert.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (!element.open) element.showModal();
    return () => {
      element.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);

  function close(destination: string | null) {
    if (busy) return;
    onClose(destination);
  }

  return (
    <dialog
      ref={dialog}
      className="fo"
      aria-labelledby={titleId}
      onCancel={(event) => {
        // Escape: closed by the dashboard, and never while the factory is being made.
        event.preventDefault();
        close(null);
      }}
      onClose={() => {
        // The browser closed it itself (a second Escape it would not let the page refuse): opened
        // again while the factory is being made, else closed as Escape would. A close event that
        // lands once it is open again (React opening it twice in development) is no close.
        const element = dialog.current;
        if (element === null || element.open) return;
        if (busy) element.showModal();
        else onClose(null);
      }}
    >
      <FactoryOnboardingFlow
        teams={teams}
        workspace={workspace}
        initialName={initialName}
        initialTemplateId={initialTemplateId}
        initialResume={initialResume}
        firstRun={firstRun}
        mode="dialog"
        headingId={titleId}
        onBeforeGitHubConnect={(snapshot) => {
          saveGitHubReturnIntent({
            kind: 'factory-dialog',
            workspaceId: workspace.id,
            ...snapshot,
            firstRun,
            behindHash: currentHash(),
          });
        }}
        onMade={onMade}
        onStale={onStale}
        onClose={close}
        onBusyChange={setBusy}
      />

      <button
        type="button"
        className="fo-close"
        aria-label={ACTION_WORDS.close}
        aria-disabled={busy || undefined}
        onClick={() => close(null)}
      >
        <X size={16} aria-hidden="true" />
      </button>
    </dialog>
  );
}
