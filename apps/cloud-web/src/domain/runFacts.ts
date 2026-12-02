import { hadConversation, isEnded, repositoryTitle, repositoryWords } from './cloudSession';
import type { CloudSession } from './cloudSession';
import { HARNESS_NAMES } from './cloudSessionMessages';
import { isLive } from './runs';
import type { RunAgent, RunDetail, RunSummary, StepSummary } from './runs';
import { costInWords, durationInWords } from './runWords';

/**
 * How a run ran, as its page's info panel says it: the harness, the model and how it was set, what
 * it used, where it worked and when. Each fact comes from what knows it: the session and the run
 * (the API), the agents' files at the version the run executed (the API's `agents`), and the run's
 * conversation, read by its chat from its thread, live or from its record (`ChatFacts`).
 *
 * A fact nothing knows is left out, and one that is still to come holds its row (`value: null`),
 * so the panel does not move as it fills. What a file asks for is never said as what ran: it is
 * marked as requested until the thread reports the model that answered.
 */

/** What a row is about: one of the facts the panel knows how to say. */
export type FactId =
  | 'harness'
  | 'model'
  | 'effort'
  | 'speed'
  | 'ultracode'
  | 'access'
  | 'turns'
  | 'worked'
  | 'input'
  | 'output'
  | 'context'
  | 'subagents'
  | 'agent'
  | 'cost'
  | 'budget';

/** One row: what it is, and what it says; null while it is still to come. */
export type Fact = {
  readonly id: FactId;
  readonly label: string;
  readonly value: string | null;
  /** More of it, for a pointer: an exact number, or where the fact comes from. */
  readonly title?: string;
};

/** A section's rows, and the sentences under them. */
export type Facts = { readonly facts: readonly Fact[]; readonly notes: readonly string[] };

/** An option of a model as a thread's turn set it (`effort: high`). */
export type ThreadOption = { readonly id: string; readonly value: string | boolean };

/** What a run's thread says of how it ran (`services/threadFacts.ts`). */
export type ThreadFacts = {
  /** What its newest turn was set to run on; null before its first turn. */
  readonly setTo: { readonly model: string; readonly options: readonly ThreadOption[] } | null;
  /** The models its turns reported running on, newest first, each once. */
  readonly ranOn: readonly string[];
  /** How many turns started. */
  readonly turns: number;
  /** How long its ended turns took together, and when the one under way started. */
  readonly worked: { readonly endedMs: number; readonly runningSince: string | null };
  /** What its ended turns used; `atLeast` when one of them did not report all of it. */
  readonly tokens: {
    readonly input: number;
    readonly cached: number;
    readonly output: number;
    readonly atLeast: boolean;
  } | null;
  /** What its conversation held of the model's context window, as last reported. */
  readonly context: { readonly used: number; readonly max: number | null } | null;
  /** The harness's own subagents it started (not the factory's agents it dispatched). */
  readonly subagents: number;
};

/** The model a thread is set to, as its host lists it, with what its options come to. */
export type HostModel = {
  readonly slug: string;
  readonly name: string;
  /** Its thinking level, and whether one was chosen; null for a model that offers none. */
  readonly effort: { readonly label: string; readonly chosen: boolean } | null;
  /** Its speed; null for a model that offers one speed alone. */
  readonly speed: string | null;
  readonly ultracode: boolean;
};

/** What a run's chat knows of how it ran, as far as it knows it. */
export type ChatFacts = {
  readonly thread: ThreadFacts | null;
  /** The harness's own version, as a running session's host lists it. */
  readonly version: string | null;
  readonly model: HostModel | null;
  /** The thread's access mode, in words. */
  readonly access: { readonly label: string; readonly description: string } | null;
  /** Nothing more will come: the conversation was not kept, or cannot be read. */
  readonly lost: boolean;
};

export const NO_CHAT_FACTS: ChatFacts = {
  thread: null,
  version: null,
  model: null,
  access: null,
  lost: false,
};

/**
 * What the page knows once the chat says `next`: what only a live host says (the harness's version,
 * the model's levels) is kept once it was seen, since an ended session's record does not hold it.
 */
export function mergeChatFacts(seen: ChatFacts, next: ChatFacts): ChatFacts {
  const thread = next.thread ?? seen.thread;
  return {
    thread,
    version: next.version ?? seen.version,
    model: next.model ?? seen.model,
    access: next.access ?? seen.access,
    lost: next.lost && thread === null,
  };
}

/** What the panel reads a run's facts from. `session` is null while it is being read. */
export type RunFactsInput = {
  readonly detail: Pick<RunDetail, 'run' | 'request' | 'steps' | 'agents'>;
  readonly session: CloudSession | null;
  readonly chat: ChatFacts;
  /**
   * Whether the run's chat is open, so what its conversation says can come: its tab is in front.
   * Behind another tab, it is not read until the person opens it.
   */
  readonly chatOpen: boolean;
  readonly now: number;
};

/**
 * Where what the conversation says stands: known, still to come, or never to come (the session
 * never ran, or its conversation was not kept).
 */
type Standing = 'known' | 'pending' | 'never-ran' | 'lost';

function standingOf(session: CloudSession | null, chat: ChatFacts): Standing {
  if (chat.thread !== null) return 'known';
  if (session !== null && neverRan(session)) return 'never-ran';
  return chat.lost ? 'lost' : 'pending';
}

/** Whether a session ended before its host came up: nothing of it ever ran. */
export function neverRan(session: Pick<CloudSession, 'status' | 'hostUrl'>): boolean {
  return isEnded(session.status) && !hadConversation(session);
}

/** Whether the run can still say more: its session is starting or running. */
function mayStillRun({ detail, session }: RunFactsInput): boolean {
  return session === null ? isLive(detail.run) : !isEnded(session.status);
}

/** The agent that takes the run's first turn, by name: its session's, or its one step's. */
export function firstAgentOf(
  steps: RunDetail['steps'],
  session: Pick<CloudSession, 'origin'> | null,
): string | null {
  return (
    session?.origin?.agent ?? steps.find((step) => step.kind === 'orchestrator')?.agent ?? null
  );
}

/** The agent of the run's team named `name`, as its file says; undefined when none is. */
export function agentNamed(agents: readonly RunAgent[], name: string | null): RunAgent | undefined {
  return agents.find((agent) => agent.name === name);
}

const capitalised = (word: string) => word.slice(0, 1).toUpperCase() + word.slice(1);

/**
 * A model as a person names it, from its id: `claude-opus-5-5` is Claude Opus 5.5, with a date
 * dropped and a long context said, and `gpt-5.5-codex` is GPT-5.5-Codex. Any other id (an alias, a
 * model of one's own) is said as it is written.
 */
export function modelName(slug: string): string {
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/i.exec(slug);
  if (claude) {
    const [, family, major, minor, long] = claude;
    const version = minor === undefined ? major : `${major}.${minor}`;
    return `Claude ${capitalised(family.toLowerCase())} ${version}${long ? ' (1M context)' : ''}`;
  }
  if (/^gpt-\d/i.test(slug)) {
    return slug
      .split('-')
      .map((part, at) => (at === 0 ? 'GPT' : capitalised(part)))
      .join('-');
  }
  return slug;
}

/**
 * Whether a model a file asks for is the one that ran: the same id, or a family's alias (`opus`)
 * for a model of it, whatever its date or its context.
 */
export function sameModel(asked: string, ran: string): boolean {
  const plain = (slug: string) =>
    slug
      .toLowerCase()
      .replace(/\[1m\]$/, '')
      .replace(/-\d{8}$/, '');
  return plain(asked) === plain(ran) || plain(ran).split('-').includes(plain(asked));
}

/** Where a name is listed: the host's own, else the one its id reads as. */
function namedIn(chat: ChatFacts): (slug: string) => string {
  return (slug) => (chat.model?.slug === slug ? chat.model.name : modelName(slug));
}

/** What marks a model as what was requested, until a turn says what it ran on. */
const REQUESTED = 'requested';

function modelFact(input: RunFactsInput, standing: Standing): Fact | null {
  const { detail, session, chat } = input;
  const { thread } = chat;
  const name = namedIn(chat);
  const agent = agentNamed(detail.agents, firstAgentOf(detail.steps, session));
  const fact = (value: string | null, title?: string): Fact => ({
    id: 'model',
    label: 'Model',
    value,
    title,
  });

  const ran = thread?.ranOn[0];
  if (ran !== undefined) {
    const unset =
      agent?.model === null ? ` ${agent.file} names none, so this is the harness’s default.` : '';
    return fact(name(ran), `${ran}, as its last turn reported.${unset}`);
  }
  const setTo = thread?.setTo?.model;
  if (setTo !== undefined) {
    return fact(`${name(setTo)} · ${REQUESTED}`, `${setTo}: no turn has reported its model yet.`);
  }
  if (agent && agent.model !== null) {
    return fact(`${name(agent.model)} · ${REQUESTED}`, `${agent.file} asks for ${agent.model}.`);
  }
  if (agent && session) {
    return fact(`${HARNESS_NAMES[session.harness]}’s default`, `${agent.file} names no model.`);
  }
  return standing === 'pending' ? fact(null) : null;
}

/** The model sentences: when what was asked for is not what ran, and when it changed. */
function modelNotes({ detail, session, chat }: RunFactsInput): string[] {
  const [ran, ...earlier] = chat.thread?.ranOn ?? [];
  if (ran === undefined) return [];
  const name = namedIn(chat);
  const notes: string[] = [];
  const agent = agentNamed(detail.agents, firstAgentOf(detail.steps, session));
  const asked = agent?.model ?? null;
  if (agent && asked !== null && !sameModel(asked, ran)) {
    notes.push(`${agent.file} asks for ${name(asked)}.`);
  }
  const setTo = chat.thread?.setTo?.model;
  if (setTo !== undefined && !sameModel(setTo, ran) && !(asked && sameModel(asked, setTo))) {
    notes.push(`Its last turn was set to ${name(setTo)}.`);
  }
  if (earlier.length > 0) {
    notes.push(`Earlier turns ran on ${earlier.map(name).join(' and ')}.`);
  }
  return notes;
}

/** The ids a model's thinking level goes under in a thread's options. */
const LEVEL_OPTIONS: ReadonlySet<string> = new Set([
  'effort',
  'reasoningEffort',
  'reasoning',
  'reasoning_effort',
  'variant',
  'thinking_level',
  'thought_level',
  'thinking',
]);

const LEVEL_WORDS = { xhigh: 'Extra High' } satisfies Readonly<Record<string, string>>;
const SPEED_WORDS = {
  default: 'Standard',
  priority: 'Fast',
  fast: 'Fast',
} satisfies Readonly<Record<string, string>>;

/** An option's value in words, as no host lists it any more. */
function optionWords(value: string | boolean, words: Readonly<Record<string, string>>): string {
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  if (Object.hasOwn(words, value)) return words[value];
  return capitalised(value.replaceAll(/[-_]+/g, ' '));
}

/** The host's listing of the thread's model, while it is the model the last turn was set to. */
function hostModelOf({ thread, model }: ChatFacts): HostModel | null {
  return model !== null && thread?.setTo?.model === model.slug ? model : null;
}

function effortFact(input: RunFactsInput, standing: Standing): Fact | null {
  const { chat } = input;
  const fact = (value: string | null, title?: string): Fact => ({
    id: 'effort',
    label: 'Effort',
    value,
    title,
  });
  if (standing !== 'known') return standing === 'pending' ? fact(null) : null;
  const unset = 'Nothing set a level, so it ran at the model’s default.';
  const host = hostModelOf(chat);
  if (host) {
    if (host.effort === null) return null;
    if (host.effort.chosen) return fact(host.effort.label);
    // What the harness lists as the default is its list's word, not what the CLI was told: said
    // only beside the fact, never as it.
    const { label } = host.effort;
    const listed = /^default$/i.test(label)
      ? ''
      : ` Its harness lists ${label} as this model’s default.`;
    return fact('Default', `${unset}${listed}`);
  }
  const option = chat.thread?.setTo?.options.find(({ id }) => LEVEL_OPTIONS.has(id));
  if (option) return fact(optionWords(option.value, LEVEL_WORDS));
  if (chat.thread?.setTo) return fact('Default', unset);
  return mayStillRun(input) ? fact(null) : null;
}

/**
 * Its speed. A model that offers one speed alone runs at Standard. Once the session has ended, a
 * page that did not follow it live knows it only when the thread set one, since only a host lists
 * what a model offers.
 */
function speedFact(input: RunFactsInput, standing: Standing): Fact | null {
  const { chat } = input;
  const fact = (value: string | null, title?: string): Fact => ({
    id: 'speed',
    label: 'Speed',
    value,
    title,
  });
  if (standing === 'never-ran' || standing === 'lost') return null;
  const host = hostModelOf(chat);
  if (host) {
    return host.speed === null
      ? fact('Standard', 'This model offers no other speed.')
      : fact(host.speed);
  }
  const options = chat.thread?.setTo?.options ?? [];
  const tier = options.find(({ id }) => id === 'serviceTier');
  if (tier) return fact(optionWords(tier.value, SPEED_WORDS));
  const fast = options.find(({ id }) => id === 'fastMode');
  if (fast) return fact(fast.value === true ? 'Fast' : 'Standard');
  return mayStillRun(input) ? fact(null) : null;
}

function ultracodeFact({ chat }: RunFactsInput): Fact | null {
  const host = hostModelOf(chat);
  const on = host
    ? host.ultracode
    : chat.thread?.setTo?.options.some(({ id, value }) => id === 'ultracode' && value === true);
  return on ? { id: 'ultracode', label: 'Ultracode', value: 'On' } : null;
}

function accessFact({ chat }: RunFactsInput, standing: Standing): Fact | null {
  const fact = (value: string | null, title?: string): Fact => ({
    id: 'access',
    label: 'Access',
    value,
    title,
  });
  if (chat.access) return fact(chat.access.label, chat.access.description);
  return standing === 'pending' ? fact(null) : null;
}

const present = (facts: ReadonlyArray<Fact | null>): Fact[] =>
  facts.filter((fact): fact is Fact => fact !== null);

/** How an agent run ran: its harness, the model and its settings, and what it may do unasked. */
export function harnessFacts(input: RunFactsInput): Facts {
  const { session, chat } = input;
  const standing = standingOf(session, chat);
  const harness = session ? HARNESS_NAMES[session.harness] : null;
  return {
    facts: present([
      {
        id: 'harness',
        label: 'Harness',
        value: harness && chat.version ? `${harness} ${chat.version}` : harness,
      },
      modelFact(input, standing),
      effortFact(input, standing),
      speedFact(input, standing),
      ultracodeFact(input),
      accessFact(input, standing),
    ]),
    notes:
      standing === 'pending' && !input.chatOpen ? [CONVERSATION_AWAY_WORDS] : modelNotes(input),
  };
}

/** A count of tokens at a glance: `850`, `41.2k`, `1.3M`. */
export function tokensInWords(count: number): string {
  const short = (value: number) => String(Math.round(value * 10) / 10);
  if (count < 1000) return String(count);
  // 999,950 and above rounds to a thousand thousands.
  return count < 999_950 ? `${short(count / 1000)}k` : `${short(count / 1_000_000)}M`;
}

const exactTokens = (count: number) => count.toLocaleString('en-US');

function tokenFacts(input: RunFactsInput, standing: Standing): Array<Fact | null> {
  const { chat } = input;
  const fact = (id: FactId, label: string, value: string | null, title?: string): Fact => ({
    id,
    label,
    value,
    title,
  });
  const tokens = chat.thread?.tokens ?? null;
  if (tokens === null) {
    // Reported as a turn ends, so a run that has ended without any never will.
    const ended = standing === 'known' && !mayStillRun(input);
    if (ended && chat.thread?.turns === 0) return [];
    const value = ended ? 'Not reported' : null;
    return [fact('input', 'Input tokens', value), fact('output', 'Output tokens', value)];
  }
  const said = (count: number) => `${tokens.atLeast ? 'At least ' : ''}${tokensInWords(count)}`;
  const partly = tokens.atLeast ? ' A turn did not report all it used.' : '';
  return [
    fact(
      'input',
      'Input tokens',
      said(tokens.input),
      `${exactTokens(tokens.input)}, of which ${exactTokens(tokens.cached)} were read from the cache. Counts the turns that have ended.${partly}`,
    ),
    fact(
      'output',
      'Output tokens',
      said(tokens.output),
      `${exactTokens(tokens.output)}. Counts the turns that have ended.${partly}`,
    ),
  ];
}

function contextFact(input: RunFactsInput, standing: Standing): Fact | null {
  const fact = (value: string | null, title?: string): Fact => ({
    id: 'context',
    label: 'Context',
    value,
    title,
  });
  const context = input.chat.thread?.context ?? null;
  if (context === null) return standing === 'pending' || mayStillRun(input) ? fact(null) : null;
  return context.max === null
    ? fact(tokensInWords(context.used))
    : fact(
        `${tokensInWords(context.used)} of ${tokensInWords(context.max)}`,
        `${exactTokens(context.used)} of the model’s ${exactTokens(context.max)} tokens, as last reported.`,
      );
}

/** What an agent run used: its turns, its tokens, and its cost when one was reported. */
export function usageFacts(input: RunFactsInput): Facts {
  const { detail, session, chat, now } = input;
  const { thread } = chat;
  const standing = standingOf(session, chat);
  const cost = costInWords(detail.run.costUsd);
  const always: Array<Fact | null> = [
    cost === null ? null : { id: 'cost', label: 'Cost', value: cost },
    detail.request && detail.request.budget === null
      ? { id: 'budget', label: 'Budget', value: 'None', title: 'Nothing caps what it spends.' }
      : null,
  ];
  if (standing === 'never-ran') return { facts: present(always), notes: [] };
  if (standing === 'lost') return { facts: present(always), notes: [CONVERSATION_LOST_WORDS] };

  const since = thread?.worked.runningSince ?? null;
  const running = since === null ? 0 : Math.max(0, now - Date.parse(since));
  const worked = thread && thread.turns > 0 ? thread.worked.endedMs + running : null;
  return {
    facts: present([
      {
        id: 'turns',
        label: 'Turns',
        value: thread ? String(thread.turns) : null,
        title: 'A turn is its work on one message: its request, a follow-up, or an agent’s report.',
      },
      worked === null && standing === 'known' && !mayStillRun(input)
        ? null
        : {
            id: 'worked',
            label: 'Working time',
            value: worked === null ? null : durationInWords(worked),
            title: 'How long its turns took together. The run also waits between them.',
          },
      ...tokenFacts(input, standing),
      contextFact(input, standing),
      thread && thread.subagents > 0
        ? { id: 'subagents', label: 'Subagents', value: String(thread.subagents) }
        : null,
      ...always,
    ]),
    notes: [],
  };
}

/**
 * Under how an agent run ran while its chat is behind another tab: the rest comes from its
 * conversation, which is read only once its tab is opened.
 */
export const CONVERSATION_AWAY_WORDS =
  'Its conversation says the rest of how it ran. Open the Conversation tab to read it.';

/** An agent run whose conversation was not kept: what it used went with it. */
export const CONVERSATION_LOST_WORDS =
  'This run’s conversation can’t be read, so its model and what it used aren’t known.';

/** Under the agents a run dispatched: each has a conversation of its own, which Usage does not read. */
export const DISPATCHED_NOT_COUNTED_WORDS = 'Usage doesn’t count what these agents used.';

/** What a file asks an agent to run on, beside its report: what it ran on is not known here. */
export function askedModelWords({ file, model }: RunAgent): string {
  return model === null
    ? `${file} names no model, so it was given the harness’s default.`
    : `${file} asks for ${modelName(model)}.`;
}

/** Where an agent run works: one row of it, some a link. */
export type Place = {
  readonly id: 'repository' | 'commit' | 'checkout';
  /** What it names; null while the session is being read. */
  readonly name: string | null;
  readonly note?: string;
  readonly title?: string;
  /** Its page on GitHub, when it names one this build can link to. */
  readonly url: string | null;
  /** Whether it is written as code (a commit). */
  readonly code: boolean;
};

/** A repository's page on GitHub, where the runner clones it from; null for any other text. */
export function gitHubUrl(repository: string | null): string | null {
  return repository !== null &&
    /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(repository)
    ? `https://github.com/${repository}`
    : null;
}

/** A commit as it is shown: its first seven characters. */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/**
 * Where an agent run works: its repository, and the commit its event named, else the default
 * branch it started from (which commit that was is not recorded), or the empty folder of a run
 * with no repository. A run that never started checked nothing out.
 */
export function placesOf(session: CloudSession | null, run: Pick<RunSummary, 'item'>): Place[] {
  const place = (id: Place['id'], name: string | null, more: Partial<Place> = {}): Place => ({
    id,
    name,
    url: null,
    code: false,
    ...more,
  });
  if (session === null) {
    return [
      place('repository', null),
      place(run.item?.kind === 'pr' ? 'commit' : 'checkout', null),
    ];
  }
  const { repository, origin } = session;
  const repositoryUrl = gitHubUrl(repository);
  const places = [
    place('repository', repositoryWords(repository), {
      title: repositoryTitle(repository),
      url: repositoryUrl,
    }),
  ];
  if (origin?.kind === 'automation') {
    const sha = origin.item.headSha;
    const known = /^[0-9a-f]{40}$/.test(sha);
    places.push(
      place('commit', known ? shortSha(sha) : sha, {
        note: 'Commit',
        title: `Commit ${sha}, which the run checks out`,
        url: known && repositoryUrl ? `${repositoryUrl}/commit/${sha}` : null,
        code: true,
      }),
    );
  } else if (!neverRan(session)) {
    places.push(
      repository === null
        ? place('checkout', 'Empty folder')
        : place('checkout', 'Default branch', {
            title: 'It starts from the default branch. Which commit that was is not recorded.',
          }),
    );
  }
  return places;
}

/** A moment of a run, named for what happened then. */
export type Moment = {
  readonly id: 'requested' | 'started' | 'ended';
  readonly label: string;
  readonly at: string;
};

/**
 * When a run started and ended. One that has not started, or never did (its session ended before
 * it ran), says when it was asked for instead.
 */
export function momentsOf(
  run: Pick<RunSummary, 'createdAt' | 'startedAt' | 'finishedAt'>,
  session: Pick<CloudSession, 'status' | 'hostUrl'> | null,
): Moment[] {
  const started = session !== null && neverRan(session) ? null : run.startedAt;
  const moments: Moment[] = [
    started === null
      ? { id: 'requested', label: 'Requested', at: run.createdAt }
      : { id: 'started', label: 'Started', at: started },
  ];
  if (run.finishedAt !== null) moments.push({ id: 'ended', label: 'Ended', at: run.finishedAt });
  return moments;
}

/**
 * How an automation run's agent steps ran, together: the models their turns reported, the agents
 * they ran as, their turns, and what the run cost. Each step's own are in its
 * trace. A step no turn has reported on says nothing: its model is only its file's so far.
 */
export function stepsFacts(steps: readonly StepSummary[], run: Pick<RunSummary, 'costUsd'>): Facts {
  const agentSteps = steps.filter((step) => step.kind === 'agent');
  const reported = agentSteps.filter((step) => step.turn !== null);
  const unique = (values: ReadonlyArray<string | null>) => [
    ...new Set(values.filter((value): value is string => value !== null)),
  ];
  const models = unique(reported.map((step) => step.model)).map(modelName);
  const agents = unique(
    agentSteps.flatMap((step) => (step.startedAt === null ? [] : [step.agent])),
  );
  const turns = agentSteps
    .flatMap((step) => [step.turn?.turns ?? null, ...step.previous.map((past) => past.turns)])
    .filter((count): count is number => count !== null);
  const cost = costInWords(run.costUsd);
  const list = (id: FactId, one: string, many: string, values: string[]): Fact | null =>
    values.length === 0
      ? null
      : { id, label: values.length === 1 ? one : many, value: values.join(', ') };
  return {
    facts: present([
      list('model', 'Model', 'Models', models),
      list('agent', 'Agent', 'Agents', agents),
      turns.length === 0
        ? null
        : {
            id: 'turns',
            label: 'Turns',
            value: String(turns.reduce((sum, count) => sum + count, 0)),
            title: 'Of every agent step, retries included.',
          },
      cost === null ? null : { id: 'cost', label: 'Cost', value: cost },
    ]),
    notes: [],
  };
}
