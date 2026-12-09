import { ArrowRight, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { afterQuietRead, refreshesOnShow } from '../domain/connections';
import type { ConnectionsState } from '../domain/connections';
import { gitHubStatus } from '../domain/connectionsCatalogue';
import { checkNewFactory } from '../domain/factories';
import type { Factory, TemplatesAnswer } from '../domain/factories';
import { messagesForFactoryChange } from '../domain/factoryMessages';
import { hashOfFactoryPage } from '../domain/factoryNav';
import {
  canContinue,
  CREATE_REFUSAL_STEP,
  creationAfter,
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
  StepId,
} from '../domain/factoryOnboarding';
import {
  ACTION_WORDS,
  continueRefusalWords,
  createRefusalWords,
  DESCRIBED_WORDS,
  fillRefusalWords,
  INTRO_SLIDES,
  PROGRESS_LABEL,
  progressWords,
} from '../domain/factoryOnboardingMessages';
import {
  backStep,
  goalIdOf,
  goalOptions,
  keyStateOf,
  likelyHandle,
  nextStep,
  progressOf,
  shownGoal,
  shownName,
} from '../domain/factoryOnboardingView';
import { isInstalled } from '../domain/slack';
import type { SlackAppAnswer } from '../domain/slack';
import type { Team } from '../domain/teams';
import type { MyWorkspace } from '../domain/workspace';
import { loadConnections } from '../services/api';
import { factoriesService } from '../services/factories';
import { modelKeysService } from '../services/modelKeys';
import { onPageVisibilityChange } from '../services/pageVisibility';
import { slackService } from '../services/slack';
import { GitHubStep, SlackStep } from './FactoryOnboardingConnections';
import { ModelStep } from './FactoryOnboardingModel';
import type { KeysRead } from './FactoryOnboardingModel';
import { FactoryOnboardingPreview } from './FactoryOnboardingPreview';
import { ReadyStep } from './FactoryOnboardingReady';
import { DetailsStep, GoalStep, IntroStep } from './FactoryOnboardingSteps';
import './FactoryOnboarding.css';

/**
 * What the onboarding reads besides the person's answers: the templates, the workspace's
 * connections, its model keys, and, once the factory is made, its Slack app. Connections and the
 * Slack app are read again, quietly, as the page comes back into view, since the person finishes
 * GitHub and Slack in their own tabs.
 */
function useReads(workspaceId: string, factoryId: string | null) {
  const [templates, setTemplates] = useState<TemplatesAnswer | null>(null);
  const [connections, setConnections] = useState<ConnectionsState | null>(null);
  const [keys, setKeys] = useState<KeysRead | null>(null);
  const [slackApp, setSlackApp] = useState<SlackAppAnswer | null>(null);
  const connectionsAsked = useRef(0);
  const connectionsReadAt = useRef<number | null>(null);

  const loadTemplates = useCallback(async () => {
    setTemplates(await factoriesService.loadTemplates({ id: workspaceId }));
  }, [workspaceId]);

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

/**
 * New factory, a modal dialog over the dashboard that takes a person from "what should it do?" to
 * a working factory, as the desktop's New workspace dialog does: the step on the left, a picture
 * of what it shapes on the right (`FactoryOnboardingPreview`), a row of bars for how far along.
 * The steps (`stepsFor`): the intro on a first factory, what it should do, GitHub when the origin
 * uses it, its name, alias and team, its harness and key, whose Continue makes it (created with
 * its `factory.yml` alone, then filled with the origin's files, `Creation`), its Slack app when
 * the origin uses Slack, and Ready. Every rule and sentence is the domain's
 * (`factoryOnboarding.ts`, `factoryOnboardingView.ts`, `factoryOnboardingMessages.ts`).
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
  firstRun: firstRunAtOpen,
  onMade,
  onStale,
  onClose,
}: {
  /** The teams the API lets the person make a factory for. */
  teams: Team[];
  workspace: MyWorkspace;
  /** The name it starts with: what the person typed where no factory had it, or none. */
  initialName?: string;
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
  const body = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  // The intro belongs to the workspace's first factory: it stays once that factory is made.
  const [firstRun] = useState(firstRunAtOpen);
  const [introAsked, setIntroAsked] = useState(false);
  const [slide, setSlide] = useState(0);
  // Start from scratch is chosen as the dialog opens, so the goal's preview always shows one.
  const [drafted, setDraft] = useState<OnboardingDraft>(() =>
    withOrigin(newOnboardingDraft(teams, initialName), { kind: 'scratch' }),
  );
  // Read over the teams listed now: a team the API stopped listing (a refused create read them
  // again) is dropped, and the only one left is chosen.
  const draft = withTeams(drafted, teams);
  const [step, setStep] = useState<StepId>(firstRun ? 'intro' : 'goal');
  const [goalQuery, setGoalQuery] = useState('');
  const [direction, setDirection] = useState<'forward' | 'back'>('forward');
  // The step the person last tried to leave and could not: its words follow their answers.
  const [tried, setTried] = useState<StepId | null>(null);
  const [createRefused, setCreateRefused] = useState<CreateRefusal | null>(null);
  const { creation, dispatch, now: creationNow } = useCreation();
  const made = factoryOf(creation);
  const reads = useReads(workspace.id, made?.id ?? null);
  const scrolledUnder = useScrolledUnder(body, step);

  const steps = stepsFor(draft.origin, { firstRun: firstRun || introAsked });
  const index = Math.max(steps.indexOf(step), 0);
  // The bar counts the steps after the intro, whose slides have dots of their own.
  const progress = progressOf(steps, step);
  const progressAt = progress.findIndex((each) => each.state === 'current');
  const busy = creation.kind === 'creating' || creation.kind === 'filling';
  const view = draft.origin ? viewOf(draft.origin) : SCRATCH;
  const keysLoaded = reads.keys?.kind === 'loaded' ? reads.keys.keys : null;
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
      go('details', 'back');
      setTried('details');
      return;
    }
    // Decided from where the making stood before this press: a second press while one is on its
    // way, or once it is made, sends no second create.
    if (!mayCreate(creationNow())) return;
    setCreateRefused(null);
    // Its factory.yml names it as the API is asked to make it, so the save renames nothing.
    dispatch({ kind: 'create', files: filesFor(draft.origin, draft, checked.factory) });
    const answer = await factoriesService.createFactory(workspace, checked.factory);
    const next = dispatch({ kind: 'create-answered', answer });
    if (next.kind === 'create-failed') {
      setCreateRefused(next.reason);
      if (next.reason.kind === 'team-not-found') void onStale();
      const to = CREATE_REFUSAL_STEP[next.reason.kind];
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
        const verdict = canContinue(step, draft, { teams });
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
          const verdict = canContinue('goal', draft, { teams });
          return verdict.ok ? null : continueRefusalWords(verdict.reason);
        })()
      : null;
  const detailProblems =
    tried === 'details'
      ? (() => {
          const checked = checkNewFactory(draft, teams);
          return checked.ok ? [] : checked.problems;
        })()
      : null;
  const createDetailWords =
    createRefused && CREATE_REFUSAL_STEP[createRefused.kind] === 'details'
      ? messagesForFactoryChange(createRefused)
      : null;
  const createModelWords =
    createRefused && CREATE_REFUSAL_STEP[createRefused.kind] === 'model'
      ? createRefusalWords(createRefused)
      : null;

  const ready = readiness(draft, {
    github: gitHubStatus(reads.connections),
    slackApp: slackFound,
    modelKey: keyStateOf(keysLoaded, draft.harness),
  });

  // Ready's main action: a session once its files are saved; else its definition, where they are
  // added, since a session would be refused with no orchestrator to start.
  const readyPage = startsSession(creation) ? 'session' : 'definition';

  const primaryWords = (() => {
    switch (step) {
      case 'model':
        if (creation.kind === 'creating') return ACTION_WORDS.creating;
        if (creation.kind === 'filling') return ACTION_WORDS.filling;
        if (creation.kind === 'fill-failed') {
          return mayRetry(creation) ? ACTION_WORDS.retry : ACTION_WORDS.continue;
        }
        return ACTION_WORDS.create;
      case 'ready':
        return readyPage === 'session' ? ACTION_WORDS.startSession : ACTION_WORDS.openDefinition;
      default:
        return ACTION_WORDS.continue;
    }
  })();
  const arrow = step !== 'model' && step !== 'ready';

  const teamName =
    teams.length === 1
      ? (teams[0]?.name ?? null)
      : (teams.find((team) => team.id === draft.teamId)?.name ?? null);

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
      <div className="fo-form">
        {progress.length > 0 && (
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
            {step === 'intro' && <IntroStep headingId={titleId} slide={slide} />}
            {step === 'goal' && (
              <GoalStep
                headingId={titleId}
                templates={reads.templates}
                chosen={draft.origin}
                query={goalQuery}
                words={goalWords}
                onChoose={(origin) => change(withOrigin(draft, origin))}
                onQuery={setGoalQuery}
                onRetry={reads.loadTemplates}
              />
            )}
            {step === 'github' && (
              <GitHubStep
                headingId={titleId}
                need={view.connections.github}
                factoryName={shownName(draft)}
                workspace={workspace}
                connections={reads.connections}
                repositories={draft.repositories}
                onRepositories={(repositories) => change(withRepositories(draft, repositories))}
                onRefresh={reads.refreshConnections}
              />
            )}
            {step === 'details' && (
              <DetailsStep
                headingId={titleId}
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
                headingId={titleId}
                harness={draft.harness}
                keys={reads.keys}
                workspace={workspace}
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
                headingId={titleId}
                need={view.connections.slack}
                factory={made}
                workspace={workspace}
                app={reads.slackApp}
              />
            )}
            {step === 'ready' && made && (
              <ReadyStep
                headingId={titleId}
                factory={made}
                items={ready.items}
                missingRequired={ready.missingRequired}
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
            {step === 'goal' && (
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
                className="fo-back"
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
