import type { ServiceStatus } from './connectionsCatalogue';
import { checkNewFactory } from './factories';
import type { Factory, FactoryChange, FactorySave, NewFactoryProblem } from './factories';
import {
  entryPointWords,
  githubReadinessWords,
  modelKeyReadinessWords,
  READINESS_LABELS,
  slackReadinessWords,
  startsWords,
} from './factoryOnboardingMessages';
import type { ModelKeyHarness, ModelKeyState } from './modelKeys';
import { isInstalled } from './slack';
import type { SlackApp } from './slack';
import type { Team } from './teams';

/**
 * New factory's onboarding: the steps that take a person from "what should it do?" to a working
 * factory, the draft they fill, the files it makes, the create-then-fill that makes it, and the
 * Ready screen's checklist. Pure: the modal calls the services and hands their answers in.
 */

/** Whether a template needs a connection: it cannot work without it, can use it, or never does. */
export type Need = 'required' | 'optional' | 'unused';

export type OnboardingFile = { path: string; content: string };

/**
 * What the onboarding reads of a template: a narrow view, so it does not follow every change to
 * the API's template shape.
 */
export type OnboardingTemplate = {
  id: string;
  name: string;
  summary: string;
  description: string;
  connections: { github: Need; slack: Need };
  agents: Array<{ name: string; description: string; agentType: string }>;
  starts: Array<{ provider: string; event: string }>;
  files: readonly OnboardingFile[];
};

/**
 * Where the new factory's files come from. A later origin joins as one more kind (a factory an
 * agent writes from the person's description, `{ kind: 'described'; prompt }`).
 */
export type Origin = { kind: 'scratch' } | { kind: 'template'; template: OnboardingTemplate };

/** Start from scratch's one file: an orchestrator for the person to describe. */
export const SCRATCH_FILES: readonly OnboardingFile[] = [
  {
    path: 'agents/orchestrator/agent.md',
    content: `---
description: Leads this factory.
agentType: ORCHESTRATOR
model: claude-sonnet-5-5
---
Write what this factory does here: the work it takes on, how to go about it, and what to hand back.
`,
  },
];

export const SCRATCH: OnboardingTemplate = {
  id: 'scratch',
  name: 'Start from scratch',
  summary: 'A blank orchestrator',
  description: 'One orchestrator agent, with nothing written yet. You say what it does.',
  connections: { github: 'optional', slack: 'optional' },
  agents: [{ name: 'orchestrator', description: 'Leads this factory.', agentType: 'ORCHESTRATOR' }],
  starts: [],
  files: SCRATCH_FILES,
};

/** What an origin holds, as a template: Start from scratch's is `SCRATCH`. */
export function viewOf(origin: Origin): OnboardingTemplate {
  switch (origin.kind) {
    case 'scratch':
      return SCRATCH;
    case 'template':
      return origin.template;
  }
}

export type StepId = 'intro' | 'goal' | 'github' | 'details' | 'model' | 'slack' | 'ready';

/**
 * When each step happens: before the factory exists (`draft`), the step whose leaving creates it
 * (`create`), or once it exists (`made`).
 */
export const STEP_PHASE: Record<StepId, 'draft' | 'create' | 'made'> = {
  intro: 'draft',
  goal: 'draft',
  github: 'draft',
  details: 'draft',
  model: 'create',
  slack: 'made',
  ready: 'made',
};

/**
 * The steps, in order. The intro shows only on a person's first factory (unless skipped); GitHub
 * and Slack only when the origin can use them (and Slack is deferred in first-run workspace
 * onboarding). When the factory name sits inline on the Goal step (`inlineDetails`), the separate
 * `details` step is left out. Before an origin is picked, Start from scratch's needs stand in.
 */
export function stepsFor(
  origin: Origin | null,
  {
    firstRun,
    skipIntro = false,
    inlineDetails = false,
    deferSlack = false,
  }: {
    firstRun: boolean;
    skipIntro?: boolean;
    inlineDetails?: boolean;
    deferSlack?: boolean;
  },
): StepId[] {
  const { connections } = origin ? viewOf(origin) : SCRATCH;
  const steps: StepId[] = firstRun && !skipIntro ? ['intro', 'goal'] : ['goal'];
  if (connections.github !== 'unused') steps.push('github');
  if (!inlineDetails) steps.push('details');
  steps.push('model');
  if (!deferSlack && connections.slack !== 'unused') steps.push('slack');
  steps.push('ready');
  return steps;
}

/**
 * The origin to pick by default once templates load: an explicitly requested template (or scratch),
 * else `code-review-team` (or the first listed template) so the preview immediately teaches by
 * showing a real multi-agent workflow. Null while nothing suitable is available.
 */
export function defaultOriginOf(
  templates: readonly OnboardingTemplate[],
  initialTemplateId?: string,
): Origin | null {
  if (initialTemplateId === SCRATCH.id) return { kind: 'scratch' };
  if (initialTemplateId !== undefined) {
    const matched = templates.find((template) => template.id === initialTemplateId);
    return matched ? { kind: 'template', template: matched } : null;
  }
  const preferred =
    templates.find((template) => template.id === 'code-review-team') ?? templates[0];
  return preferred ? { kind: 'template', template: preferred } : null;
}

export type Harness = ModelKeyHarness;

export type OnboardingDraft = {
  origin: Origin | null;
  name: string;
  /** Whether the person typed the name: until then it follows the template picked. */
  nameEdited: boolean;
  teamId: string | null;
  harness: Harness;
  /** Each `owner/name`, once. */
  repositories: string[];
};

/**
 * The draft before anything is picked: the team chosen when the person could choose only one, and
 * `initialName` (the picker's "New factory named …") kept as the person's own.
 */
export function newOnboardingDraft(teams: readonly Team[], initialName = ''): OnboardingDraft {
  const [only, ...others] = teams;
  return {
    origin: null,
    name: initialName,
    nameEdited: initialName.trim() !== '',
    teamId: only && others.length === 0 ? only.id : null,
    harness: 'claude',
    repositories: [],
  };
}

/** The origin picked. A name the person has not typed becomes the template's; scratch suggests none. */
export function withOrigin(draft: OnboardingDraft, origin: Origin): OnboardingDraft {
  if (draft.nameEdited) return { ...draft, origin };
  return { ...draft, origin, name: origin.kind === 'template' ? origin.template.name : '' };
}

/** The name as typed. A name cleared away counts as not typed, so the next template's fills it. */
export function withName(draft: OnboardingDraft, name: string): OnboardingDraft {
  return { ...draft, name, nameEdited: name.trim() !== '' };
}

export function withTeam(draft: OnboardingDraft, teamId: string): OnboardingDraft {
  return { ...draft, teamId };
}

/**
 * The draft over the teams the API lists now: a team it no longer lists is dropped, and the only
 * team left is chosen, as when the dialog opened. Unchanged, it is the same draft.
 */
export function withTeams(draft: OnboardingDraft, teams: readonly Team[]): OnboardingDraft {
  if (draft.teamId !== null && teams.some((team) => team.id === draft.teamId)) return draft;
  const [only, ...others] = teams;
  const teamId = only && others.length === 0 ? only.id : null;
  return teamId === draft.teamId ? draft : { ...draft, teamId };
}

export function withHarness(draft: OnboardingDraft, harness: Harness): OnboardingDraft {
  return { ...draft, harness };
}

/** The repositories picked, each once whatever its case (as GitHub reads them), in picking order. */
export function withRepositories(
  draft: OnboardingDraft,
  repositories: readonly string[],
): OnboardingDraft {
  const seen = new Set<string>();
  const kept = repositories.filter((repository) => {
    const key = repository.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { ...draft, repositories: kept };
}

export type ContinueRefusal =
  | { kind: 'origin-missing' }
  | { kind: 'factory-invalid'; problems: NewFactoryProblem[] };

/** What leaving a step reads besides the draft. */
export type ContinueFacts = {
  teams: readonly Team[];
  /** When true, the factory's name sits inline on the Goal step instead of a separate Details step. */
  inlineDetails?: boolean;
};

/**
 * Whether a step is answered well enough to leave it. Only the goal (an origin, plus the name and
 * team when `inlineDetails` puts them there) and the details (a name and team the API would take)
 * can hold the person; a connection can be skipped, and a missing model key is said on the Ready
 * screen.
 */
export function canContinue(
  step: StepId,
  draft: OnboardingDraft,
  facts: ContinueFacts,
): { ok: true } | { ok: false; reason: ContinueRefusal } {
  if (step === 'goal') {
    if (draft.origin === null) {
      return { ok: false, reason: { kind: 'origin-missing' } };
    }
    if (facts.inlineDetails) {
      const checked = checkNewFactory(draft, facts.teams);
      if (!checked.ok) {
        return { ok: false, reason: { kind: 'factory-invalid', problems: checked.problems } };
      }
    }
  }
  if (step === 'details') {
    const checked = checkNewFactory(draft, facts.teams);
    if (!checked.ok) {
      return { ok: false, reason: { kind: 'factory-invalid', problems: checked.problems } };
    }
  }
  return { ok: true };
}

const AGENT_FILE = /^agents\/[^/]+\/agent\.md$/;
const MODEL_LINE = /^model\s*:/;
const HARNESS_LINE = /^harness\s*:/;

/**
 * How each harness rewrites an agent's frontmatter lines (between its `---` fences). Claude keeps
 * them as written. Codex names itself and drops `model:`, since a Claude model's name means
 * nothing to Codex, which then runs its default.
 */
const FRONTMATTER_FOR: Record<Harness, (lines: string[]) => string[]> = {
  claude: (lines) => lines,
  codex: (lines) => {
    const kept = lines.filter((line) => !MODEL_LINE.test(line) && !HARNESS_LINE.test(line));
    return [...kept, 'harness: codex'];
  },
};

function withFrontmatter(content: string, rewrite: (lines: string[]) => string[]): string {
  const lines = content.split('\n');
  if (lines[0]?.trim() !== '---') return content;
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (close === -1) return content;
  return [lines[0], ...rewrite(lines.slice(1, close)), ...lines.slice(close)].join('\n');
}

/** The files with every agent set to run on `harness`. Other files are left as they are. */
export function applyHarness(files: readonly OnboardingFile[], harness: Harness): OnboardingFile[] {
  const rewrite = FRONTMATTER_FOR[harness];
  return files.map((file) =>
    AGENT_FILE.test(file.path)
      ? { path: file.path, content: withFrontmatter(file.content, rewrite) }
      : file,
  );
}

const FACTORY_YML = 'factory.yml';
const REPOS_LINE = /^repos\s*:/;
/** A line still inside a top-level key's value: indented, a block list's item, or a list's end. */
const CONTINUES = /^(\s|-|\])/;

function reposBlock(repositories: readonly string[]): string[] {
  return repositories.length === 0
    ? []
    : ['repos:', ...repositories.map((repository) => `  - ${repository}`)];
}

/**
 * The files with `factory.yml`'s `repos:` listing `repositories`, each `owner/name`. An existing
 * `repos:` is replaced (or removed, for none) and every other line kept; a factory with no
 * `factory.yml` gets one only when there is a repository to list.
 */
export function applyRepositories(
  files: readonly OnboardingFile[],
  repositories: readonly string[],
): OnboardingFile[] {
  const existing = files.find((file) => file.path === FACTORY_YML);
  if (!existing) {
    if (repositories.length === 0) return [...files];
    const content = ['version: 1', ...reposBlock(repositories), ''].join('\n');
    return [...files, { path: FACTORY_YML, content }];
  }
  const lines = existing.content.split('\n');
  const start = lines.findIndex((line) => REPOS_LINE.test(line));
  let next: string[];
  if (start === -1) {
    const body = lines.at(-1) === '' ? lines.slice(0, -1) : lines;
    next = [...body, ...reposBlock(repositories), ''];
  } else {
    let end = start + 1;
    while (end < lines.length && (CONTINUES.test(lines[end] ?? '') || lines[end]?.trim() === '')) {
      end += 1;
    }
    while (end > start + 1 && lines[end - 1]?.trim() === '') end -= 1;
    next = [...lines.slice(0, start), ...reposBlock(repositories), ...lines.slice(end)];
  }
  const content = next.join('\n');
  return files.map((file) => (file === existing ? { path: FACTORY_YML, content } : file));
}

/** The new factory's files: the origin's, on the draft's harness, working in its repositories. */
export function filesFor(
  origin: Origin,
  draft: Pick<OnboardingDraft, 'harness' | 'repositories'>,
): OnboardingFile[] {
  return applyRepositories(applyHarness(viewOf(origin).files, draft.harness), draft.repositories);
}

/** Why `POST /api/factories` made no factory. */
export type CreateRefusal = Exclude<FactoryChange, { kind: 'changed' }>;

/** Why the new factory's files were not saved. The factory is made all the same. */
export type FillRefusal = Exclude<FactorySave, { kind: 'saved' }>;

/**
 * Making the factory: created empty (`POST /api/factories`), then filled by saving its files as
 * the version after the empty one. The files are fixed at Create, so a retry saves the very same
 * ones, and a factory once made is never made again: only a failed save is retried.
 */
export type Creation =
  | { kind: 'idle' }
  | { kind: 'creating'; files: readonly OnboardingFile[] }
  | { kind: 'create-failed'; reason: CreateRefusal }
  | { kind: 'filling'; factory: Factory; files: readonly OnboardingFile[] }
  | { kind: 'fill-failed'; factory: Factory; files: readonly OnboardingFile[]; reason: FillRefusal }
  | { kind: 'created'; factory: Factory };

export type CreationEvent =
  /** The person pressed Create. */
  | { kind: 'create'; files: readonly OnboardingFile[] }
  | { kind: 'create-answered'; answer: FactoryChange }
  | { kind: 'fill-answered'; answer: FactorySave }
  /** The person pressed Try again after a failed save. */
  | { kind: 'retry' };

export const IDLE: Creation = { kind: 'idle' };

/**
 * Which failed saves another save could mend. The rest would fail the same way: the files keep
 * their problems or size, the factory is gone, or the page must be reloaded. A save after
 * `version-moved` would overwrite files it never saw (perhaps this very save's, whose answer was
 * lost), so it is not offered.
 */
export const FILL_RETRYABLE: Record<FillRefusal['kind'], boolean> = {
  unavailable: true,
  invalid: false,
  'version-moved': false,
  'too-large': false,
  'not-found': false,
  switched: false,
  'signed-out': false,
};

/**
 * Where each refused create sends the person: back to the details for what they can change there
 * (the name, the team), else they stay on the model step to try again.
 */
export const CREATE_REFUSAL_STEP: Record<CreateRefusal['kind'], StepId> = {
  invalid: 'details',
  'name-taken': 'details',
  'team-not-found': 'details',
  'factory-not-found': 'model',
  switched: 'model',
  'signed-out': 'model',
  unavailable: 'model',
};

/** Where a refused create sends the person, accounting for inline details on the Goal step. */
export function createRefusalStep(reason: CreateRefusal['kind'], inlineDetails: boolean): StepId {
  const step = CREATE_REFUSAL_STEP[reason];
  return step === 'details' && inlineDetails ? 'goal' : step;
}

/**
 * Whether Create makes the factory from where the making stands: only before one was asked for,
 * or after the API refused one. A press while one is on its way, or once it is made, sends none.
 */
export function mayCreate(state: Creation): boolean {
  return state.kind === 'idle' || state.kind === 'create-failed';
}

/** Whether Try again saves the files again: only after a save another save could mend. */
export function mayRetry(state: Creation): boolean {
  return state.kind === 'fill-failed' && FILL_RETRYABLE[state.reason.kind];
}

/**
 * Whether a session can start with the factory: only once its files are saved, since the empty
 * version it is created as has no orchestrator to start.
 */
export function startsSession(state: Creation): boolean {
  return state.kind === 'created';
}

/** The making after `event`. An event that does not apply where the making stands changes nothing. */
export function creationAfter(state: Creation, event: CreationEvent): Creation {
  switch (event.kind) {
    case 'create':
      return mayCreate(state) ? { kind: 'creating', files: event.files } : state;
    case 'create-answered':
      if (state.kind !== 'creating') return state;
      return event.answer.kind === 'changed'
        ? { kind: 'filling', factory: event.answer.factory, files: state.files }
        : { kind: 'create-failed', reason: event.answer };
    case 'fill-answered':
      if (state.kind !== 'filling') return state;
      return event.answer.kind === 'saved'
        ? {
            kind: 'created',
            factory: { ...state.factory, latestVersion: event.answer.version.version },
          }
        : { kind: 'fill-failed', factory: state.factory, files: state.files, reason: event.answer };
    case 'retry':
      return state.kind === 'fill-failed' && mayRetry(state)
        ? { kind: 'filling', factory: state.factory, files: state.files }
        : state;
  }
}

/** The save to send while filling: every file, made from the empty version the API created. */
export function saveOf(
  state: Creation,
): { factoryId: string; baseVersion: number; files: readonly OnboardingFile[] } | null {
  if (state.kind !== 'filling') return null;
  return {
    factoryId: state.factory.id,
    baseVersion: state.factory.latestVersion,
    files: state.files,
  };
}

/** The factory, once made, whether or not its files are saved yet. */
export function factoryOf(state: Creation): Factory | null {
  return 'factory' in state ? state.factory : null;
}

/** A way work reaches the factory, with where it comes from (a start's provider, `consola`). */
export type EntryPoint = { source: string; words: string };

/**
 * The ways work reaches the factory: its starts, a provider's pull request events said as one
 * (`startsWords`), a new session in Consola, and a mention of its Slack app while Slack is on for
 * it (`slackOn`) and the origin uses Slack at all.
 */
export function entryPointsOf(origin: Origin, slackOn: boolean): EntryPoint[] {
  const view = viewOf(origin);
  const starts = startsWords(view.starts).map(({ provider, words }) => ({
    source: provider,
    words,
  }));
  const session: EntryPoint = { source: 'consola', words: entryPointWords.session };
  const slack: EntryPoint[] =
    slackOn && view.connections.slack !== 'unused'
      ? [{ source: 'slack', words: entryPointWords.slack }]
      : [];
  return [...starts, session, ...slack];
}

/** The ways work reaches the factory, in words (`entryPointsOf`). */
export function entryPoints(origin: Origin, slackOn: boolean): string[] {
  return entryPointsOf(origin, slackOn).map((entry) => entry.words);
}

/** Where a connection stands on the Ready screen. */
export type ConnectionReadiness = 'connected' | 'skipped' | 'not-needed' | 'unknown';

export type ReadinessItem =
  | {
      id: 'github' | 'slack';
      state: ConnectionReadiness;
      required: boolean;
      missing: boolean;
      label: string;
      words: string;
    }
  | {
      id: 'model-key';
      harness: Harness;
      state: ModelKeyState | 'unknown';
      required: true;
      missing: boolean;
      label: string;
      words: string;
    };

export type ReadinessFacts = {
  /** GitHub's status for the workspace (`gitHubStatus`). */
  github: ServiceStatus;
  /** The new factory's Slack app, or null when it has none. */
  slackApp: Pick<SlackApp, 'state'> | null;
  /** The draft's harness's model key state, or `unknown` when it could not be read. */
  modelKey: ModelKeyState | 'unknown';
};

function gitHubReadiness(need: Need, status: ServiceStatus): ConnectionReadiness {
  if (need === 'unused') return 'not-needed';
  if (status.kind === 'connected') return 'connected';
  if (status.kind === 'loading' || status.kind === 'unread') return 'unknown';
  return 'skipped';
}

function slackReadiness(need: Need, app: Pick<SlackApp, 'state'> | null): ConnectionReadiness {
  if (need === 'unused') return 'not-needed';
  return app !== null && isInstalled(app) ? 'connected' : 'skipped';
}

/**
 * The Ready screen's checklist: GitHub, Slack (unless deferred off the first-run path) and the
 * harness's model key, each with where it stands and its words, and whether anything the factory
 * cannot work without is missing.
 */
export function readiness(
  draft: OnboardingDraft,
  facts: ReadinessFacts,
  { deferSlack = false }: { deferSlack?: boolean } = {},
): { items: ReadinessItem[]; missingRequired: boolean } {
  const { connections } = draft.origin ? viewOf(draft.origin) : SCRATCH;
  const github = gitHubReadiness(connections.github, facts.github);
  const githubRequired = connections.github === 'required';
  const slack = slackReadiness(connections.slack, facts.slackApp);
  const slackRequired = connections.slack === 'required';
  const items: ReadinessItem[] = [
    {
      id: 'github',
      state: github,
      required: githubRequired,
      missing: githubRequired && github === 'skipped',
      label: READINESS_LABELS.github,
      words: githubReadinessWords(github, githubRequired, draft.repositories),
    },
    ...(deferSlack
      ? []
      : [
          {
            id: 'slack' as const,
            state: slack,
            required: slackRequired,
            missing: slackRequired && slack === 'skipped',
            label: READINESS_LABELS.slack,
            words: slackReadinessWords(slack, slackRequired),
          },
        ]),
    {
      id: 'model-key',
      harness: draft.harness,
      state: facts.modelKey,
      required: true,
      missing: facts.modelKey === 'not_set' || facts.modelKey === 'needs_entering',
      label: READINESS_LABELS.modelKey(draft.harness),
      words: modelKeyReadinessWords(facts.modelKey, draft.harness),
    },
  ];
  return { items, missingRequired: items.some((item) => item.missing) };
}
