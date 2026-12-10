/**
 * An agent team: a software factory led by one agent, an alternative to the steps design.
 *
 * Triggers live in automation files; each automation hands its event to one agent (by default
 * the team's orchestrator, the "orchestrator"), which dispatches the other agents and is the only
 * one that speaks for the factory.
 */

import type { AgentServer } from '../agents';

/** One file of a factory, by its path relative to the factory's folder. */
export type TeamFile = { readonly path: string; readonly content: string };

/** A problem with one file of the team, by its factory-relative path. */
export type TeamIssue = { readonly file: string; readonly message: string };

export type AgentType =
  | 'CUSTOM'
  | 'ORCHESTRATOR'
  | 'TRIAGE'
  | 'SPEC'
  | 'IMPLEMENT'
  | 'REVIEW'
  | 'VERIFY';

/** A harness an agent of a team runs on: Claude Code's CLI or Codex's. */
export type AgentHarness = 'claude' | 'codex';

export type TeamAgent = {
  name: string;
  description: string;
  agentType: AgentType;
  /**
   * The model its own `agent.md` names, as written. What it runs on is this, or else
   * `factory.yml`'s default on that default's harness (`agentModelOf`).
   */
  model?: string;
  /**
   * The harness its own `agent.md` names, as written. What it runs on is this, or else
   * `factory.yml`'s default, or else `claude` (`agentHarnessOf`).
   */
  harness?: AgentHarness;
  /**
   * Who may dispatch this agent. Absent: only the orchestrator may dispatch a non-orchestrator agent, and
   * nobody an orchestrator. `[]`: nobody. A list: only those agents.
   */
  spawnableBy?: string[];
  /** The MCP servers it names (and the tools it narrows each to), as the steps design's agent files do. */
  mcpServers?: AgentServer[];
  /** Its `agent.md` body, without the blank lines around it. */
  instructions: string;
};

/** A plain list is `in` ("is one of"); `not_in` excludes. An empty list restricts nothing. */
export type ListFilter = { in?: string[]; not_in?: string[] };

export type TeamTriggerFilter = {
  /** `owner/name`, compared without case. */
  repos?: ListFilter;
  base_branches?: ListFilter;
  /** `in`: the pull request has at least one of them; `not_in`: none of them. */
  labels?: ListFilter;
  authors?: ListFilter;
  /** `all` (the default) skips an event whose author is a bot; `self` reads as `none` for now. */
  skip_bots?: 'all' | 'self' | 'none';
};

export type TeamTrigger = { provider: string; event: string; filter: TeamTriggerFilter };

export type TeamAutomation = {
  name: string;
  enabled: boolean;
  /** The agent that takes the first turn. */
  agent: string;
  triggers: TeamTrigger[];
  /** Its `automation.md` body, without the blank lines around it: the starting prompt. */
  prompt: string;
};

export type TeamSkill = {
  name: string;
  description: string;
  /** Every file of `skills/<name>/`, with its factory-relative path (`skills/code-review/SKILL.md`). */
  files: TeamFile[];
};

export type AgentTeam = {
  agents: TeamAgent[];
  automations: TeamAutomation[];
  skills: TeamSkill[];
  orchestrator?: TeamAgent;
  /**
   * `factory.yml`'s `repos:`, each `owner/name`, in the order written (`factoryRepositories`). A
   * request that names no repository, such as one from Slack, works in the first. Empty when the
   * factory lists none: such a request then works in no repository.
   */
  repositories: string[];
  /**
   * `factory.yml`'s `defaults:`, what every agent gets unless its own `agent.md` sets it
   * (`agentHarnessOf`, `agentModelOf`). Empty with no `factory.yml`, one written before version 2,
   * or one that cannot be read.
   */
  defaults: FactoryDefaults;
};

/** Settings every agent of a factory gets unless its own `agent.md` sets them. */
export type FactoryDefaults = {
  /** The harness an agent whose `agent.md` names none runs on; `claude` with none. */
  harness?: AgentHarness;
  /**
   * A model of `harness`: what an agent whose `agent.md` names no model runs on, when the run is
   * on `harness`. On another harness, or with no `harness` (which the stored check refuses), that
   * harness's default runs instead.
   */
  model?: string;
};

/** The model an agent runs on, and where that is set (`agentModelOf`). */
export type AgentModel = {
  model: string;
  /**
   * `agent`: its own `agent.md`'s `model:`. `defaults`: `factory.yml`'s `defaults.model`, on
   * `defaults.harness`.
   */
  from: 'agent' | 'defaults';
};

/** The facts of a GitHub `pull_request` webhook event that matching and prompts read. */
export type PullRequestEvent = {
  /** The webhook's `action`: opened, synchronize, reopened, ready_for_review, labeled, review_requested, closed. */
  action: string;
  merged?: boolean;
  /** `owner/name`. */
  repository: string;
  number: number;
  /** The pull request's html url. */
  url: string;
  title: string;
  author: string;
  authorIsBot?: boolean;
  draft: boolean;
  headSha: string;
  headRef: string;
  baseRef: string;
  labels: string[];
};

/**
 * One message of the Slack thread a request was made in, written before the request's own.
 * Text from outside the factory.
 */
export type SlackThreadMessage = {
  /** Who wrote it: their Slack user id (`U0123ABCD`), or null for an app that posts as no user. */
  author: string | null;
  /** Whether the factory's own bot wrote it: what Consola posted for the factory. */
  fromBot: boolean;
  /**
   * Whether its author is someone who may talk to the factory: a person linked to Consola, a
   * member of its workspace who can see the factory. Anyone else in the thread is not.
   */
  member: boolean;
  /** When it was written, as an ISO 8601 time. */
  at: string;
  /** What it says, as Slack holds its text. */
  text: string;
};

/**
 * The Slack thread a request was made in, as far as the caller read it: its messages before the
 * request's own, oldest first, and how many earlier ones were left out before the first of them.
 */
export type SlackThread = {
  messages: SlackThreadMessage[];
  leftOut: number;
};

/**
 * A request someone made of a factory in Slack, by mentioning its bot, by sending it a direct
 * message, or by writing in a thread where the bot answered before, as `planSlackRequest` reads
 * it. The caller has checked who wrote it.
 */
export type SlackRequest = {
  kind: 'mention' | 'dm' | 'reply';
  /** The message as its author wrote it, without the bot's mention. Text from outside the factory. */
  text: string;
  /** Who wrote it: their Slack user id, such as `U0123ABCD`. */
  slackUserId: string;
  /** Where: the channel's id, or the direct message's. */
  channelId: string;
  /** The message's permalink. */
  permalink: string;
  /**
   * `owner/name`: the repository the run works in, checked out on its default branch. Null for a
   * factory that names none: the run starts in an empty folder, with no git credentials.
   */
  repository: string | null;
  /**
   * The thread the message was written in, when it was written in one: what was said there before
   * it, as context. Absent for a message that starts a thread, or when the thread could not be read.
   */
  thread?: SlackThread;
};

/**
 * A request a person made of a factory in Consola's web app: the first message of a session they
 * started with it, as `planWebRequest` reads it. The caller has checked who wrote it and the text.
 */
export type WebRequest = {
  /** The message as the person wrote it. */
  text: string;
  /**
   * `owner/name`: the repository the run works in, checked out on its default branch. Null for a
   * factory that names none: the run starts in an empty folder, with no git credentials.
   */
  repository: string | null;
};

export type AgentRunPlan = {
  /** Who takes the first turn. */
  agent: string;
  /** Its whole first message. */
  prompt: string;
  /**
   * The model it runs on (`agentModelOf`) on the run's harness, its own (`agentHarnessOf`): its own
   * `agent.md`'s, else `factory.yml`'s default when the run is on the default's harness. Absent
   * otherwise: the harness's default.
   */
  model?: string;
  /**
   * Who it may dispatch, each with its composed standing preamble and its model, as `model` is:
   * every agent of a run runs on the run's harness, whatever its own `agent.md` names.
   */
  agents: Array<{ name: string; description: string; instructions: string; model?: string }>;
  /** Every skill file and every `agents/<name>/agent.md`, by factory-relative path. */
  files: TeamFile[];
};

/** Where a run's sandbox holds things, and the run's id. */
export type AgentRunPlaces = { factoryDir: string; repositoryDir: string; runId: string };
