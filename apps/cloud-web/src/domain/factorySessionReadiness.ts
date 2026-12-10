import { parseAgentTeam } from '@consola/factory-spec';
import type { Harness, SessionOptionsAnswer } from './cloudSession';
import type { ConnectionsState } from './connections';
import type { FactoryFile } from './factories';
import { keyStateOf, repositoriesOf } from './factoryOnboardingView';
import { MODEL_KEY_WORDS } from './modelKeys';
import type { ModelKeys, ModelKeyState } from './modelKeys';

/**
 * What a factory's New session page needs to know before a person sends their first message:
 * parsed facts from its files (`parseAgentTeam`), whether anything blocks starting a run (in the
 * same order the API's `prepareOrchestratorStart` checks them), the monospace facts line under the
 * composer, and tailored starter prompts while the factory has no runs yet.
 *
 * Pure TypeScript, no browser I/O.
 */

/** What kind of factory the files describe, used only to suggest helpful starter prompts. */
export type FactoryPromptKind = 'code-review' | 'bug-fixer' | 'codebase-qa' | 'generic';

/** What parsing a factory's latest files tells the New session page. */
export type ParsedFactoryFacts = {
  hasOrchestrator: boolean;
  /** The orchestrator's harness, defaulting to Claude Code as the runner does. */
  harness: Harness;
  /** First repository listed in `factory.yml`'s `repos:`, or null when none is named. */
  repository: string | null;
  repositories: string[];
  /** Whether the factory clearly expects a repository (lists one, or has GitHub PR triggers). */
  expectsRepository: boolean;
  /** One-line description from the orchestrator's frontmatter, if written. */
  summary: string | null;
  promptKind: FactoryPromptKind;
};

/** Parse a factory's files into the facts New session checks and displays. */
export function parseFactorySessionFacts(
  files: ReadonlyArray<Pick<FactoryFile, 'path' | 'content'>>,
): ParsedFactoryFacts {
  const { team } = parseAgentTeam(files);
  const orchestrator = team.orchestrator;
  const repositories = team.repositories;
  const repository = repositories[0] ?? null;
  const hasGitHubTrigger = team.automations.some((automation) =>
    automation.triggers.some((trigger) => trigger.provider === 'github'),
  );
  const hasReviewAgent = team.agents.some(
    (agent) => agent.agentType === 'REVIEW' || agent.name === 'review' || agent.name === 'reviewer',
  );
  const hasImplementAgent = team.agents.some(
    (agent) =>
      agent.agentType === 'IMPLEMENT' || agent.name === 'implement' || agent.name === 'fixer',
  );
  const combinedText =
    `${orchestrator?.description ?? ''} ${orchestrator?.instructions ?? ''}`.toLowerCase();

  let promptKind: FactoryPromptKind = 'generic';
  if (hasImplementAgent || /\bbug\b|\bfix\b/.test(combinedText)) {
    promptKind = 'bug-fixer';
  } else if (hasGitHubTrigger || hasReviewAgent) {
    promptKind = 'code-review';
  } else if (
    /\bq&a\b|\bquestion|\banswer|\bcodebase\b|\bread-only\b/.test(combinedText) ||
    (repository !== null && team.agents.length === 1)
  ) {
    promptKind = 'codebase-qa';
  }

  return {
    hasOrchestrator: orchestrator !== undefined,
    harness: orchestrator?.harness === 'codex' ? 'codex' : 'claude',
    repository,
    repositories,
    expectsRepository: repository !== null || hasGitHubTrigger,
    summary: orchestrator?.description.trim() || null,
    promptKind,
  };
}

/**
 * The first condition blocking a session from starting, in `prepareOrchestratorStart` order:
 * 1. Valid orchestrator in the factory's files
 * 2. Usable model key for the orchestrator's harness
 * 3. GitHub connection covering the factory's repository (or connected when the template expects code)
 * 4. Online runner offering that harness
 */
export type SessionBlocker =
  | { kind: 'no-orchestrator' }
  | {
      kind: 'missing-model-key';
      harness: Harness;
      state: Exclude<ModelKeyState, 'set'>;
      canManage: boolean;
      configured: boolean;
    }
  | {
      kind: 'github-not-connected';
      repository: string | null;
      canManage: boolean;
      configured: boolean;
    }
  | {
      kind: 'repository-not-covered';
      repository: string;
      canManage: boolean;
      settingsUrl: string | null;
    }
  | { kind: 'no-runner' }
  | { kind: 'harness-not-offered'; harness: Harness };

/** One segment of the monospace facts line under the composer. */
export type SessionFact = {
  id: 'repository' | 'harness' | 'runner';
  text: string;
  blocked: boolean;
};

export type SessionReadinessInput = {
  /** Parsed facts from `loadFactory`, or null while loading / unavailable. */
  parsed: ParsedFactoryFacts | null;
  /** Loaded model keys, or null while loading / unavailable. */
  modelKeys: ModelKeys | null;
  /** Connections answer, or null while loading. */
  connections: ConnectionsState | null;
  /** Session options answer, or null while loading. */
  sessionOptions: SessionOptionsAnswer | null;
};

export type SessionReadiness = {
  blocker: SessionBlocker | null;
  facts: SessionFact[];
};

function includesRepo(list: readonly string[], target: string): boolean {
  const lowered = target.toLowerCase();
  return list.some((each) => each.toLowerCase() === lowered);
}

/** Evaluates readiness blockers and the monospace facts line for a factory's New session page. */
export function evaluateFactorySessionReadiness(input: SessionReadinessInput): SessionReadiness {
  const { parsed, modelKeys, connections, sessionOptions } = input;
  const harness: Harness = parsed?.harness ?? 'claude';
  const harnessLabel = MODEL_KEY_WORDS[harness].label;
  const keyState = keyStateOf(modelKeys, harness);
  const keyReady = keyState === 'set';

  const loadedConnections = connections?.kind === 'loaded' ? connections.connections : null;
  const githubConnected =
    loadedConnections !== null && loadedConnections.github.installations.length > 0;
  const listedRepos = loadedConnections ? repositoriesOf(loadedConnections) : null;
  const optionsLoaded = sessionOptions?.kind === 'loaded' ? sessionOptions.options : null;

  const repo = parsed?.repository ?? null;
  const expectsRepo = parsed?.expectsRepository ?? false;

  // Determine repository coverage defensively: if an installation couldn't be listed by GitHub
  // (e.g. temporary outage), do not falsely claim the repository is uncovered.
  const repoCovered = (() => {
    if (repo === null) return true;
    if (optionsLoaded !== null) return includesRepo(optionsLoaded.repositories, repo);
    if (listedRepos !== null) {
      const repoNames = listedRepos.repositories.map((each) => each.fullName);
      if (includesRepo(repoNames, repo)) return true;
      if (listedRepos.unlisted.length > 0) return true;
      return false;
    }
    return true;
  })();

  let blocker: SessionBlocker | null = null;

  // 1. Valid orchestrator in factory files
  if (parsed !== null && !parsed.hasOrchestrator) {
    blocker = { kind: 'no-orchestrator' };
  }
  // 2. Model key for orchestrator's harness
  else if (modelKeys !== null && !keyReady) {
    blocker = {
      kind: 'missing-model-key',
      harness,
      state: keyState === 'needs_entering' ? 'needs_entering' : 'not_set',
      canManage: modelKeys.canManage,
      configured: modelKeys.configured,
    };
  }
  // 3. Repository covered by GitHub connection
  else if (expectsRepo && loadedConnections !== null && !githubConnected) {
    blocker = {
      kind: 'github-not-connected',
      repository: repo,
      canManage: loadedConnections.canManage,
      configured: loadedConnections.github.configured,
    };
  } else if (repo !== null && githubConnected && !repoCovered) {
    blocker = {
      kind: 'repository-not-covered',
      repository: repo,
      canManage: loadedConnections?.canManage ?? false,
      settingsUrl: loadedConnections?.github.installations[0]?.settingsUrl ?? null,
    };
  }
  // 4. Runner availability for that harness
  else if (sessionOptions?.kind === 'no-runner') {
    blocker = { kind: 'no-runner' };
  } else if (keyReady && optionsLoaded !== null && !optionsLoaded.harnesses.includes(harness)) {
    blocker = { kind: 'harness-not-offered', harness };
  }

  // Monospace facts line under the composer.
  const repoBlocked =
    blocker?.kind === 'github-not-connected' || blocker?.kind === 'repository-not-covered';
  const repoFactText = (() => {
    if (parsed === null) return 'Reading factory files…';
    if (repo !== null) {
      if (blocker?.kind === 'github-not-connected') return `${repo} (GitHub not connected)`;
      if (blocker?.kind === 'repository-not-covered') return `${repo} (not covered by GitHub App)`;
      return repo;
    }
    if (blocker?.kind === 'github-not-connected') return 'No repository connected';
    return 'No repository (empty sandbox)';
  })();

  const keyBlocked = keyState === 'not_set' || keyState === 'needs_entering';
  const harnessFactText = (() => {
    if (keyState === 'set') return `${harnessLabel} (key set)`;
    if (keyState === 'needs_entering') return `${harnessLabel} (key needs entering)`;
    if (keyState === 'not_set') return `${harnessLabel} (key missing)`;
    return harnessLabel;
  })();

  const runnerBlocked = blocker?.kind === 'no-runner' || blocker?.kind === 'harness-not-offered';
  const runnerFactText = (() => {
    if (sessionOptions === null) return 'Checking runner…';
    if (sessionOptions.kind === 'no-runner') return 'No runner online';
    if (sessionOptions.kind === 'loaded') {
      if (keyReady && !sessionOptions.options.harnesses.includes(harness)) {
        return `No runner for ${harnessLabel}`;
      }
      return 'Shared runner online';
    }
    if (sessionOptions.kind === 'github-unavailable') return 'GitHub not answering';
    return 'Runner status unavailable';
  })();

  const facts: SessionFact[] = [
    { id: 'repository', text: repoFactText, blocked: repoBlocked },
    { id: 'harness', text: harnessFactText, blocked: keyBlocked },
    { id: 'runner', text: runnerFactText, blocked: runnerBlocked },
  ];

  return { blocker, facts };
}

/**
 * Context-aware starter prompts shown while a factory has 0 runs. Clicking one populates the
 * composer and focuses it; it never sends on its own.
 */
export function starterPromptsOf(parsed: ParsedFactoryFacts | null): string[] {
  const repo = parsed?.repository ?? null;
  switch (parsed?.promptKind ?? 'generic') {
    case 'code-review':
      return repo
        ? [
            `Review the latest open pull request in ${repo}`,
            `Check recent commits in ${repo} for unhandled error paths`,
            'Explain what checks you run when a pull request opens',
          ]
        : [
            'Review the latest open pull request in our repository',
            'Check recent commits for unhandled error paths',
            'Explain what checks you run when a pull request opens',
          ];
    case 'bug-fixer':
      return repo
        ? [
            `Look for failing or flaky tests in ${repo}`,
            `Trace error handling in ${repo} and flag silent failures`,
            `Check recent changes in ${repo} for edge cases`,
          ]
        : [
            'Look for failing or flaky tests and suggest fixes',
            'Trace error handling and flag silent failures',
          ];
    case 'codebase-qa':
      return repo
        ? [
            `Give me a map of how ${repo} is structured`,
            `Where is authentication handled in ${repo}?`,
            `How do tests and CI run in ${repo}?`,
          ]
        : [
            'Give me a map of how the codebase is structured',
            'Where is authentication handled?',
            'How do tests and CI run here?',
          ];
    case 'generic':
      return repo
        ? [
            `Give me a quick overview of ${repo}`,
            'Introduce yourself and list the tools and files you can see',
          ]
        : [
            'Introduce yourself and list the tools and files you can see',
            'What tasks are you set up to help with?',
          ];
  }
}

/** Human-readable blocker message shown in the attached amber strip on New session. */
export function sessionBlockerWords(blocker: SessionBlocker, factoryName: string): string {
  switch (blocker.kind) {
    case 'no-orchestrator':
      return `${factoryName} has no orchestrator in its files yet. Add one in its definition to start a session.`;
    case 'missing-model-key': {
      const label = MODEL_KEY_WORDS[blocker.harness].label;
      if (!blocker.configured) {
        return `Model keys are off on this server, so sessions on ${label} can’t start.`;
      }
      if (!blocker.canManage) {
        return `Ask a workspace owner or admin to add a ${label} key.`;
      }
      return blocker.state === 'needs_entering'
        ? `Re-enter your ${label} key so ${factoryName} can start sessions.`
        : `Add a ${label} key to start this session.`;
    }
    case 'github-not-connected':
      if (!blocker.configured) {
        return 'GitHub isn’t configured on this server, so runs can’t read repositories yet.';
      }
      if (!blocker.canManage) {
        return 'Ask a workspace owner or admin to connect GitHub.';
      }
      return blocker.repository
        ? `Connect GitHub so ${factoryName} can read ${blocker.repository}.`
        : `Connect GitHub so ${factoryName} can read your code.`;
    case 'repository-not-covered':
      return blocker.canManage
        ? `Consola’s GitHub App doesn’t cover ${blocker.repository} yet. Choose it on GitHub or update factory.yml.`
        : `Ask a workspace owner or admin to grant GitHub App access to ${blocker.repository}.`;
    case 'no-runner':
      return 'No runner of Consola’s pool is online right now. Try again in a moment.';
    case 'harness-not-offered':
      return `No online runner runs ${MODEL_KEY_WORDS[blocker.harness].label} right now.`;
  }
}
