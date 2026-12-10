import { describe, expect, it } from 'vitest';
import type { Connections } from './connections';
import { SCRATCH } from './factoryOnboarding';
import type { OnboardingTemplate, ReadinessItem } from './factoryOnboarding';
import { DESCRIBED_WORDS, nameReaction } from './factoryOnboardingMessages';
import {
  agentModelsOf,
  backStep,
  factorySettingsAddress,
  finishAddress,
  goalIdOf,
  goalOptions,
  keyHelpOf,
  keyStateOf,
  keyUsable,
  likelyHandle,
  movedTo,
  nextStep,
  progressOf,
  repositoriesMatching,
  repositoriesOf,
  shownGoal,
  shownName,
  toggledRepository,
} from './factoryOnboardingView';

const review: OnboardingTemplate = {
  id: 'code-review-team',
  name: 'Code review team',
  summary: 'Reviews every pull request',
  description: 'An orchestrator and a reviewer.',
  connections: { github: 'required', slack: 'optional' },
  agents: [
    { name: 'orchestrator', description: 'Leads the review.', agentType: 'ORCHESTRATOR' },
    { name: 'reviewer', description: 'Reviews changes.', agentType: 'REVIEW' },
  ],
  starts: [{ provider: 'github', event: 'pull_request_opened' }],
  files: [
    {
      path: 'agents/orchestrator/agent.md',
      content:
        '---\ndescription: Leads the review.\nagentType: ORCHESTRATOR\nmodel: claude-opus-5-5\n---\nLead.\n',
    },
    {
      path: 'agents/reviewer/agent.md',
      content:
        '---\ndescription: Reviews changes.\nagentType: REVIEW\nmodel: "claude-sonnet-5-5"\n---\nReview.\n',
    },
  ],
};

const qa: OnboardingTemplate = {
  ...review,
  id: 'codebase-qa',
  name: 'Codebase Q&A',
  summary: 'Answers questions about your code in Slack',
};

describe('the goal’s list', () => {
  it('lists scratch first, then the templates, then the origin that comes later', () => {
    const ids = goalOptions([review, qa], '', DESCRIBED_WORDS).map((option) => option.id);
    expect(ids).toEqual(['scratch', 'code-review-team', 'codebase-qa', 'described']);
  });

  it('narrows by every word of the search, in a name or a summary', () => {
    expect(goalOptions([review, qa], 'slack questions', DESCRIBED_WORDS).map((o) => o.id)).toEqual([
      'codebase-qa',
    ]);
    expect(goalOptions([review, qa], 'REVIEW', DESCRIBED_WORDS).map((o) => o.id)).toEqual([
      'code-review-team',
    ]);
    expect(goalOptions([review, qa], 'agent', DESCRIBED_WORDS).map((o) => o.id)).toEqual([
      'described',
    ]);
  });

  it('keeps the chosen row while the search shows it, else shows the first one it does', () => {
    const all = goalOptions([review, qa], '', DESCRIBED_WORDS);
    expect(shownGoal(all, 'codebase-qa')?.id).toBe('codebase-qa');
    const slack = goalOptions([review, qa], 'slack', DESCRIBED_WORDS);
    expect(shownGoal(slack, 'code-review-team')?.id).toBe('codebase-qa');
    expect(shownGoal(slack, null)?.id).toBe('codebase-qa');
  });

  it('shows no row chosen when the search shows no origin', () => {
    expect(
      shownGoal(goalOptions([review, qa], 'nothing like it', DESCRIBED_WORDS), 'scratch'),
    ).toBe(null);
    expect(shownGoal(goalOptions([review, qa], 'agent', DESCRIBED_WORDS), 'scratch')).toBeNull();
  });

  it('names an origin’s row', () => {
    expect(goalIdOf(null)).toBeNull();
    expect(goalIdOf({ kind: 'scratch' })).toBe('scratch');
    expect(goalIdOf({ kind: 'template', template: qa })).toBe('codebase-qa');
  });

  it('moves over the rows that can be picked, and stays at the ends', () => {
    const options = goalOptions([review, qa], '', DESCRIBED_WORDS);
    expect(movedTo(options, null, 'ArrowDown')?.id).toBe('scratch');
    expect(movedTo(options, null, 'ArrowUp')?.id).toBe('codebase-qa');
    expect(movedTo(options, 'scratch', 'ArrowDown')?.id).toBe('code-review-team');
    expect(movedTo(options, 'codebase-qa', 'ArrowDown')?.id).toBe('codebase-qa');
    expect(movedTo(options, 'scratch', 'ArrowUp')?.id).toBe('scratch');
    expect(movedTo(options, 'code-review-team', 'End')?.id).toBe('codebase-qa');
    expect(movedTo(options, 'codebase-qa', 'Home')?.id).toBe('scratch');
    expect(movedTo(options, 'hidden-by-search', 'ArrowDown')?.id).toBe('scratch');
    expect(movedTo(goalOptions([], 'agent', DESCRIBED_WORDS), null, 'ArrowDown')).toBeNull();
  });
});

const connections = (installations: Connections['github']['installations']): Connections => ({
  canManage: true,
  github: { configured: true, installations },
});

const installation = (
  login: string,
  repositories: Connections['github']['installations'][number]['repositories'],
): Connections['github']['installations'][number] => ({
  id: login.length,
  account: { id: login.length, login, type: 'Organization' },
  connectedAt: '2026-12-01T10:00:00Z',
  settingsUrl: `https://github.com/organizations/${login}/settings/installations/1`,
  repositories,
  workflows: 'accepted',
});

const repo = (fullName: string, isPrivate = false) => ({
  id: fullName.length,
  fullName,
  private: isPrivate,
  url: `https://github.com/${fullName}`,
});

describe('the repositories', () => {
  it('lists each once, in the installations’ order, and names the ones GitHub did not list', () => {
    const { repositories, unlisted } = repositoriesOf(
      connections([
        installation('sprocket', {
          kind: 'listed',
          repositories: [repo('sprocket/catalog-portal', true), repo('sprocket/api')],
        }),
        installation('gone-org', { kind: 'gone' }),
        installation('sprocket-labs', {
          kind: 'listed',
          repositories: [repo('Sprocket/Catalog-Portal'), repo('sprocket-labs/site')],
        }),
      ]),
    );
    expect(repositories).toEqual([
      { fullName: 'sprocket/catalog-portal', private: true, account: 'sprocket' },
      { fullName: 'sprocket/api', private: false, account: 'sprocket' },
      { fullName: 'sprocket-labs/site', private: false, account: 'sprocket-labs' },
    ]);
    expect(unlisted).toEqual([{ account: 'gone-org', why: 'gone' }]);
  });

  it('narrows by the search', () => {
    const { repositories } = repositoriesOf(
      connections([
        installation('sprocket', {
          kind: 'listed',
          repositories: [repo('sprocket/catalog-portal'), repo('sprocket/api')],
        }),
      ]),
    );
    expect(repositoriesMatching(repositories, 'catalog').map((r) => r.fullName)).toEqual([
      'sprocket/catalog-portal',
    ]);
  });

  it('adds a pressed repository at the end, and takes it out whatever its case', () => {
    expect(toggledRepository(['sprocket/api'], 'sprocket/site')).toEqual([
      'sprocket/api',
      'sprocket/site',
    ]);
    expect(toggledRepository(['sprocket/api', 'sprocket/site'], 'Sprocket/API')).toEqual([
      'sprocket/site',
    ]);
  });
});

describe('a harness’s key', () => {
  const keys = {
    configured: true,
    canManage: true,
    keys: [
      { harness: 'claude' as const, state: 'set' as const, setAt: 1_765_000_000 },
      { harness: 'codex' as const, state: 'needs_entering' as const, setAt: null },
    ],
  };

  it('stands as the API listed it, not set when it is missing, unknown before a read', () => {
    expect(keyStateOf(keys, 'claude')).toBe('set');
    expect(keyStateOf(keys, 'codex')).toBe('needs_entering');
    expect(keyStateOf({ ...keys, keys: [] }, 'codex')).toBe('not_set');
    expect(keyStateOf(null, 'claude')).toBe('unknown');
  });

  it('asks for a key only where one is missing, of whoever may enter it', () => {
    expect(keyHelpOf(null, 'claude')).toBe('unknown');
    expect(keyHelpOf(keys, 'claude')).toBe('ready');
    expect(keyHelpOf(keys, 'codex')).toBe('enter');
    expect(keyHelpOf({ ...keys, canManage: false }, 'codex')).toBe('ask');
    expect(keyHelpOf({ ...keys, configured: false }, 'codex')).toBe('off');
    expect(keyHelpOf({ ...keys, configured: false }, 'claude')).toBe('ready');
  });

  it('is usable only once set', () => {
    expect(keyUsable('set')).toBe(true);
    expect(keyUsable('needs_entering')).toBe(false);
    expect(keyUsable('not_set')).toBe(false);
    expect(keyUsable('unknown')).toBe(false);
  });
});

describe('the agents’ models', () => {
  it('reads each agent’s model from its file on Claude', () => {
    const agents = agentModelsOf({ kind: 'template', template: review }, 'claude');
    expect(agents.map((agent) => [agent.name, agent.model])).toEqual([
      ['orchestrator', { kind: 'named', name: 'Claude Opus 5.5' }],
      ['reviewer', { kind: 'named', name: 'Claude Sonnet 5.5' }],
    ]);
  });

  it('runs every agent on Codex’s default on Codex', () => {
    const agents = agentModelsOf({ kind: 'template', template: review }, 'codex');
    expect(agents.map((agent) => agent.model)).toEqual([
      { kind: 'default', harness: 'codex' },
      { kind: 'default', harness: 'codex' },
    ]);
  });

  it('reads scratch’s one orchestrator, on factory.yml’s default on Claude', () => {
    const [orchestrator, ...others] = agentModelsOf({ kind: 'scratch' }, 'claude');
    expect(others).toEqual([]);
    expect(orchestrator?.name).toBe(SCRATCH.agents[0]?.name);
    expect(orchestrator?.model).toEqual({ kind: 'named', name: 'Claude Sonnet 5.5' });
    const [onCodex] = agentModelsOf({ kind: 'scratch' }, 'codex');
    expect(onCodex?.model).toEqual({ kind: 'default', harness: 'codex' });
  });

  it('runs an agent that names no model on its template’s factory.yml default', () => {
    const files = [
      {
        path: 'agents/orchestrator/agent.md',
        content: '---\ndescription: Leads the review.\nagentType: ORCHESTRATOR\n---\nLead.\n',
      },
      review.files[1],
      {
        path: 'factory.yml',
        content:
          'version: 2\nname: Code review team\nalias: code-review-team\ndefaults:\n  harness: claude\n  model: claude-haiku-5-5\n',
      },
    ].filter((file) => file !== undefined);
    const template = { ...review, files };
    expect(
      agentModelsOf({ kind: 'template', template }, 'claude').map((agent) => agent.model),
    ).toEqual([
      { kind: 'named', name: 'Claude Haiku 5.5' },
      { kind: 'named', name: 'Claude Sonnet 5.5' },
    ]);
    expect(agentModelsOf({ kind: 'template', template }, 'codex').map((a) => a.model)).toEqual([
      { kind: 'default', harness: 'codex' },
      { kind: 'default', harness: 'codex' },
    ]);
  });
});

describe('moving between steps', () => {
  const steps = ['goal', 'github', 'details', 'model', 'slack', 'ready'] as const;

  it('goes back one step until the factory is made, and then only among the made steps', () => {
    expect(backStep(steps, 'goal', false)).toBeNull();
    expect(backStep(steps, 'details', false)).toBe('github');
    expect(backStep(steps, 'model', false)).toBe('details');
    expect(backStep(steps, 'slack', true)).toBeNull();
    expect(backStep(steps, 'ready', true)).toBe('slack');
  });

  it('goes forward one step, and none from the last', () => {
    expect(nextStep(steps, 'model')).toBe('slack');
    expect(nextStep(steps, 'ready')).toBeNull();
  });

  it('counts the bar from the goal, and shows none over the intro', () => {
    const withIntro = ['intro', 'goal', 'details', 'model', 'ready'] as const;
    expect(progressOf(withIntro, 'intro')).toEqual([]);
    expect(progressOf(withIntro, 'goal').map((p) => [p.step, p.state])).toEqual([
      ['goal', 'current'],
      ['details', 'next'],
      ['model', 'next'],
      ['ready', 'next'],
    ]);
  });

  it('marks each step done, shown or to come', () => {
    expect(progressOf(['goal', 'details', 'model'], 'details').map((p) => p.state)).toEqual([
      'done',
      'current',
      'next',
    ]);
  });
});

describe('finishing on the Ready screen', () => {
  const line = (item: Partial<ReadinessItem> & Pick<ReadinessItem, 'id'>): ReadinessItem =>
    ({
      required: false,
      missing: false,
      label: '',
      words: '',
      state: 'skipped',
      ...item,
    }) as ReadinessItem;

  it('sends a skipped connection or a missing key where it is set up', () => {
    expect(finishAddress(line({ id: 'github' }), 'f-1')).toBe('#/settings/connections/github');
    expect(finishAddress(line({ id: 'slack' }), 'f-1')).toBe('#/factories/f-1/settings/slack');
    expect(
      finishAddress(line({ id: 'model-key', state: 'not_set', harness: 'claude' }), 'f-1'),
    ).toBe('#/settings/model-keys');
  });

  it('sends nowhere for a line that is done, not needed or unknown', () => {
    expect(finishAddress(line({ id: 'github', state: 'connected' }), 'f-1')).toBeNull();
    expect(finishAddress(line({ id: 'slack', state: 'not-needed' }), 'f-1')).toBeNull();
    expect(
      finishAddress(line({ id: 'model-key', state: 'set', harness: 'claude' }), 'f-1'),
    ).toBeNull();
    expect(
      finishAddress(line({ id: 'model-key', state: 'unknown', harness: 'claude' }), 'f-1'),
    ).toBeNull();
  });

  it('gives the whole address of a factory’s Slack settings', () => {
    expect(factorySettingsAddress('https://cloud.example', 'f 1')).toBe(
      'https://cloud.example/#/factories/f%201/settings/slack',
    );
  });
});

describe('the previews', () => {
  it('names the factory as typed, else after its template, else with a stand-in', () => {
    const template = { kind: 'template' as const, template: review };
    expect(shownName({ name: '  Releases ', origin: template })).toBe('Releases');
    expect(shownName({ name: ' ', origin: template })).toBe('Code review team');
    expect(shownName({ name: '', origin: { kind: 'scratch' } })).toBe('Your factory');
    expect(shownName({ name: '', origin: null })).toBe('Your factory');
  });

  it('guesses a Slack handle from the name', () => {
    expect(likelyHandle('Code review team')).toBe('code-review-team');
    expect(likelyHandle('  Q&A!  ')).toBe('q-a');
    expect(likelyHandle('…')).toBe('factory');
  });

  it('reacts to a name only as it crosses a length', () => {
    expect(nameReaction('', null)).toBe('Every factory needs a name.');
    expect(nameReaction('Bug fixer', 'Bug fixer')).toBe(
      'Keep the template’s name, or make it yours.',
    );
    expect(nameReaction('QA', null)).toBe('Short and to the point.');
    expect(nameReaction('Releases', null)).toBe(nameReaction('Release', null));
    expect(nameReaction('A'.repeat(40), null)).toBe('A long one. It still fits.');
  });
});
