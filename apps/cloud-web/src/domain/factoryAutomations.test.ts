import { describe, expect, it } from 'vitest';
import type { FactoryFile } from './factories';
import {
  applyAutomationDraftToFiles,
  blankAutomationDraft,
  checkAutomationName,
  deleteAutomationFromFiles,
  editorDraftFromRecord,
  EMPTY_FILTER,
  filterCountOf,
  filterPillsOf,
  humanizeAutomationName,
  isEditorDraftEqual,
  promptSummary,
  readFactoryAutomations,
  serializeAutomationDraft,
  summarizeTriggers,
  toggleAutomationContent,
  toggleAutomationInFiles,
  uniqueAutomationName,
} from './factoryAutomations';
import type { AutomationEditorDraft } from './factoryAutomations';

const ORCHESTRATOR_FILE: FactoryFile = {
  path: 'agents/orchestrator/agent.md',
  content: [
    '---',
    'description: Leads the factory and dispatches other agents.',
    'agentType: ORCHESTRATOR',
    'harness: claude',
    '---',
    '',
    'Coordinate incoming work and report back concisely.',
    '',
  ].join('\n'),
};

const REVIEW_AGENT_FILE: FactoryFile = {
  path: 'agents/review/agent.md',
  content: [
    '---',
    'description: Reviews pull request diffs.',
    'agentType: REVIEW',
    '---',
    '',
    'Check pull requests for bugs and missing tests.',
    '',
  ].join('\n'),
};

const FACTORY_YML: FactoryFile = {
  path: 'factory.yml',
  content: [
    'version: 2',
    'name: Catalog Portal',
    'alias: catalog-portal',
    'repos:',
    '  - sprocket/catalog-portal',
    '',
  ].join('\n'),
};

const REVIEW_AUTOMATION: FactoryFile = {
  path: 'automations/review-pull-requests/automation.md',
  content: [
    '---',
    'triggers:',
    '  - provider: github',
    '    event: pull_request_opened',
    '  - provider: github',
    '    event: pull_request_ready',
    '---',
    '',
    'Review every newly opened pull request against team standards.',
    '',
  ].join('\n'),
};

describe('readFactoryAutomations', () => {
  it('reads valid automations, agents, orchestrator, and repositories', () => {
    const snapshot = readFactoryAutomations([
      FACTORY_YML,
      ORCHESTRATOR_FILE,
      REVIEW_AGENT_FILE,
      REVIEW_AUTOMATION,
    ]);

    expect(snapshot.orchestrator).toBe('orchestrator');
    expect(snapshot.repositories).toEqual(['sprocket/catalog-portal']);
    expect(snapshot.agents.map((a) => a.name)).toEqual(['orchestrator', 'review']);
    expect(snapshot.allIssues).toEqual([]);
    expect(snapshot.automations).toHaveLength(1);

    const [first] = snapshot.automations;
    expect(first).toMatchObject({
      name: 'review-pull-requests',
      path: 'automations/review-pull-requests/automation.md',
      enabled: true,
      explicitAgent: null,
      resolvedAgent: 'orchestrator',
      parseError: false,
      hasLiveTrigger: true,
      issues: [],
    });
    expect(first?.triggers).toHaveLength(2);
    expect(first?.prompt).toContain('Review every newly opened pull request');
  });

  it('keeps automations visible with their triggers and issues when no orchestrator exists yet', () => {
    const snapshot = readFactoryAutomations([REVIEW_AUTOMATION]);
    expect(snapshot.orchestrator).toBeNull();
    expect(snapshot.automations).toHaveLength(1);

    const [first] = snapshot.automations;
    expect(first?.parseError).toBe(false);
    expect(first?.triggers).toHaveLength(2);
    expect(first?.resolvedAgent).toBeNull();
    expect(first?.issues.length).toBeGreaterThan(0);
  });

  it('surfaces unparseable YAML automations instead of hiding them', () => {
    const broken: FactoryFile = {
      path: 'automations/broken-yaml/automation.md',
      content: '---\ntriggers: [\n---\nBody text.\n',
    };
    const snapshot = readFactoryAutomations([ORCHESTRATOR_FILE, broken]);
    expect(snapshot.automations).toHaveLength(1);
    const [first] = snapshot.automations;
    expect(first?.name).toBe('broken-yaml');
    expect(first?.parseError).toBe(true);
    expect(first?.issues.length).toBeGreaterThan(0);
    expect(first?.prompt).toBe('Body text.');
  });

  it('distinguishes explicit agent selection from orchestrator default', () => {
    const explicit: FactoryFile = {
      path: 'automations/direct-review/automation.md',
      content: [
        '---',
        'enabled: false',
        'agent: review',
        'triggers:',
        '  - provider: github',
        '    event: pull_request_merged',
        '---',
        '',
        'Summarize merged changes.',
        '',
      ].join('\n'),
    };
    const snapshot = readFactoryAutomations([ORCHESTRATOR_FILE, REVIEW_AGENT_FILE, explicit]);
    const [first] = snapshot.automations;
    expect(first?.enabled).toBe(false);
    expect(first?.explicitAgent).toBe('review');
    expect(first?.resolvedAgent).toBe('review');
  });
});

describe('editor draft grouping, serialization, and lossless round-trip', () => {
  it('groups GitHub events sharing identical filters into one rule and separates distinct filters', () => {
    const complex: FactoryFile = {
      path: 'automations/multi-rule/automation.md',
      content: [
        '---',
        'enabled: true',
        'triggers:',
        '  - provider: github',
        '    event: pull_request_opened',
        '    filter:',
        '      base_branches: [main]',
        '  - provider: github',
        '    event: pull_request_ready',
        '    filter:',
        '      base_branches: [main]',
        '  - provider: github',
        '    event: pull_request_merged',
        '    filter:',
        '      repos: [sprocket/catalog-portal]',
        '      skip_bots: none',
        '  - provider: slack',
        '    event: channel_message',
        '---',
        '',
        'Inspect changes carefully.',
        '',
      ].join('\n'),
    };
    const snapshot = readFactoryAutomations([ORCHESTRATOR_FILE, complex]);
    const record = snapshot.automations[0];
    expect(record).toBeDefined();
    if (!record) return;

    const draft = editorDraftFromRecord(record);
    expect(draft.rules).toHaveLength(2);
    expect(draft.rules[0]?.events).toEqual(['pull_request_opened', 'pull_request_ready']);
    expect(draft.rules[0]?.filter.baseBranchesIn).toEqual(['main']);
    expect(draft.rules[1]?.events).toEqual(['pull_request_merged']);
    expect(draft.rules[1]?.filter.reposIn).toEqual(['sprocket/catalog-portal']);
    expect(draft.rules[1]?.filter.skipBots).toBe('none');
    expect(draft.customTriggers).toHaveLength(1);
    expect(draft.customTriggers[0]?.provider).toBe('slack');

    // Serializing and reading back keeps every trigger and filter intact with zero issues.
    const serialized = serializeAutomationDraft(draft);
    const reRead = readFactoryAutomations([
      FACTORY_YML,
      ORCHESTRATOR_FILE,
      { path: 'automations/multi-rule/automation.md', content: serialized },
    ]);
    expect(reRead.allIssues).toEqual([]);
    const again = reRead.automations[0];
    expect(again).toBeDefined();
    if (!again) return;
    expect(isEditorDraftEqual(draft, editorDraftFromRecord(again))).toBe(true);
  });

  it('safely quotes special YAML scalars in filters and round-trips cleanly', () => {
    const draft: AutomationEditorDraft = {
      name: 'special-filters',
      enabled: true,
      agent: null,
      rules: [
        {
          id: 'rule-1',
          events: ['pull_request_opened'],
          filter: {
            ...EMPTY_FILTER,
            reposIn: ['sprocket/catalog-portal'],
            baseBranchesIn: ['release/*', 'true'],
            labelsIn: ['priority: high', 'needs "qa"'],
            labelsNotIn: ['123', '#wip'],
            authorsNotIn: ['dependabot[bot]'],
            skipBots: 'self',
          },
        },
      ],
      customTriggers: [],
      prompt: 'Check the PR thoroughly.',
    };

    const content = serializeAutomationDraft(draft);
    const snapshot = readFactoryAutomations([
      FACTORY_YML,
      ORCHESTRATOR_FILE,
      { path: 'automations/special-filters/automation.md', content },
    ]);
    expect(snapshot.allIssues).toEqual([]);
    const parsed = snapshot.automations[0];
    expect(parsed).toBeDefined();
    if (!parsed) return;
    expect(parsed.triggers[0]?.filter).toEqual({
      repos: { in: ['sprocket/catalog-portal'] },
      base_branches: { in: ['release/*', 'true'] },
      labels: { in: ['priority: high', 'needs "qa"'], not_in: ['123', '#wip'] },
      authors: { not_in: ['dependabot[bot]'] },
      skip_bots: 'self',
    });
  });
});

describe('surgical enabled toggle', () => {
  it('flips an existing enabled line while preserving comments and prompt byte-for-byte', () => {
    const raw = [
      '---',
      '# Keep this team note.',
      'enabled: false # paused for now',
      'triggers:',
      '  - provider: github',
      '    event: pull_request_opened',
      '---',
      '',
      'Prompt stays untouched.',
      '',
    ].join('\n');

    const enabledText = toggleAutomationContent(raw, true);
    expect(enabledText).toBe(
      [
        '---',
        '# Keep this team note.',
        'enabled: true # paused for now',
        'triggers:',
        '  - provider: github',
        '    event: pull_request_opened',
        '---',
        '',
        'Prompt stays untouched.',
        '',
      ].join('\n'),
    );
  });

  it('inserts enabled: false when the file omitted enabled', () => {
    const result = toggleAutomationInFiles(
      [FACTORY_YML, ORCHESTRATOR_FILE, REVIEW_AUTOMATION],
      'review-pull-requests',
      false,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const after = readFactoryAutomations(result.files);
    expect(after.allIssues).toEqual([]);
    expect(after.automations[0]?.enabled).toBe(false);
    expect(after.automations[0]?.triggers).toHaveLength(2);
  });

  it('refuses toggling when the factory has validation issues', () => {
    const result = toggleAutomationInFiles([REVIEW_AUTOMATION], 'review-pull-requests', false);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('invalid');
      expect(result.issues?.length).toBeGreaterThan(0);
    }
  });
});

describe('creating, renaming, scaffolding, and deleting automations', () => {
  it('scaffolds a starter orchestrator when adding to a blank factory', () => {
    const draft = blankAutomationDraft(new Set());
    const saved = applyAutomationDraftToFiles([FACTORY_YML], {
      originalName: null,
      draft,
      scaffoldOrchestrator: true,
    });
    expect(saved.scaffoldedOrchestrator).toBe(true);
    expect(saved.issues).toEqual([]);
    expect(saved.files.map((f) => f.path).sort()).toEqual([
      'agents/orchestrator/agent.md',
      `automations/${draft.name}/automation.md`,
      'factory.yml',
    ]);
  });

  it('renames an automation folder cleanly without leaving the old file behind', () => {
    const snapshot = readFactoryAutomations([FACTORY_YML, ORCHESTRATOR_FILE, REVIEW_AUTOMATION]);
    const record = snapshot.automations[0];
    expect(record).toBeDefined();
    if (!record) return;

    const draft = { ...editorDraftFromRecord(record), name: 'code-review-pr' };
    const saved = applyAutomationDraftToFiles([FACTORY_YML, ORCHESTRATOR_FILE, REVIEW_AUTOMATION], {
      originalName: 'review-pull-requests',
      draft,
    });
    expect(saved.issues).toEqual([]);
    expect(saved.files.map((f) => f.path).sort()).toEqual([
      'agents/orchestrator/agent.md',
      'automations/code-review-pr/automation.md',
      'factory.yml',
    ]);
  });

  it('deletes an automation cleanly', () => {
    const removed = deleteAutomationFromFiles(
      [FACTORY_YML, ORCHESTRATOR_FILE, REVIEW_AUTOMATION],
      'review-pull-requests',
    );
    expect(removed.issues).toEqual([]);
    expect(removed.files).toEqual([FACTORY_YML, ORCHESTRATOR_FILE]);
  });
});

describe('helpers and naming rules', () => {
  it('humanizes slugs and preserves common acronyms', () => {
    expect(humanizeAutomationName('review-pull-requests')).toBe('Review pull requests');
    expect(humanizeAutomationName('security-pr-guard')).toBe('Security PR guard');
    expect(humanizeAutomationName('api-db-check')).toBe('API DB check');
  });

  it('extracts a clean one-line prompt preview', () => {
    expect(promptSummary('# Heading\n\nInspect **every** `diff` carefully.\nMore lines.')).toBe(
      'Inspect every diff carefully.',
    );
  });

  it('validates names and chooses unique slugs', () => {
    const taken = new Set(['review-pr', 'review-pr-2']);
    expect(uniqueAutomationName('review-pr', taken)).toBe('review-pr-3');
    expect(checkAutomationName('review-pr', null, taken).ok).toBe(false);
    expect(checkAutomationName('review-pr', 'review-pr', taken).ok).toBe(true);
    expect(checkAutomationName('Bad Name', null, taken).ok).toBe(false);
    expect(checkAutomationName('', null, taken).ok).toBe(false);
  });

  it('summarizes triggers and filters accurately', () => {
    const filter = { ...EMPTY_FILTER, baseBranchesIn: ['main'], skipBots: 'none' as const };
    expect(filterCountOf(filter)).toBe(2);
    expect(filterPillsOf(filter)).toEqual(['base: main', 'includes bots']);
    const summary = summarizeTriggers([
      {
        provider: 'github',
        event: 'pull_request_opened',
        filter: { base_branches: { in: ['main'] } },
      },
      { provider: 'github', event: 'pull_request_ready', filter: {} },
    ]);
    expect(summary.provider).toBe('github');
    expect(summary.live).toBe(true);
    expect(summary.eventLabels).toEqual(['Opened', 'Ready for review']);
    expect(summary.filterCount).toBe(1);

    // Events sharing the exact same filter rule should not multiply the filter count.
    const sharedFilter = {
      repos: { in: ['sprocket/catalog-portal'] },
      base_branches: { in: ['main'] },
    };
    const grouped = summarizeTriggers([
      { provider: 'github', event: 'pull_request_opened', filter: sharedFilter },
      { provider: 'github', event: 'pull_request_ready', filter: sharedFilter },
      { provider: 'github', event: 'pull_request_reopened', filter: sharedFilter },
    ]);
    expect(grouped.eventLabels).toEqual(['Opened', 'Ready for review', 'Reopened']);
    expect(grouped.filterCount).toBe(2);
  });
});
