import {
  messageForFactoryProblem,
  messageForSave,
  messagesForFactoryChange,
} from './factoryMessages';
import type {
  ConnectionReadiness,
  ContinueRefusal,
  CreateRefusal,
  FillRefusal,
  Harness,
  Need,
  ReadinessItem,
} from './factoryOnboarding';
import { MODEL_KEY_STATE_WORDS, MODEL_KEY_WORDS } from './modelKeys';
import type { ModelKeyState } from './modelKeys';
import { messageForRefusal } from './refusal';
import type { Refusal } from './refusal';

/** What New factory's onboarding says, for each step's refusal, each answer and each fact. */

/** What happens to the pull request in each of GitHub's pull request events, after "A pull request is". */
const PULL_REQUEST_HAPPENINGS: Record<string, string> = {
  pull_request_opened: 'opened',
  pull_request_ready: 'marked ready',
  pull_request_reopened: 'reopened',
  pull_request_synchronized: 'updated with new commits',
  pull_request_labeled: 'labelled',
  pull_request_review_requested: 'sent for review',
  pull_request_merged: 'merged',
  pull_request_closed: 'closed without merging',
};

const PROVIDER_NAMES: Record<string, string> = { github: 'GitHub', slack: 'Slack' };

/** Words joined as a person lists alternatives: "a", "a or b", "a, b or c". */
function orList(words: readonly string[]): string {
  const last = words.at(-1) ?? '';
  return words.length < 2 ? last : `${words.slice(0, -1).join(', ')} or ${last}`;
}

/**
 * The starts as what happens, each said once: one provider's pull request events in one sentence
 * ("A pull request is opened, marked ready or reopened"), in the order the first of them comes,
 * and an event this build does not know named as its provider sends it.
 */
export function startsWords(
  starts: ReadonlyArray<{ provider: string; event: string }>,
): Array<{ provider: string; words: string }> {
  // A provider's pull request events gather in one entry, whose words wait until all are known.
  const happenings = new Map<string, string[]>();
  const said: Array<{ provider: string; words: string | null }> = [];
  for (const { provider, event } of starts) {
    const happening = provider === 'github' ? PULL_REQUEST_HAPPENINGS[event] : undefined;
    if (happening !== undefined) {
      const listed = happenings.get(provider);
      if (listed === undefined) {
        happenings.set(provider, [happening]);
        said.push({ provider, words: null });
      } else if (!listed.includes(happening)) {
        listed.push(happening);
      }
      continue;
    }
    const words = `${PROVIDER_NAMES[provider] ?? provider} sends ${event}`;
    if (!said.some((each) => each.words === words)) said.push({ provider, words });
  }
  return said.map(({ provider, words }) => ({
    provider,
    words: words ?? `A pull request is ${orList(happenings.get(provider) ?? [])}`,
  }));
}

/** The ways in that every factory has, beside its starts. */
export const entryPointWords = {
  session: 'A new session in Consola',
  slack: 'A mention in Slack',
} as const;

/** Why a step cannot be left yet. */
export function continueRefusalWords(reason: ContinueRefusal): string {
  switch (reason.kind) {
    case 'origin-missing':
      return 'Pick a template, or start from scratch.';
    case 'factory-invalid':
      return reason.problems.map(messageForFactoryProblem).join(' ');
  }
}

/** Why the factory was not made, in one line. */
export function createRefusalWords(reason: CreateRefusal): string {
  const { name, alias, team, form } = messagesForFactoryChange(reason);
  return name ?? alias ?? team ?? form ?? 'The factory wasn’t made. Try again.';
}

function problemsWord(count: number): string {
  return count === 1 ? '1 problem' : `${count} problems`;
}

/** Why the new factory's files were not saved. The factory itself is made either way. */
export function fillRefusalWords(reason: FillRefusal): string {
  switch (reason.kind) {
    case 'invalid':
      return `The factory is made, but its files have ${problemsWord(reason.issues.length)}, so they weren’t saved. Open its definition to fix them.`;
    case 'version-moved':
      return 'The factory is made, and its files were saved meanwhile, perhaps by an earlier try. Open its definition to see them.';
    case 'name-taken':
    case 'alias-taken':
      return `The factory is made, but its files weren’t saved: their factory.yml gives it ${reason.kind === 'name-taken' ? 'a name' : 'an alias'} another factory has. Open its definition to change it.`;
    default:
      return `The factory is made, but its files weren’t saved. ${messageForSave(reason)}`;
  }
}

/** Each line's name on the Ready screen. */
export const READINESS_LABELS = {
  github: 'GitHub',
  slack: 'Slack',
  modelKey: (harness: Harness) => `${MODEL_KEY_WORDS[harness].label} key`,
};

function repositoriesWords(repositories: readonly string[]): string {
  const [only, ...others] = repositories;
  if (only === undefined) return 'Connected, no repository chosen';
  if (others.length === 0) return `Connected, working in ${only}`;
  return `Connected, ${repositories.length} repositories`;
}

export function githubReadinessWords(
  state: ConnectionReadiness,
  required: boolean,
  repositories: readonly string[],
): string {
  switch (state) {
    case 'connected':
      return repositoriesWords(repositories);
    case 'skipped':
      return required ? 'Skipped: it can’t start work until GitHub is connected' : 'Skipped';
    case 'not-needed':
      return 'Not needed';
    case 'unknown':
      return 'Couldn’t be checked';
  }
}

export function slackReadinessWords(state: ConnectionReadiness, required: boolean): string {
  switch (state) {
    case 'connected':
      return 'Connected';
    case 'skipped':
      return required ? 'Skipped: it can’t take requests until its Slack app is set up' : 'Skipped';
    case 'not-needed':
      return 'Not needed';
    case 'unknown':
      return 'Couldn’t be checked';
  }
}

export function modelKeyReadinessWords(state: ModelKeyState | 'unknown', harness: Harness): string {
  if (state === 'unknown') return 'Couldn’t be checked';
  return MODEL_KEY_STATE_WORDS[state](MODEL_KEY_WORDS[harness].label, null);
}

// ---- The screens: each step's title and lede, its controls' words, and the previews' text ----

/** The progress bar's name, for a screen reader. */
export const PROGRESS_LABEL = 'Factory setup';

export function progressWords(at: number, of: number): string {
  return `Step ${at} of ${of}`;
}

export const ACTION_WORDS = {
  continue: 'Continue',
  back: 'Back',
  skip: 'Skip for now',
  skipIntro: 'Skip',
  replayIntro: 'Replay intro',
  create: 'Create factory',
  createWithoutKey: 'Create without key',
  creating: 'Creating…',
  filling: 'Adding its files…',
  retry: 'Try again',
  close: 'Close',
  startSession: 'Start a session',
  startFirstSession: 'Start your first session',
  openSessionAnyway: 'Open New session anyway',
  openDefinition: 'Open its definition',
  openOverview: 'Open Overview',
  skipToWorkspace: 'Skip to workspace',
  goToOverview: 'Go to Overview',
} as const;

/** The intro's three slides, on a person's first factory. */
export const INTRO_SLIDES = [
  {
    id: 'team',
    title: 'A factory is a team of agents',
    lede: 'An orchestrator leads it. It takes each request, hands parts of it to the other agents, and answers when the work is done.',
  },
  {
    id: 'where',
    title: 'It works where your team works',
    lede: 'Pull requests on GitHub, mentions in Slack, and sessions you start here in Consola.',
  },
  {
    id: 'sandbox',
    title: 'Every run gets its own sandbox',
    lede: 'A fresh machine with your code checked out, running on your workspace’s model keys. Nothing runs on your computer.',
  },
] as const;

/** The intro's preview: a team, the places work comes from, and a run's sandbox. */
export const INTRO_TEAM = [
  { name: 'orchestrator', description: 'Takes the request', agentType: 'ORCHESTRATOR' },
  { name: 'reviewer', description: 'Reads the change', agentType: 'REVIEW' },
  { name: 'fixer', description: 'Writes the fix', agentType: 'IMPLEMENT' },
] as const;

export const INTRO_PLACES = [
  { service: 'github', title: 'A pull request is opened', detail: 'sprocket/catalog-portal #42' },
  { service: 'slack', title: '@release-helper, is main green?', detail: '#catalog in Slack' },
  { service: 'consola', title: 'A new session', detail: 'Started here, private to you' },
] as const;

export const SANDBOX_WORDS = {
  label: 'Sandbox',
  checkout: 'sprocket/catalog-portal',
  key: 'Your workspace’s model key',
} as const;

export const GOAL_TITLE = 'What should your factory do?';
export const GOAL_FIRST_TITLE = 'What should your first factory do?';
export const GOAL_LEDE =
  'Start from a template and make it yours later, or start from scratch. Every template is plain files you can change.';
export const GOAL_FIRST_LEDE =
  'A factory is a team of coding agents that runs in cloud sandboxes. Pick a template to get value right away, or start from plain files.';
export const HOW_FACTORIES_WORK = 'How factories work';
export const HIDE_PRIMER = 'Hide primer';
export const PRIMER_POINTS = [
  '1. An orchestrator leads specialist agents (review, implement) defined in plain markdown files.',
  '2. Work arrives from GitHub pull requests, Slack mentions, or sessions you start here.',
  '3. Each run boots an isolated cloud sandbox with your repo and your workspace’s model key.',
] as const;
export const INLINE_FACTORY_NAME_LABEL = 'Factory name';
export function inlineTeamNote(teamName: string): string {
  return `(owned by ${teamName})`;
}
export const GOAL_SEARCH_LABEL = 'Find a template';
export const GOAL_SEARCH_PLACEHOLDER = 'Search templates…';
export const GOAL_LIST_LABEL = 'Templates';
export const COMING_SOON = 'Coming soon';
export const DESCRIBED_WORDS = {
  name: 'Describe it to an agent',
  summary: 'Say what you need, and an agent writes the files',
} as const;
export const TEMPLATES_LOADING_WORDS = 'Loading templates…';

export function noGoalMatches(query: string): string {
  return `No template matches “${query}”. Start from scratch works for anything.`;
}

export function templatesUnreadWords(refusal: Refusal): string {
  return refusal.kind === 'unavailable'
    ? 'The templates didn’t load. Start from scratch still works.'
    : messageForRefusal(refusal);
}

/** The goal's preview headings. */
export const HOW_IT_WORKS = 'How it works';
export const NEEDS_LABEL = 'What it needs';
export const NEED_WORDS: Record<Exclude<Need, 'unused'>, string> = {
  required: 'Required',
  optional: 'Optional',
};

/** An agent's kind, said under its name where its file gives no description. */
export const AGENT_TYPE_WORDS: Record<string, string> = {
  ORCHESTRATOR: 'Orchestrator',
  TRIAGE: 'Triage',
  SPEC: 'Spec',
  IMPLEMENT: 'Implements',
  REVIEW: 'Reviews',
  VERIFY: 'Verifies',
  CUSTOM: 'Agent',
};

export const GITHUB_TITLE = 'Connect GitHub';

export function githubLede(need: Need, factoryName: string): string {
  return need === 'required'
    ? `${factoryName} works on your code, so it needs GitHub: Consola’s GitHub App lets its runs read the repositories you pick and open pull requests.`
    : 'Connect GitHub so its runs can read your code and open pull requests. You can do this later.';
}

export const GITHUB_CARD_NAME = 'GitHub';
export const GITHUB_WHO_LABEL = 'Who installs Consola’s GitHub App?';
export const GITHUB_WHO = {
  me: {
    name: 'I do',
    detail: 'You sign in to GitHub in a new tab and pick an account or organization you own.',
  },
  someone: {
    name: 'Someone else',
    detail: 'Send the install link to an owner of your GitHub organization.',
  },
} as const;
export const CONNECT_GITHUB = 'Connect GitHub';
export const GITHUB_WAITING =
  'Finish in GitHub’s tab, then come back here. This page checks again as you return.';
export const CHECK_AGAIN = 'Check again';
export const TRY_AGAIN = 'Try again';
export const COPY_INSTALL_LINK = 'Copy the install link';
export const INSTALL_LINK_COPIED = 'Copied. Send it to an owner of your GitHub organization.';
export const COPY_REFUSED = 'The browser didn’t allow copying.';
export const SOMEONE_ELSE_THEN =
  'Once they’ve installed it, press Connect GitHub here and pick their organization.';
export const INVITE_ADMIN_TOGGLE = 'Invite them as admin';
export const INVITE_ADMIN_PLACEHOLDER = 'org-admin@company.com';
export const INVITE_ADMIN_SEND = 'Invite';
export const INVITE_ADMIN_SENDING = 'Inviting…';
export function invitedAdminWords(email: string, emailStatus: 'sent' | 'failed' | 'off'): string {
  return emailStatus === 'sent'
    ? `Invited ${email} as admin.`
    : `Invited ${email} as admin. Copy the invite link below to share it.`;
}
export const GITHUB_SKIP_CALLOUT_TITLE = 'Don’t have GitHub access right now?';
export function githubSkipCalloutBody(factoryName: string): string {
  return `You can skip this for now and finish creating ${factoryName}. Connect GitHub anytime from Overview or Settings.`;
}
export const SKIP_GITHUB_LINK = 'Skip GitHub for now';
export const GITHUB_MEMBER_WORDS =
  'Only an owner or admin of this workspace can connect GitHub. Ask one of them, or skip this for now.';
export const GITHUB_CONNECTED = 'Connected';

export function accountsWords(logins: readonly string[]): string {
  const [only, ...others] = logins;
  if (only === undefined) return 'Connected';
  return others.length === 0 ? `Connected to ${only}` : `Connected to ${logins.length} accounts`;
}

export const REPOSITORIES_LABEL = 'Repositories it works in';
export const REPOSITORY_SEARCH_PLACEHOLDER = 'Search repositories…';
export const NO_REPOSITORIES_YET =
  'Consola’s GitHub App covers no repository yet. Choose them on GitHub.';
export const CHOOSE_ON_GITHUB = 'Choose repositories on GitHub';
export const OPENS_GITHUB_TAB = ' (opens GitHub in a new tab)';
export const PRIVATE_REPOSITORY = 'Private';
/** The badge on the first repository picked, where a request from Slack works. */
export const SLACK_REPOSITORY_BADGE = 'Slack';

export function noRepositoryMatches(query: string): string {
  return `No repository matches “${query}”.`;
}

/** Where a request from Slack works: the first repository picked. */
export function firstRepositoryWords(picked: readonly string[]): string {
  const [first] = picked;
  return first === undefined
    ? 'Pick the repositories it may work in. A request from Slack works in the first one you pick.'
    : `A request from Slack works in ${first}, the first one you picked.`;
}

export function unlistedWords(account: string, why: 'gone' | 'unavailable'): string {
  return why === 'gone'
    ? `GitHub no longer has the installation on ${account}.`
    : `GitHub didn’t list ${account}’s repositories just now.`;
}

/** The GitHub step's preview: a review the factory posts. */
export const REVIEW_PREVIEW = {
  repository: 'sprocket/catalog-portal',
  number: '#42',
  title: 'Retry the price fetch',
  verb: 'reviewed',
  file: 'src/prices/fetch.ts',
  comment:
    'One thing before this merges: fetchPrices retries on every error, a 404 included. Retry only on timeouts and 5xx answers, or a missing product is fetched three times.',
  bot: 'bot',
} as const;

/** The factory's name in the previews before it has one. */
export const UNNAMED_FACTORY = 'Your factory';

export const DETAILS_TITLE = 'Name your factory';
export const DETAILS_LEDE =
  'Something your team will recognise in the sidebar. You can rename it later.';
export const NAME_LABEL = 'Name';
export const NAME_PLACEHOLDER = 'Releases';
/** The alias's field, under the name's; its rule under it is Settings' (`ALIAS_HINT`). */
export const ALIAS_LABEL = 'Alias';
export const ALIAS_PLACEHOLDER = 'releases';
export const TEAM_LABEL = 'Team';
export const CHOOSE_TEAM = 'Choose a team';

export function ownedByWords(teamName: string): string {
  return `${teamName} owns it. Its members see it and change it.`;
}

/**
 * A quiet line under the preview's tile, which moves only as the name crosses a length, so it
 * does not flicker as the person types.
 */
export function nameReaction(name: string, templateName: string | null): string {
  const trimmed = name.trim();
  const length = Array.from(trimmed).length;
  if (length === 0) return 'Every factory needs a name.';
  if (templateName !== null && trimmed === templateName) {
    return 'Keep the template’s name, or make it yours.';
  }
  if (length <= 3) return 'Short and to the point.';
  if (length <= 16) return 'Looks right at home in the sidebar.';
  if (length <= 32) return 'Says what it does.';
  return 'A long one. It still fits.';
}

export const MODEL_TITLE = 'Choose its harness';
export const MODEL_LEDE =
  'The coding agent its runs use. Each run uses your workspace’s own key for it.';
export const HARNESS_LABEL = 'Harness';
export const HARNESS_DETAIL: Record<Harness, string> = {
  claude: 'Anthropic’s coding agent',
  codex: 'OpenAI’s coding agent',
};
export const CODEX_NOTE =
  'On Codex, every agent runs Codex’s default model: the template’s models are Claude’s.';
export const KEYS_OFF = 'Model keys are off on this server, so no key can be saved here.';
export const KEYS_UNREAD = 'The model keys didn’t load, so their state isn’t shown.';

export function keyFieldLabel(harness: Harness): string {
  return `API key for ${MODEL_KEY_WORDS[harness].label}`;
}

export function keyHint(harness: Harness): string {
  return `${MODEL_KEY_WORDS[harness].words}. Saved for the whole workspace, kept sealed, never shown again.`;
}

export function askForKeyWords(harness: Harness): string {
  return `Ask an owner or admin to add a ${MODEL_KEY_WORDS[harness].label} key in Settings › Model keys. You can still create the factory.`;
}

export const KEY_NOT_ALLOWED = 'Only an owner or admin of the workspace can change model keys.';
export const SAVE_KEY = 'Save key';
export const SAVING_KEY = 'Saving…';
export const KEY_SAVED = 'Key saved';
export const MODEL_SKIP_CALLOUT_TITLE = 'Don’t have a key handy?';
export function modelSkipCalloutBody(factoryName: string, harness: Harness): string {
  return `You can still create ${factoryName} now and add a ${MODEL_KEY_WORDS[harness].label} key later in Settings or on Overview. Its files are ready to edit right away; runs unlock once a key is added.`;
}

/** The model step's preview: who runs, on what, and where. */
export const DEFAULT_MODEL_WORDS: Record<Harness, string> = {
  claude: 'Claude Code’s default model',
  codex: 'Codex’s default model',
};
const PROVIDERS: Record<Harness, string> = { claude: 'Anthropic', codex: 'OpenAI' };

export function sandboxLine(harness: Harness): string {
  return `Its own sandbox · your ${PROVIDERS[harness]} key`;
}

export const SLACK_TITLE = 'Set up its Slack app';

export function slackLede(need: Need, factoryName: string): string {
  return need === 'required'
    ? `${factoryName} takes its questions in Slack, so it needs its own Slack app: people mention it, and it answers in the thread.`
    : `Give ${factoryName} its own Slack app, so people can mention it in a channel and get an answer in the thread.`;
}

export const SLACK_WHO_LABEL = 'Who sets up its Slack app?';
export const SLACK_WHO = {
  me: { name: 'I do', detail: 'Three steps: create the app in Slack, paste its keys, add it.' },
  someone: {
    name: 'Someone else',
    detail: 'Send a link to its Settings to an owner or admin who can add apps to Slack.',
  },
} as const;
export const SLACK_MEMBER_WORDS =
  'Only an owner or admin of this workspace can set up its Slack app. Send one of them the link to its Settings, or skip this for now.';
export const SLACK_LOADING_WORDS = 'Loading its Slack app…';
export const COPY_SETTINGS_LINK = 'Copy the link to its Settings';
export const SETTINGS_LINK_COPIED =
  'Copied. Whoever opens it sets up the Slack app under Settings › Slack.';

/** The Slack step's preview: a thread where someone mentions the factory. */
export const SLACK_PREVIEW = {
  channel: '# catalog',
  person: 'Robin',
  question: 'can you look at sprocket/catalog-portal#42 before standup?',
  answer: 'On it. I’ll post the review on the pull request and reply here once it’s done.',
  app: 'App',
  time: '9:41',
} as const;

export function readyTitle(name: string, missingRequired = false, firstRun = false): string {
  if (firstRun && missingRequired) return `${name} is created`;
  return `${name} is ready`;
}

export function readyLede(missingRequired: boolean, firstRun = false): string {
  if (firstRun) {
    return missingRequired
      ? 'Its files are saved. Finish the highlighted item below to run your first cloud session, or explore its files now.'
      : 'Start your first session right now, or open its files to customize how its agents work.';
  }
  return missingRequired
    ? 'It’s made. A few things it needs are still missing; each line says where to finish it.'
    : 'Start a session with it, or open its files and make it yours.';
}

export const READY_OPTIONAL_LABEL = 'Optional next:';
export const READY_SLACK_ACTION = 'Set up Slack app';
export const READY_SLACK_QA_ACTION = 'Set up Slack app (recommended for Q&A)';
export const READY_INVITE_ACTION = 'Invite teammates';

export const READY_LIST_LABEL = 'What it has';

/** Where a line the Ready screen could not tick is finished. */
export function finishWords(item: ReadinessItem): string {
  switch (item.id) {
    case 'github':
      return 'Connect in Settings';
    case 'slack':
      return 'Set up in its Settings';
    case 'model-key':
      return 'Add in Settings';
  }
}

/** The preview's tile while the factory is being made. */
export const ASSEMBLING_WORDS = 'Making your factory…';
