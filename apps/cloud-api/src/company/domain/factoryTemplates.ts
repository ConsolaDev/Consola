import {
  BUG_FIXER_FILES,
  CODE_REVIEW_TEAM_FILES,
  CODEBASE_QA_FILES,
  parseAgentTeam,
} from '@consola/factory-spec';
import type { AgentType } from '@consola/factory-spec';
import type { FactoryFile } from './factory.js';

/** How a template uses a connection: it cannot work without it, works better with it, or never uses it. */
export const CONNECTION_USES = ['required', 'optional', 'unused'] as const;
export type ConnectionUse = (typeof CONNECTION_USES)[number];

/** One agent of a template's team, as its `agent.md` describes it. */
export type TemplateAgent = {
  readonly name: string;
  readonly description: string;
  readonly agentType: AgentType;
};

/** An event that starts a run of the template's team: one of its automations' triggers. */
export type TemplateStart = { readonly provider: string; readonly event: string };

/** A ready-made set of factory files a person can start a factory from. */
export type FactoryTemplate = {
  readonly id: string;
  readonly name: string;
  /** One short line for a list row. */
  readonly summary: string;
  readonly description: string;
  readonly connections: { readonly github: ConnectionUse; readonly slack: ConnectionUse };
  /** The team's agents, its orchestrator first, then the others in file order. */
  readonly agents: readonly TemplateAgent[];
  /** What starts its runs besides a request (from Slack, or a New session), in file order. */
  readonly starts: readonly TemplateStart[];
  readonly files: readonly FactoryFile[];
};

/**
 * A template as written here, with what its files say read from them: its agents and the
 * triggers of its enabled automations, each provider and event once.
 */
export function factoryTemplate(
  written: Omit<FactoryTemplate, 'agents' | 'starts'>,
): FactoryTemplate {
  const { team } = parseAgentTeam(written.files);
  const lead = team.orchestrator ? [team.orchestrator] : [];
  const agents = [...lead, ...team.agents.filter((agent) => agent !== team.orchestrator)];
  const starts: TemplateStart[] = [];
  for (const { provider, event } of team.automations
    .filter((automation) => automation.enabled)
    .flatMap((automation) => automation.triggers)) {
    if (!starts.some((start) => start.provider === provider && start.event === event)) {
      starts.push({ provider, event });
    }
  }
  return {
    ...written,
    agents: agents.map(({ name, description, agentType }) => ({ name, description, agentType })),
    starts,
  };
}

/** The code review team: factory-spec's ready-made agent team, as it is written there. */
export const CODE_REVIEW_TEAM_TEMPLATE: FactoryTemplate = factoryTemplate({
  id: 'code-review-team',
  name: 'Code review team',
  summary: 'Reviews every pull request',
  description:
    'An orchestrator and a review agent that review every pull request opened, reopened or marked ready in the repositories its GitHub connection covers, and post the review on GitHub.',
  connections: { github: 'required', slack: 'optional' },
  files: CODE_REVIEW_TEAM_FILES,
});

export const CODEBASE_QA_TEMPLATE: FactoryTemplate = factoryTemplate({
  id: 'codebase-qa',
  name: 'Codebase Q&A',
  summary: 'Answers questions about your code in Slack',
  description:
    'An orchestrator that answers questions about its repository, asked in Slack or in a session in Consola, from what the code says. It changes nothing: it never pushes or opens a pull request.',
  connections: { github: 'required', slack: 'required' },
  files: CODEBASE_QA_FILES,
});

export const BUG_FIXER_TEMPLATE: FactoryTemplate = factoryTemplate({
  id: 'bug-fixer',
  name: 'Bug fixer',
  summary: 'Fixes reported bugs and opens a pull request',
  description:
    'An orchestrator that takes a bug reported in Slack or in a session in Consola, finds its cause, has an implement agent fix it on a branch with a test and a review agent review the fix, then opens one pull request and replies with its link.',
  connections: { github: 'required', slack: 'optional' },
  files: BUG_FIXER_FILES,
});

/**
 * The templates the web app offers, in the order it lists them. Their files are merged into a
 * factory through the ordinary save, so they are checked as any other files are.
 */
export const FACTORY_TEMPLATES: readonly FactoryTemplate[] = [
  CODE_REVIEW_TEAM_TEMPLATE,
  CODEBASE_QA_TEMPLATE,
  BUG_FIXER_TEMPLATE,
];
