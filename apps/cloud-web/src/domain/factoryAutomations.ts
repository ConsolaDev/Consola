import { checkAgentTeamFiles, parseAgentTeam } from '@consola/factory-spec';
import type {
  AgentType,
  ListFilter,
  TeamAgent,
  TeamAutomation,
  TeamTrigger,
  TeamTriggerFilter,
} from '@consola/factory-spec';
import type { FactoryFile } from './factories';
import { NAME_RULE, pathFor, skeletonFor } from './factoryKinds';
import { problemOf } from './factoryProblems';
import type { FactoryProblem } from './factoryProblems';

/*
 * A factory's automations, read from and written back to its files (`automations/<name>/automation.md`).
 *
 * The file stays the source of truth: every view and edit here reads the factory's version with
 * `@consola/factory-spec` (`parseAgentTeam`, `checkAgentTeamFiles`) — the very rules the API
 * enforces on save — and writes clean YAML frontmatter + Markdown back to the factory's files.
 *
 * Only `provider: github` with one of `GITHUB_PR_EVENTS` fires automatically in `cloud-api` today.
 * Any other trigger written by hand in `automation.md` is preserved on edit rather than silently
 * dropped, and marked clearly so the person always knows what runs live.
 */

export type GitHubPrEventId =
  | 'pull_request_opened'
  | 'pull_request_ready'
  | 'pull_request_reopened'
  | 'pull_request_synchronized'
  | 'pull_request_labeled'
  | 'pull_request_review_requested'
  | 'pull_request_merged'
  | 'pull_request_closed';

export type GitHubPrEventGroup = 'lifecycle' | 'activity' | 'outcome';

export type GitHubPrEventSpec = {
  readonly id: GitHubPrEventId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly group: GitHubPrEventGroup;
};

/** Every GitHub pull-request event `cloud-api` matches today, in lifecycle order. */
export const GITHUB_PR_EVENTS: readonly GitHubPrEventSpec[] = [
  {
    id: 'pull_request_opened',
    label: 'Pull request opened',
    shortLabel: 'Opened',
    description: 'When a new pull request is created.',
    group: 'lifecycle',
  },
  {
    id: 'pull_request_ready',
    label: 'Ready for review',
    shortLabel: 'Ready for review',
    description: 'When a draft pull request is marked ready.',
    group: 'lifecycle',
  },
  {
    id: 'pull_request_reopened',
    label: 'Pull request reopened',
    shortLabel: 'Reopened',
    description: 'When a closed pull request is opened again.',
    group: 'lifecycle',
  },
  {
    id: 'pull_request_synchronized',
    label: 'New commits pushed',
    shortLabel: 'Commits pushed',
    description: 'When new commits land on an open pull request.',
    group: 'activity',
  },
  {
    id: 'pull_request_labeled',
    label: 'Label added',
    shortLabel: 'Labeled',
    description: 'When a label is applied to a pull request.',
    group: 'activity',
  },
  {
    id: 'pull_request_review_requested',
    label: 'Review requested',
    shortLabel: 'Review requested',
    description: 'When a reviewer or team is requested on a pull request.',
    group: 'activity',
  },
  {
    id: 'pull_request_merged',
    label: 'Pull request merged',
    shortLabel: 'Merged',
    description: 'When a pull request merges into its base branch.',
    group: 'outcome',
  },
  {
    id: 'pull_request_closed',
    label: 'Closed without merging',
    shortLabel: 'Closed unmerged',
    description: 'When a pull request is closed without merging.',
    group: 'outcome',
  },
];

export const GITHUB_PR_EVENT_GROUPS: ReadonlyArray<{
  readonly id: GitHubPrEventGroup;
  readonly label: string;
}> = [
  { id: 'lifecycle', label: 'Creation & readiness' },
  { id: 'activity', label: 'Activity' },
  { id: 'outcome', label: 'Outcome' },
];

const GITHUB_PR_EVENT_BY_ID: ReadonlyMap<string, GitHubPrEventSpec> = new Map(
  GITHUB_PR_EVENTS.map((event) => [event.id, event]),
);

export function isGitHubPrEvent(event: string): event is GitHubPrEventId {
  return GITHUB_PR_EVENT_BY_ID.has(event);
}

export function gitHubPrEventSpec(event: string): GitHubPrEventSpec | undefined {
  return GITHUB_PR_EVENT_BY_ID.get(event);
}

export type SkipBotsOption = 'all' | 'self' | 'none';

export const SKIP_BOTS_OPTIONS: ReadonlyArray<{
  readonly value: SkipBotsOption;
  readonly label: string;
  readonly hint: string;
}> = [
  { value: 'all', label: 'Skip bots', hint: 'Ignore PRs authored by bots (default).' },
  { value: 'self', label: 'Skip Consola only', hint: 'Ignore only Consola’s own bot.' },
  { value: 'none', label: 'Include bots', hint: 'Run on bot-authored PRs too.' },
];

/** An agent listed in the factory, ready for the automation's target selector. */
export type FactoryAgentOption = {
  readonly name: string;
  readonly description: string;
  readonly agentType: AgentType;
  readonly harness?: 'claude' | 'codex';
  readonly model?: string;
  readonly hasIssues: boolean;
};

/** One automation file in the factory, whether valid or carrying problems. */
export type AutomationRecord = {
  readonly name: string;
  readonly path: string;
  readonly enabled: boolean;
  /** What `agent:` (or `worker:`) says in frontmatter, or null when left to the orchestrator. */
  readonly explicitAgent: string | null;
  /** The agent that takes the first turn, or null when unresolved (no orchestrator yet). */
  readonly resolvedAgent: string | null;
  readonly triggers: readonly TeamTrigger[];
  readonly prompt: string;
  readonly raw: string;
  /** Problems reported for this file by `checkAgentTeamFiles`. */
  readonly issues: readonly FactoryProblem[];
  /** True when the file's YAML/triggers could not be parsed cleanly into structured fields. */
  readonly parseError: boolean;
  /** True when at least one trigger matches a live `cloud-api` GitHub pull-request event. */
  readonly hasLiveTrigger: boolean;
};

/** Everything the Automations view reads from a factory version's files. */
export type FactoryAutomationsSnapshot = {
  readonly automations: readonly AutomationRecord[];
  readonly agents: readonly FactoryAgentOption[];
  readonly orchestrator: string | null;
  readonly repositories: readonly string[];
  readonly allIssues: readonly FactoryProblem[];
};

/** One structured filter over GitHub pull-request fields. */
export type TriggerFilterDraft = {
  readonly reposIn: readonly string[];
  readonly reposNotIn: readonly string[];
  readonly baseBranchesIn: readonly string[];
  readonly baseBranchesNotIn: readonly string[];
  readonly labelsIn: readonly string[];
  readonly labelsNotIn: readonly string[];
  readonly authorsIn: readonly string[];
  readonly authorsNotIn: readonly string[];
  readonly skipBots: SkipBotsOption;
};

/** One GitHub PR trigger group in the editor: one or more events sharing one filter. */
export type TriggerRuleDraft = {
  readonly id: string;
  readonly events: readonly GitHubPrEventId[];
  readonly filter: TriggerFilterDraft;
};

/** A hand-written non-GitHub (or unknown-event) trigger preserved losslessly across edits. */
export type CustomTriggerDraft = {
  readonly id: string;
  readonly provider: string;
  readonly event: string;
  readonly filter: TeamTriggerFilter;
};

/** The structured editor state for creating or editing one automation. */
export type AutomationEditorDraft = {
  readonly name: string;
  readonly enabled: boolean;
  /** Null means "use the factory's orchestrator" (omits `agent:` in frontmatter). */
  readonly agent: string | null;
  readonly rules: readonly TriggerRuleDraft[];
  readonly customTriggers: readonly CustomTriggerDraft[];
  readonly prompt: string;
};

export const EMPTY_FILTER: TriggerFilterDraft = {
  reposIn: [],
  reposNotIn: [],
  baseBranchesIn: [],
  baseBranchesNotIn: [],
  labelsIn: [],
  labelsNotIn: [],
  authorsIn: [],
  authorsNotIn: [],
  skipBots: 'all',
};

const AUTOMATION_PATH = /^automations\/([^/]+)\/automation\.md$/;
const AGENT_PATH = /^agents\/([^/]+)\/agent\.md$/;

const KNOWN_ACRONYMS = new Map<string, string>([
  ['api', 'API'],
  ['ci', 'CI'],
  ['cd', 'CD'],
  ['db', 'DB'],
  ['it', 'IT'],
  ['mcp', 'MCP'],
  ['pr', 'PR'],
  ['prs', 'PRs'],
  ['qa', 'QA'],
  ['sql', 'SQL'],
  ['ui', 'UI'],
]);

/** Turns a slug (`review-pull-requests`, `security-pr-check`) into readable sentence case. */
export function humanizeAutomationName(slug: string): string {
  const words = slug.split(/[-_]+/).flatMap((word) => {
    const trimmed = word.trim();
    return trimmed === '' ? [] : [trimmed];
  });
  if (words.length === 0) return slug;
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      const acronym = KNOWN_ACRONYMS.get(lower);
      if (acronym) return acronym;
      if (index === 0) return lower.charAt(0).toUpperCase() + lower.slice(1);
      return lower;
    })
    .join(' ');
}

/** First readable line of a Markdown prompt, stripped of basic inline marks, for a row preview. */
export function promptSummary(prompt: string, maxLength = 140): string {
  const lines = prompt.split(/\r?\n/).flatMap((raw) => {
    const line = raw.trim();
    return line !== '' && !line.startsWith('```') && !line.startsWith('---') ? [line] : [];
  });
  const picked = lines.find((line) => !line.startsWith('#')) ?? lines[0] ?? '';
  const plain = picked
    .replace(/^#+\s+/, '')
    .replace(/^[-*+]\s+/, '')
    .replaceAll(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replaceAll(/[`*_~]/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim();
  if (plain.length <= maxLength) return plain;
  return `${plain.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Splits an `automation.md` into its frontmatter lines (without fences) and body, if fenced. */
function splitRawFrontmatter(content: string): {
  lines: string[];
  body: string;
  openingEnd: number;
  closingStart: number;
  eol: '\r\n' | '\n';
} | null {
  const eol: '\r\n' | '\n' = content.includes('\r\n') ? '\r\n' : '\n';
  const rawLines = content.split(/\r?\n/);
  if (rawLines[0] !== '---') return null;
  const end = rawLines.indexOf('---', 1);
  if (end === -1) return null;
  return {
    lines: rawLines.slice(1, end),
    body: rawLines
      .slice(end + 1)
      .join('\n')
      .trim(),
    openingEnd: 1,
    closingStart: end,
    eol,
  };
}

/** Reads an explicit `agent:` or `worker:` scalar from frontmatter lines, or null if absent. */
function readExplicitAgent(content: string): string | null {
  const parts = splitRawFrontmatter(content);
  if (!parts) return null;
  for (const line of parts.lines) {
    const match = /^(?:agent|worker):[ \t]*(.+?)[ \t]*(?:#.*)?$/.exec(line);
    if (!match?.[1]) continue;
    const raw = match[1].trim();
    const unquoted =
      (raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))
        ? raw.slice(1, -1).trim()
        : raw;
    if (unquoted !== '') return unquoted;
  }
  return null;
}

/** Best-effort read of `enabled:` from frontmatter lines when full parsing failed. */
function readRawEnabled(content: string): boolean {
  const parts = splitRawFrontmatter(content);
  if (!parts) return true;
  for (const line of parts.lines) {
    const match = /^enabled:[ \t]*(true|false)(?:[ \t]*(?:#.*))?$/i.exec(line);
    if (match?.[1]) return match[1].toLowerCase() === 'true';
  }
  return true;
}

/** Whether a single trigger matches a live `cloud-api` GitHub pull-request event today. */
export function isLiveTrigger(trigger: TeamTrigger): boolean {
  return trigger.provider.toLowerCase() === 'github' && isGitHubPrEvent(trigger.event);
}

const SYNTHETIC_ORCHESTRATOR = 'synthetic-orchestrator-0000';

/**
 * Parses one automation file in isolation with synthetic agents so an automation whose only
 * problem is a missing/broken orchestrator or target agent still renders its triggers and prompt.
 */
function parseAutomationIsolated(
  file: FactoryFile,
  explicitAgent: string | null,
): TeamAutomation | null {
  const synthetic: FactoryFile[] = [
    {
      path: `agents/${SYNTHETIC_ORCHESTRATOR}/agent.md`,
      content: '---\ndescription: Synthetic\nagentType: ORCHESTRATOR\n---\nSynthetic.\n',
    },
  ];
  if (explicitAgent && explicitAgent !== SYNTHETIC_ORCHESTRATOR && NAME_RULE.test(explicitAgent)) {
    synthetic.push({
      path: `agents/${explicitAgent}/agent.md`,
      content: '---\ndescription: Synthetic\nagentType: CUSTOM\n---\nSynthetic.\n',
    });
  }
  const { team } = parseAgentTeam([...synthetic, file]);
  return team.automations[0] ?? null;
}

const byPath = (a: { path: string }, b: { path: string }) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

function buildAgentOption(agent: TeamAgent, hasIssues: boolean): FactoryAgentOption {
  const base = {
    name: agent.name,
    description: agent.description,
    agentType: agent.agentType,
    hasIssues,
  };
  if (agent.harness && agent.model) {
    return { ...base, harness: agent.harness, model: agent.model };
  }
  if (agent.harness) return { ...base, harness: agent.harness };
  if (agent.model) return { ...base, model: agent.model };
  return base;
}

/**
 * Reads every automation, agent and repository from a factory version's files.
 * Automations with validation issues stay listed with their problems so nothing vanishes.
 */
export function readFactoryAutomations(files: readonly FactoryFile[]): FactoryAutomationsSnapshot {
  const sorted = [...files].sort(byPath);
  const { team } = parseAgentTeam(sorted);
  const allIssues = checkAgentTeamFiles(sorted).map(problemOf);

  const parsedByName = new Map<string, TeamAutomation>(
    team.automations.map((automation) => [automation.name, automation]),
  );
  const readyAgents = new Map<string, TeamAgent>(team.agents.map((agent) => [agent.name, agent]));

  // Include agents with problems too, so selectors and diagnostics reflect every agent file.
  const agents: FactoryAgentOption[] = [];
  const seenAgents = new Set<string>();
  for (const agent of team.agents) {
    seenAgents.add(agent.name);
    const hasIssues = allIssues.some((issue) => issue.file === `agents/${agent.name}/agent.md`);
    agents.push(buildAgentOption(agent, hasIssues));
  }
  for (const file of sorted) {
    const match = AGENT_PATH.exec(file.path);
    if (!match?.[1] || seenAgents.has(match[1])) continue;
    seenAgents.add(match[1]);
    agents.push({
      name: match[1],
      description: '',
      agentType: 'CUSTOM',
      hasIssues: true,
    });
  }
  agents.sort((a, b) => {
    if (a.agentType === 'ORCHESTRATOR' && b.agentType !== 'ORCHESTRATOR') return -1;
    if (b.agentType === 'ORCHESTRATOR' && a.agentType !== 'ORCHESTRATOR') return 1;
    return a.name.localeCompare(b.name);
  });

  const orchestrator = team.orchestrator?.name ?? null;
  const automations: AutomationRecord[] = [];
  for (const file of sorted) {
    const match = AUTOMATION_PATH.exec(file.path);
    if (!match?.[1]) continue;
    const name = match[1];
    const issues = allIssues.filter((issue) => issue.file === file.path);
    const explicitAgent = readExplicitAgent(file.content);
    const parsed = parsedByName.get(name) ?? parseAutomationIsolated(file, explicitAgent);
    if (parsed) {
      const resolvedAgent =
        explicitAgent !== null
          ? readyAgents.has(explicitAgent)
            ? explicitAgent
            : null
          : orchestrator;
      automations.push({
        name,
        path: file.path,
        enabled: parsed.enabled,
        explicitAgent,
        resolvedAgent,
        triggers: parsed.triggers,
        prompt: parsed.prompt,
        raw: file.content,
        issues,
        parseError: false,
        hasLiveTrigger: parsed.triggers.some(isLiveTrigger),
      });
    } else {
      const split = splitRawFrontmatter(file.content);
      automations.push({
        name,
        path: file.path,
        enabled: readRawEnabled(file.content),
        explicitAgent,
        resolvedAgent: explicitAgent ?? orchestrator,
        triggers: [],
        prompt: split ? split.body : file.content.trim(),
        raw: file.content,
        issues,
        parseError: true,
        hasLiveTrigger: false,
      });
    }
  }

  return {
    automations,
    agents,
    orchestrator,
    repositories: team.repositories,
    allIssues,
  };
}

/** Converts a `factory-spec` trigger filter into the editor's flat draft shape. */
export function filterDraftOf(filter: TeamTriggerFilter): TriggerFilterDraft {
  return {
    reposIn: [...(filter.repos?.in ?? [])],
    reposNotIn: [...(filter.repos?.not_in ?? [])],
    baseBranchesIn: [...(filter.base_branches?.in ?? [])],
    baseBranchesNotIn: [...(filter.base_branches?.not_in ?? [])],
    labelsIn: [...(filter.labels?.in ?? [])],
    labelsNotIn: [...(filter.labels?.not_in ?? [])],
    authorsIn: [...(filter.authors?.in ?? [])],
    authorsNotIn: [...(filter.authors?.not_in ?? [])],
    skipBots: filter.skip_bots ?? 'all',
  };
}

function filterKey(filter: TriggerFilterDraft): string {
  return JSON.stringify({
    ri: filter.reposIn,
    rn: filter.reposNotIn,
    bi: filter.baseBranchesIn,
    bn: filter.baseBranchesNotIn,
    li: filter.labelsIn,
    ln: filter.labelsNotIn,
    ai: filter.authorsIn,
    an: filter.authorsNotIn,
    sb: filter.skipBots,
  });
}

/** How many active restrictions a filter rule applies beyond the default (`skip_bots: all`). */
export function filterCountOf(filter: TriggerFilterDraft): number {
  let count = 0;
  if (filter.reposIn.length > 0) count++;
  if (filter.reposNotIn.length > 0) count++;
  if (filter.baseBranchesIn.length > 0) count++;
  if (filter.baseBranchesNotIn.length > 0) count++;
  if (filter.labelsIn.length > 0) count++;
  if (filter.labelsNotIn.length > 0) count++;
  if (filter.authorsIn.length > 0) count++;
  if (filter.authorsNotIn.length > 0) count++;
  if (filter.skipBots !== 'all') count++;
  return count;
}

/** Short human summary of a filter's active restrictions, for schematics and rows. */
export function filterPillsOf(filter: TriggerFilterDraft): string[] {
  const pills: string[] = [];
  if (filter.reposIn.length > 0) pills.push(`repos: ${filter.reposIn.join(', ')}`);
  if (filter.reposNotIn.length > 0) pills.push(`not repos: ${filter.reposNotIn.join(', ')}`);
  if (filter.baseBranchesIn.length > 0) pills.push(`base: ${filter.baseBranchesIn.join(', ')}`);
  if (filter.baseBranchesNotIn.length > 0) {
    pills.push(`not base: ${filter.baseBranchesNotIn.join(', ')}`);
  }
  if (filter.labelsIn.length > 0) pills.push(`labels: ${filter.labelsIn.join(', ')}`);
  if (filter.labelsNotIn.length > 0) pills.push(`not labels: ${filter.labelsNotIn.join(', ')}`);
  if (filter.authorsIn.length > 0) pills.push(`authors: ${filter.authorsIn.join(', ')}`);
  if (filter.authorsNotIn.length > 0) {
    pills.push(`not authors: ${filter.authorsNotIn.join(', ')}`);
  }
  if (filter.skipBots === 'none') pills.push('includes bots');
  else if (filter.skipBots === 'self') pills.push('skip Consola bot');
  return pills;
}

/** Turns a parsed `AutomationRecord` into editable form state, grouping GitHub events by filter. */
export function editorDraftFromRecord(record: AutomationRecord): AutomationEditorDraft {
  const rulesByFilter = new Map<
    string,
    { events: GitHubPrEventId[]; filter: TriggerFilterDraft }
  >();
  const customTriggers: CustomTriggerDraft[] = [];

  for (const trigger of record.triggers) {
    if (trigger.provider.toLowerCase() === 'github' && isGitHubPrEvent(trigger.event)) {
      const filter = filterDraftOf(trigger.filter);
      const key = filterKey(filter);
      const existing = rulesByFilter.get(key);
      if (existing) {
        if (!existing.events.includes(trigger.event)) existing.events.push(trigger.event);
      } else {
        rulesByFilter.set(key, { events: [trigger.event], filter });
      }
    } else {
      customTriggers.push({
        id: `custom-${customTriggers.length + 1}`,
        provider: trigger.provider,
        event: trigger.event,
        filter: trigger.filter,
      });
    }
  }

  const rules: TriggerRuleDraft[] = [...rulesByFilter.values()].map((entry, index) => ({
    id: `rule-${index + 1}`,
    events: entry.events,
    filter: entry.filter,
  }));

  if (rules.length === 0 && customTriggers.length === 0) {
    rules.push({
      id: 'rule-1',
      events: ['pull_request_opened'],
      filter: EMPTY_FILTER,
    });
  }

  return {
    name: record.name,
    enabled: record.enabled,
    agent: record.explicitAgent,
    rules,
    customTriggers,
    prompt: record.prompt,
  };
}

/** A clean starting draft for "New automation", paused by default so nothing runs before review. */
export function blankAutomationDraft(existingNames: ReadonlySet<string>): AutomationEditorDraft {
  return {
    name: uniqueAutomationName('new-automation', existingNames),
    enabled: false,
    agent: null,
    rules: [
      {
        id: 'rule-1',
        events: ['pull_request_opened'],
        filter: EMPTY_FILTER,
      },
    ],
    customTriggers: [],
    prompt:
      'A pull request was opened. Read the diff and summarize what changed, highlight any risks or missing tests, and post your findings as a concise review comment.',
  };
}

/** Picks `base` if unused, else `base-2`, `base-3`, … while staying within the 63-char rule. */
export function uniqueAutomationName(base: string, existing: ReadonlySet<string>): string {
  const clean = base
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 63);
  const seed = clean !== '' && NAME_RULE.test(clean) ? clean : 'automation';
  if (!existing.has(seed)) return seed;
  for (let suffix = 2; suffix < 1000; suffix++) {
    const tail = `-${suffix}`;
    const candidate = `${seed.slice(0, 63 - tail.length)}${tail}`;
    if (!existing.has(candidate)) return candidate;
  }
  return seed;
}

/** Validates an automation's slug before saving. */
export function checkAutomationName(
  name: string,
  originalName: string | null,
  existingNames: ReadonlySet<string>,
): { ok: true } | { ok: false; message: string } {
  if (name === '') return { ok: false, message: 'Give the automation a name.' };
  if (!NAME_RULE.test(name)) {
    return {
      ok: false,
      message:
        'Use lowercase letters, numbers and dashes, starting with a letter or number (up to 63 characters).',
    };
  }
  if (name !== originalName && existingNames.has(name)) {
    return { ok: false, message: `An automation named “${name}” already exists in this factory.` };
  }
  return { ok: true };
}

/** Whether the editor holds at least one trigger event (GitHub or custom). */
export function draftTriggerCount(draft: AutomationEditorDraft): number {
  const gh = draft.rules.reduce((sum, rule) => sum + rule.events.length, 0);
  return gh + draft.customTriggers.length;
}

/** Whether two editor drafts represent the same configuration (for Save / Discard). */
export function isEditorDraftEqual(a: AutomationEditorDraft, b: AutomationEditorDraft): boolean {
  if (
    a.name !== b.name ||
    a.enabled !== b.enabled ||
    a.agent !== b.agent ||
    a.prompt.trim() !== b.prompt.trim() ||
    a.rules.length !== b.rules.length ||
    a.customTriggers.length !== b.customTriggers.length
  ) {
    return false;
  }
  for (let i = 0; i < a.rules.length; i++) {
    const ra = a.rules[i];
    const rb = b.rules[i];
    if (!ra || !rb) return false;
    if (ra.events.length !== rb.events.length) return false;
    if (ra.events.some((event, index) => event !== rb.events[index])) return false;
    if (filterKey(ra.filter) !== filterKey(rb.filter)) return false;
  }
  for (let i = 0; i < a.customTriggers.length; i++) {
    const ca = a.customTriggers[i];
    const cb = b.customTriggers[i];
    if (!ca || !cb) return false;
    if (
      ca.provider !== cb.provider ||
      ca.event !== cb.event ||
      JSON.stringify(ca.filter) !== JSON.stringify(cb.filter)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Formats a string as a safe YAML scalar: plain when clearly safe, double-quoted otherwise so
 * characters like `[bot]`, `*`, `:`, `#`, `@`, quotes, or YAML keywords (`true`, `null`, numbers)
 * round-trip through `yaml` identically.
 */
const YAML_PLAIN_SAFE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const YAML_RESERVED =
  /^(?:true|false|yes|no|on|off|null|~|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)$/i;

function yamlScalar(value: string): string {
  if (YAML_PLAIN_SAFE.test(value) && !YAML_RESERVED.test(value)) return value;
  const escaped = value
    .replaceAll('\\', String.raw`\\`)
    .replaceAll('"', String.raw`\"`)
    .replaceAll('\n', String.raw`\n`)
    .replaceAll('\r', String.raw`\r`)
    .replaceAll('\t', String.raw`\t`);
  return `"${escaped}"`;
}

function cleanStrings(items: readonly string[]): string[] {
  const result: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed !== '') result.push(trimmed);
  }
  return result;
}

function serializeListFilter(
  indent: string,
  key: string,
  included: readonly string[],
  excluded: readonly string[],
): string[] {
  const cleanIn = cleanStrings(included);
  const cleanNot = cleanStrings(excluded);
  if (cleanIn.length === 0 && cleanNot.length === 0) return [];
  if (cleanNot.length === 0) {
    return [`${indent}${key}:`, ...cleanIn.map((value) => `${indent}  - ${yamlScalar(value)}`)];
  }
  const lines = [`${indent}${key}:`];
  if (cleanIn.length > 0) {
    lines.push(`${indent}  in:`, ...cleanIn.map((value) => `${indent}    - ${yamlScalar(value)}`));
  }
  lines.push(
    `${indent}  not_in:`,
    ...cleanNot.map((value) => `${indent}    - ${yamlScalar(value)}`),
  );
  return lines;
}

function serializeFilter(filter: TeamTriggerFilter, indent: string): string[] {
  const lines: string[] = [
    ...serializeListFilter(indent, 'repos', filter.repos?.in ?? [], filter.repos?.not_in ?? []),
    ...serializeListFilter(
      indent,
      'base_branches',
      filter.base_branches?.in ?? [],
      filter.base_branches?.not_in ?? [],
    ),
    ...serializeListFilter(indent, 'labels', filter.labels?.in ?? [], filter.labels?.not_in ?? []),
    ...serializeListFilter(
      indent,
      'authors',
      filter.authors?.in ?? [],
      filter.authors?.not_in ?? [],
    ),
  ];
  if (filter.skip_bots && filter.skip_bots !== 'all') {
    lines.push(`${indent}skip_bots: ${filter.skip_bots}`);
  }
  return lines;
}

function listFilterFromDraft(
  included: readonly string[],
  excluded: readonly string[],
): ListFilter | undefined {
  const cleanIn = cleanStrings(included);
  const cleanNot = cleanStrings(excluded);
  if (cleanIn.length === 0 && cleanNot.length === 0) return undefined;
  const list: ListFilter = {};
  if (cleanIn.length > 0) list.in = cleanIn;
  if (cleanNot.length > 0) list.not_in = cleanNot;
  return list;
}

function teamFilterFromDraft(filter: TriggerFilterDraft): TeamTriggerFilter {
  const repos = listFilterFromDraft(filter.reposIn, filter.reposNotIn);
  const baseBranches = listFilterFromDraft(filter.baseBranchesIn, filter.baseBranchesNotIn);
  const labels = listFilterFromDraft(filter.labelsIn, filter.labelsNotIn);
  const authors = listFilterFromDraft(filter.authorsIn, filter.authorsNotIn);
  const result: TeamTriggerFilter = {};
  if (repos) result.repos = repos;
  if (baseBranches) result.base_branches = baseBranches;
  if (labels) result.labels = labels;
  if (authors) result.authors = authors;
  if (filter.skipBots !== 'all') result.skip_bots = filter.skipBots;
  return result;
}

/** Flattens the editor's rules and preserved custom triggers into `automation.md`'s triggers list. */
export function triggersFromDraft(draft: AutomationEditorDraft): TeamTrigger[] {
  const triggers: TeamTrigger[] = [];
  for (const rule of draft.rules) {
    const filter = teamFilterFromDraft(rule.filter);
    for (const event of rule.events) {
      triggers.push({ provider: 'github', event, filter });
    }
  }
  for (const custom of draft.customTriggers) {
    triggers.push({
      provider: custom.provider,
      event: custom.event,
      filter: custom.filter,
    });
  }
  return triggers;
}

/**
 * Serializes an `AutomationEditorDraft` into clean, human-readable `automation.md` text with YAML
 * frontmatter and Markdown prompt body.
 */
export function serializeAutomationDraft(draft: AutomationEditorDraft): string {
  const front: string[] = ['---', `enabled: ${draft.enabled ? 'true' : 'false'}`];
  if (draft.agent !== null && draft.agent.trim() !== '') {
    front.push(`agent: ${yamlScalar(draft.agent.trim())}`);
  }
  const triggers = triggersFromDraft(draft);
  front.push('triggers:');
  for (const trigger of triggers) {
    front.push(`  - provider: ${yamlScalar(trigger.provider)}`);
    front.push(`    event: ${yamlScalar(trigger.event)}`);
    const filterLines = serializeFilter(trigger.filter, '      ');
    if (filterLines.length > 0) {
      front.push('    filter:', ...filterLines);
    }
  }
  front.push('---');
  const body = draft.prompt.trim();
  return body === '' ? `${front.join('\n')}\n` : `${front.join('\n')}\n\n${body}\n`;
}

/**
 * Updates only the `enabled:` line inside `automations/<name>/automation.md`'s frontmatter so a
 * quick toggle on the list never disturbs hand-written comments or prompt formatting.
 */
export function toggleAutomationContent(content: string, enabled: boolean): string | null {
  const split = splitRawFrontmatter(content);
  if (!split) return null;
  const rawLines = content.split(/\r?\n/);
  const value = enabled ? 'true' : 'false';
  let replaced = false;
  for (let i = split.openingEnd; i < split.closingStart; i++) {
    const line = rawLines[i] ?? '';
    const match = /^(enabled:[ \t]*)(?:true|false)([ \t]*(?:#.*)?)$/i.exec(line);
    if (!match) continue;
    rawLines[i] = `${match[1]}${value}${match[2] ?? ''}`;
    replaced = true;
    break;
  }
  if (!replaced) {
    rawLines.splice(split.openingEnd, 0, `enabled: ${value}`);
  }
  return rawLines.join(split.eol);
}

export type ToggleFilesResult =
  | { readonly ok: true; readonly files: FactoryFile[] }
  | {
      readonly ok: false;
      readonly reason: 'missing' | 'unparseable' | 'invalid';
      readonly issues?: FactoryProblem[];
    };

/** Produces the next factory file set with one automation enabled or paused, checked before save. */
export function toggleAutomationInFiles(
  files: readonly FactoryFile[],
  name: string,
  enabled: boolean,
): ToggleFilesResult {
  const targetPath = pathFor('automation', name);
  const index = files.findIndex((file) => file.path === targetPath);
  const existing = files[index];
  if (!existing) return { ok: false, reason: 'missing' };
  const updated = toggleAutomationContent(existing.content, enabled);
  if (updated === null) return { ok: false, reason: 'unparseable' };
  const next = files.map((file, i) => (i === index ? { ...file, content: updated } : file));
  const issues = checkAgentTeamFiles(next).map(problemOf);
  if (issues.length > 0) return { ok: false, reason: 'invalid', issues };
  return { ok: true, files: next };
}

export type ApplySaveResult = {
  readonly files: FactoryFile[];
  readonly path: string;
  readonly issues: FactoryProblem[];
  readonly scaffoldedOrchestrator: boolean;
};

/**
 * Produces the next factory file set for creating, editing, or renaming an automation, optionally
 * scaffolding a starter `agents/orchestrator/agent.md` when the factory has no orchestrator yet.
 */
export function applyAutomationDraftToFiles(
  files: readonly FactoryFile[],
  {
    originalName,
    draft,
    scaffoldOrchestrator = false,
  }: {
    originalName: string | null;
    draft: AutomationEditorDraft;
    scaffoldOrchestrator?: boolean;
  },
): ApplySaveResult {
  const newPath = pathFor('automation', draft.name);
  const oldPath = originalName === null ? null : pathFor('automation', originalName);
  const content = serializeAutomationDraft(draft);

  let next = [...files];
  if (oldPath !== null && oldPath !== newPath) {
    next = next.filter((file) => file.path !== oldPath);
  }
  const existingIndex = next.findIndex((file) => file.path === newPath);
  if (existingIndex >= 0) {
    next[existingIndex] = { path: newPath, content };
  } else {
    next.push({ path: newPath, content });
  }

  let scaffolded = false;
  if (scaffoldOrchestrator) {
    const hasOrchestrator = parseAgentTeam(next).team.orchestrator !== undefined;
    const orchestratorPath = pathFor('agent', 'orchestrator');
    if (!hasOrchestrator && !next.some((file) => file.path === orchestratorPath)) {
      next.push({
        path: orchestratorPath,
        content: skeletonFor('agent', 'orchestrator', { firstAgent: true }),
      });
      scaffolded = true;
    }
  }

  const issues = checkAgentTeamFiles(next).map(problemOf);
  return { files: next, path: newPath, issues, scaffoldedOrchestrator: scaffolded };
}

export type DeleteAutomationResult = {
  readonly files: FactoryFile[];
  readonly issues: FactoryProblem[];
};

/** Produces the next factory file set with one automation removed. */
export function deleteAutomationFromFiles(
  files: readonly FactoryFile[],
  name: string,
): DeleteAutomationResult {
  const targetPath = pathFor('automation', name);
  const next = files.filter((file) => file.path !== targetPath);
  return { files: next, issues: checkAgentTeamFiles(next).map(problemOf) };
}

export type TriggerSummary = {
  readonly provider: 'github' | 'custom' | 'none';
  readonly eventLabels: readonly string[];
  readonly customSummary: readonly string[];
  readonly filterCount: number;
  readonly live: boolean;
};

/** Summary of a list of triggers for compact list rows and flow schematics. */
export function summarizeTriggers(triggers: readonly TeamTrigger[]): TriggerSummary {
  if (triggers.length === 0) {
    return { provider: 'none', eventLabels: [], customSummary: [], filterCount: 0, live: false };
  }
  const eventLabels: string[] = [];
  const customSummary: string[] = [];
  const seenFilterKeys = new Set<string>();
  let filterCount = 0;
  let hasGitHub = false;
  let live = false;
  for (const trigger of triggers) {
    const fd = filterDraftOf(trigger.filter);
    const key = filterKey(fd);
    if (!seenFilterKeys.has(key)) {
      seenFilterKeys.add(key);
      filterCount += filterCountOf(fd);
    }
    if (trigger.provider.toLowerCase() === 'github' && isGitHubPrEvent(trigger.event)) {
      hasGitHub = true;
      live = true;
      const spec = gitHubPrEventSpec(trigger.event);
      const label = spec?.shortLabel ?? trigger.event;
      if (!eventLabels.includes(label)) eventLabels.push(label);
    } else {
      customSummary.push(`${trigger.provider}: ${trigger.event}`);
    }
  }
  return {
    provider: hasGitHub ? 'github' : 'custom',
    eventLabels,
    customSummary,
    filterCount,
    live,
  };
}
