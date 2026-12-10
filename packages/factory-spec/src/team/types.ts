/**
 * An agent team: a software factory led by one agent, an alternative to the steps design.
 *
 * Triggers live in automation files; each automation hands its event to one agent (by default
 * the team's orchestrator, the "orchestrator"), which dispatches the other agents and is the only
 * one that speaks for the factory.
 */

import type { AgentServer } from '../agents';
import type { PluginForRun } from '../plugins/types';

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

export type TeamAgent = {
  name: string;
  description: string;
  agentType: AgentType;
  /** Passed through as written. */
  model?: string;
  harness?: 'claude' | 'codex';
  /**
   * Who may dispatch this agent. Absent: only the orchestrator may dispatch a non-orchestrator agent, and
   * nobody an orchestrator. `[]`: nobody. A list: only those agents.
   */
  spawnableBy?: string[];
  /** The MCP servers it names (and the tools it narrows each to), as the steps design's agent files do. */
  mcpServers?: AgentServer[];
  /**
   * When present, narrows this agent's skills catalog to only these skills: local skill names
   * (`code-review`), plugin skills (`<plugin>:<skill>`), or all skills of a plugin (`<plugin>:*`).
   */
  skills?: string[];
  /** Its `agent.md` body, without the blank lines around it. */
  instructions: string;
};

/** One workspace plugin referenced in `factory.yml`'s `plugins:` list. */
export type FactoryPluginReference = {
  /** The installed plugin's name (its marketplace entry's name). */
  plugin: string;
  /** When present, enables only these skills of the plugin (each a skill name or `*`). */
  skills?: string[];
  /** When present, enables only these subagents of the plugin (each an agent name or `*`). */
  agents?: string[];
};

/** Declarative workspace plugin, skill, and subagent references from `factory.yml`. */
export type FactoryPluginReferences = {
  /** `factory.yml`'s `plugins:` list. */
  plugins: FactoryPluginReference[];
  /** `factory.yml`'s `skills:` list (local skill names, `<plugin>:<skill>`, or `<plugin>:*`). */
  skills: string[];
  /** `factory.yml`'s `agents:` list (`<plugin>:<agent>` or `<plugin>:*`). */
  agents: string[];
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
   * `factory.yml`'s `repos:`, each `owner/name`, in the order written, as the steps design reads it
   * (`factoryRepositories`). A request that names no repository, such as one from Slack, works in
   * the first. Empty when the factory lists none: such a request then works in no repository.
   */
  repositories: string[];
  /**
   * Declarative plugin, skill, and subagent references from `factory.yml` (`plugins:`, `skills:`,
   * `agents:`). Present when `factory.yml` declares any of those keys.
   */
  pluginReferences?: FactoryPluginReferences;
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

/** One skill of an installed plugin, as a run's catalogue lists it (`pluginSkillFiles`). */
export type PluginSkillEntry = {
  /**
   * `<plugin>:<skill>`: a plugin's skills are always named with the name it is installed under
   * (its marketplace entry's).
   */
  name: string;
  /** Its description, on one line. Text the plugin's author wrote. */
  description: string;
  /** Its `SKILL.md`, factory-relative: `plugins/review-kit/skills/checklist/SKILL.md`. */
  path: string;
  /** How many files of its folder are not text, which a run does not carry. */
  binaries: number;
  /**
   * How many files of servers or hooks its `SKILL.md` names (by path or by name), which a run
   * never carries.
   */
  withheld: number;
};

/**
 * What a run carries of one installed plugin (`pluginSkillFiles`): the skills an agent may use, and
 * the text files they may read, by factory-relative path under `plugins/<plugin>/`.
 */
export type TeamSkillsFromPlugin = {
  /** The name it is installed under, its marketplace entry's: the folder its files are in. */
  plugin: string;
  skills: PluginSkillEntry[];
  files: TeamFile[];
};

/** An installed plugin's skills, offered to a run's plan: which install it is, and where it came from. */
export type InstalledPluginSkills = Omit<PluginForRun, 'refused'> & {
  /** The install's id, by which the plan's answer names it (`PluginsCarried`). */
  id: string;
};

/** What one run may carry, as the protocol that hands it to a runner caps it. */
export type AgentRunCaps = {
  /** The most files. */
  files: number;
  /** The most characters the files hold together. */
  characters: number;
  /** The longest path a file may have, in characters. */
  pathCharacters: number;
  /** The longest first message, and the longest standing preamble of an agent, in characters. */
  promptCharacters: number;
  /** The most the whole plan may weigh as JSON, in bytes of UTF-8. */
  bytes: number;
  /** The most dispatched agents a run may hold (defaults to 32 when omitted). */
  agents?: number;
};

/** The skills and subagents of the plugins installed for the run's workspace, and the caps they must fit in. */
export type InstalledSkills = {
  plugins: readonly InstalledPluginSkills[];
  /** The installed plugins the caller could not offer, which the catalogue names with why. */
  refused?: ReadonlyArray<
    Pick<InstalledPluginSkills, 'id' | 'plugin' | 'repository' | 'marketplace'> & {
      reason: PluginNotCarried;
    }
  >;
  caps: AgentRunCaps;
  /**
   * When true, only plugins, skills, and subagents explicitly referenced by the factory
   * (`factory.yml` `plugins`/`skills`/`agents` or `agent.md` `skills`) are carried; workspace
   * plugins that are not referenced are omitted even when the factory declares no references.
   */
  requireExplicitPlugins?: boolean;
};

/**
 * Why a run does not carry an installed plugin's skills: they do not fit beside what it carries
 * already (`too-large`), a plugin before it in name order has its name where case is ignored
 * (`name-taken`), one of its files cannot be carried under its path (`paths`), its files are not
 * stored (`missing`), or they are not the ones an admin approved (`not-approved`).
 */
export type PluginNotCarried = 'too-large' | 'name-taken' | 'paths' | 'missing' | 'not-approved';

/** Which installed plugins a plan carries the skills of, by install id, and which not and why. */
export type PluginsCarried = {
  carried: string[];
  leftOut: Array<{ id: string; plugin: string; reason: PluginNotCarried }>;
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
  model?: string;
  /** Who it may dispatch, each with its composed standing preamble. */
  agents: Array<{ name: string; description: string; instructions: string; model?: string }>;
  /**
   * Every skill file and every `agents/<name>/agent.md`, by factory-relative path, then the
   * carried plugins' files, under `plugins/<plugin>/`; sorted by path.
   */
  files: TeamFile[];
  /**
   * Which installed plugins it carries the skills of, when it was offered some. Not part of the
   * run: a caller takes it out before it hands the plan on.
   */
  plugins?: PluginsCarried;
};

/** Where a run's sandbox holds things, and the run's id. */
export type AgentRunPlaces = { factoryDir: string; repositoryDir: string; runId: string };
