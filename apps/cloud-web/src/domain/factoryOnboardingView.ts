import { agentHarnessOf, agentModelOf, parseAgentTeam } from '@consola/factory-spec';
import type { Connections } from './connections';
import { hashOfConnectionPage } from './connectionsCatalogue';
import { filesFor, SCRATCH, STEP_PHASE } from './factoryOnboarding';
import type {
  Harness,
  OnboardingDraft,
  OnboardingTemplate,
  Origin,
  ReadinessItem,
  StepId,
} from './factoryOnboarding';
import { UNNAMED_FACTORY } from './factoryOnboardingMessages';
import { hashOfFactorySettings } from './factoryNav';
import type { ModelKeys, ModelKeyState } from './modelKeys';
import { modelName } from './runFacts';
import { hashOfSettingsPage } from './settings';

/**
 * What New factory's onboarding shows on its screens, read from the draft and the API's answers:
 * the goal's list and its keyboard, the repositories GitHub lists, where a harness's key stands,
 * the model each agent runs on, where Back leads and where the Ready screen sends the person to
 * finish. Pure, as `factoryOnboarding.ts` is.
 */

/** A row of the goal's list: an origin to pick, or one that comes later. */
export type GoalOption =
  | { kind: 'origin'; id: string; origin: Origin; template: OnboardingTemplate }
  | { kind: 'coming'; id: 'described' };

type OriginOption = Extract<GoalOption, { kind: 'origin' }>;

/** The later origin's row: a factory an agent writes from what the person describes. */
export const DESCRIBED_ID = 'described';

function matches(query: string, ...texts: string[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const haystack = texts.join(' ').toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * The goal's rows, narrowed by `query` (every word in a row's name or summary): Start from scratch
 * first, then the templates in the API's order, then the origin that comes later.
 */
export function goalOptions(
  templates: readonly OnboardingTemplate[],
  query: string,
  describedWords: { name: string; summary: string },
): GoalOption[] {
  const scratch: OriginOption = {
    kind: 'origin',
    id: SCRATCH.id,
    origin: { kind: 'scratch' },
    template: SCRATCH,
  };
  const origins: GoalOption[] = [
    scratch,
    ...templates.map(
      (template): OriginOption => ({
        kind: 'origin',
        id: template.id,
        origin: { kind: 'template', template },
        template,
      }),
    ),
  ].filter((option) => matches(query, option.template.name, option.template.summary));
  const described = matches(query, describedWords.name, describedWords.summary);
  return described ? [...origins, { kind: 'coming', id: DESCRIBED_ID }] : origins;
}

/**
 * The row the goal's list shows chosen: the chosen origin's while the search shows it, else the
 * first origin the search shows (the choice follows it), else none, and then nothing goes on.
 */
export function shownGoal(
  options: readonly GoalOption[],
  chosenId: string | null,
): OriginOption | null {
  const picks = options.filter((option): option is OriginOption => option.kind === 'origin');
  return picks.find((option) => option.id === chosenId) ?? picks[0] ?? null;
}

/** The id of an origin, as the goal's list names its row. */
export function goalIdOf(origin: Origin | null): string | null {
  if (origin === null) return null;
  return origin.kind === 'scratch' ? SCRATCH.id : origin.template.id;
}

export type ListKey = 'ArrowDown' | 'ArrowUp' | 'Home' | 'End';

export function isListKey(key: string): key is ListKey {
  return key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End';
}

/**
 * The row a key moves to among the rows that can be picked, from `current` (none, or one the
 * search hid): down from none is the first, up from none the last, and the ends stay put.
 */
export function movedTo(
  options: readonly GoalOption[],
  current: string | null,
  key: ListKey,
): OriginOption | null {
  const picks = options.filter((option): option is OriginOption => option.kind === 'origin');
  if (picks.length === 0) return null;
  const at = picks.findIndex((option) => option.id === current);
  const last = picks.length - 1;
  switch (key) {
    case 'Home':
      return picks[0] ?? null;
    case 'End':
      return picks[last] ?? null;
    case 'ArrowDown':
      return picks[at === -1 ? 0 : Math.min(at + 1, last)] ?? null;
    case 'ArrowUp':
      return picks[at === -1 ? last : Math.max(at - 1, 0)] ?? null;
  }
}

/** A repository the workspace's installations cover, as the GitHub step lists it. */
export type RepositoryChoice = { fullName: string; private: boolean; account: string };

/** An installation whose repositories GitHub did not list: gone there, or not answering. */
export type UnlistedAccount = { account: string; why: 'gone' | 'unavailable' };

/**
 * Every repository the workspace's installations cover, each once, in the installations' order
 * and GitHub's within each, and the installations whose list GitHub did not give.
 */
export function repositoriesOf(connections: Connections): {
  repositories: RepositoryChoice[];
  unlisted: UnlistedAccount[];
} {
  const seen = new Set<string>();
  const repositories: RepositoryChoice[] = [];
  const unlisted: UnlistedAccount[] = [];
  for (const installation of connections.github.installations) {
    const account = installation.account.login;
    const answer = installation.repositories;
    if (answer.kind !== 'listed') {
      unlisted.push({ account, why: answer.kind });
      continue;
    }
    for (const repository of answer.repositories) {
      const key = repository.fullName.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      repositories.push({ fullName: repository.fullName, private: repository.private, account });
    }
  }
  return { repositories, unlisted };
}

/** The repositories whose name holds every word of `query`. */
export function repositoriesMatching(
  repositories: readonly RepositoryChoice[],
  query: string,
): RepositoryChoice[] {
  return repositories.filter((repository) => matches(query, repository.fullName));
}

/** The repositories picked after a press of one's box: added at the end, or taken out. */
export function toggledRepository(picked: readonly string[], fullName: string): string[] {
  const key = fullName.toLowerCase();
  return picked.some((each) => each.toLowerCase() === key)
    ? picked.filter((each) => each.toLowerCase() !== key)
    : [...picked, fullName];
}

/** Where a harness's key stands, from the keys the API listed, or `unknown` when none were read. */
export function keyStateOf(keys: ModelKeys | null, harness: Harness): ModelKeyState | 'unknown' {
  if (keys === null) return 'unknown';
  return keys.keys.find((key) => key.harness === harness)?.state ?? 'not_set';
}

/** Whether sessions on the harness can start: only a key Consola can read. */
export function keyUsable(state: ModelKeyState | 'unknown'): boolean {
  return state === 'set';
}

/**
 * What the model step offers for the harness chosen: nothing yet (`unknown`, the keys not read),
 * nothing needed (`ready`), the server's word that keys are off, the field for an owner or admin
 * to enter it, or who to ask for anyone else.
 */
export type KeyHelp = 'unknown' | 'ready' | 'off' | 'enter' | 'ask';

export function keyHelpOf(keys: ModelKeys | null, harness: Harness): KeyHelp {
  if (keys === null) return 'unknown';
  if (keyUsable(keyStateOf(keys, harness))) return 'ready';
  if (!keys.configured) return 'off';
  return keys.canManage ? 'enter' : 'ask';
}

/** The model an agent runs on: one its files name, or the harness's own default. */
export type AgentModel = { kind: 'named'; name: string } | { kind: 'default'; harness: Harness };

export type PreviewAgent = OnboardingTemplate['agents'][number] & { model: AgentModel };

/**
 * What names the factory in the files `agentModelsOf` reads: any name and alias would do, since
 * the models an agent runs on never depend on them.
 */
const ANY_FACTORY = { name: 'Factory', alias: 'factory' } as const;

/**
 * The origin's agents, each with the model it will run on, read from the very files the factory
 * is made with, as a run reads them (factory-spec's `agentModelOf`): its own `model:`, else
 * `factory.yml`'s `defaults.model` on its harness, else the harness's default. On Codex every
 * agent runs Codex's default, since its files and `factory.yml` name no Claude model then.
 */
export function agentModelsOf(origin: Origin, harness: Harness): PreviewAgent[] {
  const view = origin.kind === 'scratch' ? SCRATCH : origin.template;
  const { team } = parseAgentTeam(filesFor(origin, { harness, repositories: [] }, ANY_FACTORY));
  // Every agent of a run shares its session, so runs on its first agent's harness.
  const lead = team.orchestrator ?? team.agents[0];
  const runHarness = lead ? agentHarnessOf(team, lead) : harness;
  return view.agents.map((agent) => {
    const read = team.agents.find((each) => each.name === agent.name);
    const model = read ? agentModelOf(team, read, runHarness) : undefined;
    return {
      ...agent,
      model:
        model === undefined
          ? { kind: 'default', harness: runHarness }
          : { kind: 'named', name: modelName(model.model) },
    };
  });
}

/**
 * Where Back leads from `step`: the step before it, unless that one is before the factory was made
 * and it is made now, since a factory once made is never made again.
 */
export function backStep(steps: readonly StepId[], step: StepId, made: boolean): StepId | null {
  const before = steps[steps.indexOf(step) - 1];
  if (before === undefined) return null;
  if (made && STEP_PHASE[before] !== 'made') return null;
  return before;
}

/** The step after `step`, or null on the last. */
export function nextStep(steps: readonly StepId[], step: StepId): StepId | null {
  return steps[steps.indexOf(step) + 1] ?? null;
}

/**
 * How far along the steps are, for the progress bar: each step done, the one shown, or to come.
 * The intro is no step of the bar's (its slides have dots of their own), so the bar counts from
 * the goal, and shows nothing while the intro does.
 */
export function progressOf(
  steps: readonly StepId[],
  step: StepId,
): Array<{ step: StepId; state: 'done' | 'current' | 'next' }> {
  if (step === 'intro') return [];
  const counted = steps.filter((each) => each !== 'intro');
  const at = counted.indexOf(step);
  return counted.map((each, index) => ({
    step: each,
    state: index < at ? 'done' : index === at ? 'current' : 'next',
  }));
}

/**
 * Where the Ready screen sends the person to finish a line it could not tick: GitHub on Settings'
 * Connections, the factory's own Settings for its Slack app, Settings' Model keys for the key.
 * Null for a line that is done, not needed, or could not be checked.
 */
export function finishAddress(item: ReadinessItem, factoryId: string): string | null {
  if (item.id === 'model-key') {
    return item.state === 'not_set' || item.state === 'needs_entering'
      ? hashOfSettingsPage('model-keys')
      : null;
  }
  if (item.state !== 'skipped') return null;
  return item.id === 'github'
    ? hashOfConnectionPage('github')
    : hashOfFactorySettings(factoryId, 'slack');
}

/**
 * The full address of a factory's Slack settings, to send someone who can set up its Slack app:
 * the page's origin, then the factory's Slack settings hash.
 */
export function factorySettingsAddress(origin: string, factoryId: string): string {
  return `${origin}/${hashOfFactorySettings(factoryId, 'slack')}`;
}

/**
 * The handle a factory's Slack app is likely to wear, from its name, for the preview alone until
 * the app is read: lowercase words joined by dashes.
 */
export function likelyHandle(name: string): string {
  const handle = name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-+|-+$/g, '');
  return handle === '' ? 'factory' : handle;
}

/**
 * The name the previews and ledes give the factory: as typed, else the template's, else a
 * stand-in (Start from scratch suggests no name).
 */
export function shownName(draft: Pick<OnboardingDraft, 'name' | 'origin'>): string {
  const typed = draft.name.trim();
  if (typed !== '') return typed;
  return draft.origin?.kind === 'template' ? draft.origin.template.name : UNNAMED_FACTORY;
}
