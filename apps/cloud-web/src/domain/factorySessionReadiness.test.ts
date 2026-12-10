import { describe, expect, it } from 'vitest';
import type { ConnectionsState } from './connections';
import {
  evaluateFactorySessionReadiness,
  parseFactorySessionFacts,
  sessionBlockerWords,
  starterPromptsOf,
} from './factorySessionReadiness';
import type { ModelKeys } from './modelKeys';

const REVIEW_FILES = [
  {
    path: 'factory.yml',
    content: 'version: 1\nrepos:\n  - sprocket/catalog-portal\n',
  },
  {
    path: 'agents/orchestrator/agent.md',
    content:
      '---\ndescription: Leads PR reviews.\nagentType: ORCHESTRATOR\nmodel: claude-sonnet-5-5\n---\nCoordinate the review.\n',
  },
  {
    path: 'agents/review/agent.md',
    content:
      '---\ndescription: Reviews diffs.\nagentType: REVIEW\nmodel: claude-sonnet-5-5\n---\nReview carefully.\n',
  },
  {
    path: 'automations/review-prs/automation.md',
    content:
      '---\ntriggers:\n  - provider: github\n    event: pull_request_opened\n---\nReview the PR.\n',
  },
];

const CODEX_QA_FILES = [
  {
    path: 'factory.yml',
    content: 'version: 1\nrepos:\n  - sprocket/billing-api\n',
  },
  {
    path: 'agents/orchestrator/agent.md',
    content:
      '---\ndescription: Answers questions about your codebase.\nagentType: ORCHESTRATOR\nharness: codex\n---\nRead the repository and answer questions.\n',
  },
];

const SCRATCH_FILES = [
  {
    path: 'agents/orchestrator/agent.md',
    content:
      '---\ndescription: Leads this factory.\nagentType: ORCHESTRATOR\n---\nHelp with general requests.\n',
  },
];

const keys = (
  claude: 'set' | 'not_set' | 'needs_entering',
  codex: 'set' | 'not_set' | 'needs_entering' = 'not_set',
  overrides: Partial<ModelKeys> = {},
): ModelKeys => ({
  configured: true,
  canManage: true,
  keys: [
    { harness: 'claude', state: claude, setAt: claude === 'set' ? 1_795_000_000 : null },
    { harness: 'codex', state: codex, setAt: codex === 'set' ? 1_795_000_000 : null },
  ],
  ...overrides,
});

const connected = (repos: string[], canManage = true): ConnectionsState => ({
  kind: 'loaded',
  connections: {
    canManage,
    github: {
      configured: true,
      installations: [
        {
          id: 1,
          account: { id: 1, login: 'sprocket', type: 'Organization' },
          connectedAt: '2026-12-01T10:00:00Z',
          settingsUrl: 'https://github.com/organizations/sprocket/settings/installations/1',
          repositories: {
            kind: 'listed',
            repositories: repos.map((fullName, index) => ({
              id: index + 1,
              fullName,
              private: true,
              url: `https://github.com/${fullName}`,
            })),
          },
          workflows: 'accepted',
        },
      ],
    },
  },
});

const disconnected = (canManage = true): ConnectionsState => ({
  kind: 'loaded',
  connections: {
    canManage,
    github: { configured: true, installations: [] },
  },
});

describe('parseFactorySessionFacts', () => {
  it('reads orchestrator harness, first repository, and prompt kind', () => {
    const review = parseFactorySessionFacts(REVIEW_FILES);
    expect(review).toMatchObject({
      hasOrchestrator: true,
      harness: 'claude',
      repository: 'sprocket/catalog-portal',
      expectsRepository: true,
      promptKind: 'code-review',
    });

    const qa = parseFactorySessionFacts(CODEX_QA_FILES);
    expect(qa).toMatchObject({
      hasOrchestrator: true,
      harness: 'codex',
      repository: 'sprocket/billing-api',
      expectsRepository: true,
      promptKind: 'codebase-qa',
    });

    const scratch = parseFactorySessionFacts(SCRATCH_FILES);
    expect(scratch).toMatchObject({
      hasOrchestrator: true,
      harness: 'claude',
      repository: null,
      expectsRepository: false,
      promptKind: 'generic',
    });
  });

  it('flags missing orchestrator when none is defined', () => {
    const parsed = parseFactorySessionFacts([{ path: 'factory.yml', content: 'version: 1\n' }]);
    expect(parsed.hasOrchestrator).toBe(false);
  });
});

describe('evaluateFactorySessionReadiness', () => {
  const review = parseFactorySessionFacts(REVIEW_FILES);

  it('orders checks matching prepareOrchestratorStart: orchestrator, key, GitHub, runner', () => {
    const noOrch = evaluateFactorySessionReadiness({
      parsed: parseFactorySessionFacts([]),
      modelKeys: keys('not_set'),
      connections: disconnected(),
      sessionOptions: { kind: 'no-runner' },
    });
    expect(noOrch.blocker).toEqual({ kind: 'no-orchestrator' });

    const missingKey = evaluateFactorySessionReadiness({
      parsed: review,
      modelKeys: keys('not_set'),
      connections: disconnected(),
      sessionOptions: { kind: 'no-runner' },
    });
    expect(missingKey.blocker).toEqual({
      kind: 'missing-model-key',
      harness: 'claude',
      state: 'not_set',
      canManage: true,
      configured: true,
    });

    const missingGitHub = evaluateFactorySessionReadiness({
      parsed: review,
      modelKeys: keys('set'),
      connections: disconnected(),
      sessionOptions: { kind: 'loaded', options: { repositories: [], harnesses: ['claude'] } },
    });
    expect(missingGitHub.blocker).toEqual({
      kind: 'github-not-connected',
      repository: 'sprocket/catalog-portal',
      canManage: true,
      configured: true,
    });

    const uncovered = evaluateFactorySessionReadiness({
      parsed: review,
      modelKeys: keys('set'),
      connections: connected(['sprocket/other-repo']),
      sessionOptions: {
        kind: 'loaded',
        options: { repositories: ['sprocket/other-repo'], harnesses: ['claude'] },
      },
    });
    expect(uncovered.blocker).toMatchObject({
      kind: 'repository-not-covered',
      repository: 'sprocket/catalog-portal',
    });

    const noRunner = evaluateFactorySessionReadiness({
      parsed: review,
      modelKeys: keys('set'),
      connections: connected(['sprocket/catalog-portal']),
      sessionOptions: { kind: 'no-runner' },
    });
    expect(noRunner.blocker).toEqual({ kind: 'no-runner' });
  });

  it('clears all blockers and produces clean facts when everything is ready', () => {
    const ready = evaluateFactorySessionReadiness({
      parsed: review,
      modelKeys: keys('set'),
      connections: connected(['Sprocket/Catalog-Portal']),
      sessionOptions: {
        kind: 'loaded',
        options: { repositories: ['sprocket/catalog-portal'], harnesses: ['claude'] },
      },
    });
    expect(ready.blocker).toBeNull();
    expect(ready.facts).toEqual([
      { id: 'repository', text: 'sprocket/catalog-portal', blocked: false },
      { id: 'harness', text: 'Claude Code (key set)', blocked: false },
      { id: 'runner', text: 'Shared runner online', blocked: false },
    ]);
  });

  it('allows scratch factories with no repository to start in an empty sandbox', () => {
    const scratch = parseFactorySessionFacts(SCRATCH_FILES);
    const ready = evaluateFactorySessionReadiness({
      parsed: scratch,
      modelKeys: keys('set'),
      connections: disconnected(),
      sessionOptions: { kind: 'loaded', options: { repositories: [], harnesses: ['claude'] } },
    });
    expect(ready.blocker).toBeNull();
    expect(ready.facts[0]).toEqual({
      id: 'repository',
      text: 'No repository (empty sandbox)',
      blocked: false,
    });
  });

  it('words blockers for owners and members cleanly without em dashes', () => {
    const ownerWords = sessionBlockerWords(
      {
        kind: 'missing-model-key',
        harness: 'claude',
        state: 'not_set',
        canManage: true,
        configured: true,
      },
      'Code review team',
    );
    expect(ownerWords).toBe('Add a Claude Code key to start this session.');

    const memberWords = sessionBlockerWords(
      {
        kind: 'missing-model-key',
        harness: 'codex',
        state: 'not_set',
        canManage: false,
        configured: true,
      },
      'Codebase Q&A',
    );
    expect(memberWords).toBe('Ask a workspace owner or admin to add a Codex key.');
  });
});

describe('starterPromptsOf', () => {
  it('tailors prompts to the parsed factory kind and repository', () => {
    const reviewPrompts = starterPromptsOf(parseFactorySessionFacts(REVIEW_FILES));
    expect(reviewPrompts[0]).toContain('sprocket/catalog-portal');
    expect(reviewPrompts.length).toBeGreaterThanOrEqual(2);

    const qaPrompts = starterPromptsOf(parseFactorySessionFacts(CODEX_QA_FILES));
    expect(qaPrompts[0]).toContain('sprocket/billing-api');

    const genericPrompts = starterPromptsOf(parseFactorySessionFacts(SCRATCH_FILES));
    expect(genericPrompts.length).toBeGreaterThanOrEqual(2);
  });
});
