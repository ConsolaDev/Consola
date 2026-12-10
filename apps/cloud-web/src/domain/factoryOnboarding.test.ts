import { describe, expect, it } from 'vitest';
import type { Factory, FactorySave, FactoryVersion } from './factories';
import { checkFactory } from './factoryCheck';
import {
  applyHarness,
  applyRepositories,
  canContinue,
  CREATE_REFUSAL_STEP,
  createRefusalStep,
  creationAfter,
  defaultOriginOf,
  entryPoints,
  entryPointsOf,
  factoryOf,
  filesFor,
  IDLE,
  mayCreate,
  mayRetry,
  newOnboardingDraft,
  readiness,
  SCRATCH,
  SCRATCH_FILES,
  saveOf,
  STEP_PHASE,
  startsSession,
  stepsFor,
  withHarness,
  withName,
  withOrigin,
  withRepositories,
  withTeam,
  withTeams,
} from './factoryOnboarding';
import type { Creation, OnboardingTemplate, Origin } from './factoryOnboarding';
import {
  continueRefusalWords,
  createRefusalWords,
  fillRefusalWords,
  startsWords,
} from './factoryOnboardingMessages';
import type { Team } from './teams';

const general: Team = { id: 't-1', name: 'General', first: true, memberIds: [], invitationIds: [] };
const platform: Team = {
  id: 't-2',
  name: 'Platform',
  first: false,
  memberIds: [],
  invitationIds: [],
};

const ORCHESTRATOR = `---
description: Leads the review.
agentType: ORCHESTRATOR
model: claude-opus-5-5
---
Dispatch the reviewer for each pull request.
`;

const REVIEWER = `---
description: Reviews changes.
agentType: REVIEW
model: claude-sonnet-5-5
---
Review the change carefully.
`;

const AUTOMATION = `---
triggers:
  - provider: github
    event: pull_request_opened
---
A pull request was opened: review it.
`;

const reviewTeam: OnboardingTemplate = {
  id: 'code-review-team',
  name: 'Code review team',
  summary: 'Reviews pull requests',
  description: 'An orchestrator that dispatches a reviewer on each pull request.',
  connections: { github: 'required', slack: 'unused' },
  agents: [
    { name: 'orchestrator', description: 'Leads the review.', agentType: 'ORCHESTRATOR' },
    { name: 'reviewer', description: 'Reviews changes.', agentType: 'REVIEW' },
  ],
  starts: [
    { provider: 'github', event: 'pull_request_opened' },
    { provider: 'github', event: 'pull_request_ready' },
  ],
  files: [
    { path: 'agents/orchestrator/agent.md', content: ORCHESTRATOR },
    { path: 'agents/reviewer/agent.md', content: REVIEWER },
    { path: 'automations/review/automation.md', content: AUTOMATION },
  ],
};

const slackHelper: OnboardingTemplate = {
  ...reviewTeam,
  id: 'slack-helper',
  name: 'Slack helper',
  connections: { github: 'unused', slack: 'required' },
  starts: [],
};

const review: Origin = { kind: 'template', template: reviewTeam };
const scratch: Origin = { kind: 'scratch' };

const factory: Factory = {
  id: 'f-1',
  name: 'Code review team',
  teamId: 't-1',
  source: { kind: 'stored' },
  latestVersion: 1,
  updatedAt: '2026-12-07T10:00:00Z',
  starredAt: null,
};

const version: FactoryVersion = {
  factoryId: 'f-1',
  version: 2,
  savedAt: '2026-12-07T10:00:05Z',
  savedBy: 'u-1',
  files: [],
};

function contentOf(files: ReadonlyArray<{ path: string; content: string }>, path: string) {
  return files.find((file) => file.path === path)?.content;
}

describe('Start from scratch', () => {
  it('is one orchestrator the checker finds no problem with', () => {
    expect(SCRATCH.files).toBe(SCRATCH_FILES);
    expect(SCRATCH_FILES.map((file) => file.path)).toEqual(['agents/orchestrator/agent.md']);
    expect(checkFactory(SCRATCH_FILES)).toEqual([]);
  });

  it('still has no problem on Codex, working in a repository', () => {
    const files = filesFor(scratch, {
      harness: 'codex',
      repositories: ['sprocket/catalog-portal'],
    });
    expect(checkFactory(files)).toEqual([]);
  });
});

describe('the steps', () => {
  it('shows the intro only on a first factory', () => {
    expect(stepsFor(scratch, { firstRun: true })).toEqual([
      'intro',
      'goal',
      'github',
      'details',
      'model',
      'slack',
      'ready',
    ]);
    expect(stepsFor(scratch, { firstRun: false })[0]).toBe('goal');
  });

  it('leaves out a connection the origin never uses', () => {
    expect(stepsFor(review, { firstRun: false })).toEqual([
      'goal',
      'github',
      'details',
      'model',
      'ready',
    ]);
    expect(stepsFor({ kind: 'template', template: slackHelper }, { firstRun: false })).toEqual([
      'goal',
      'details',
      'model',
      'slack',
      'ready',
    ]);
  });

  it('makes the factory on leaving the model step, and not before', () => {
    const phases = stepsFor(scratch, { firstRun: true }).map((step) => STEP_PHASE[step]);
    expect(phases).toEqual(['draft', 'draft', 'draft', 'draft', 'create', 'made', 'made']);
  });

  it('streamlines first-run workspace onboarding when intro, details, and Slack are deferred', () => {
    expect(
      stepsFor(scratch, {
        firstRun: true,
        skipIntro: true,
        inlineDetails: true,
        deferSlack: true,
      }),
    ).toEqual(['goal', 'github', 'model', 'ready']);
    expect(createRefusalStep('name-taken', true)).toBe('goal');
    expect(createRefusalStep('name-taken', false)).toBe('details');
  });

  it('picks code-review-team by default when templates load, or honors an initialTemplateId', () => {
    expect(defaultOriginOf([slackHelper, reviewTeam])).toEqual({
      kind: 'template',
      template: reviewTeam,
    });
    expect(defaultOriginOf([slackHelper, reviewTeam], 'slack-helper')).toEqual({
      kind: 'template',
      template: slackHelper,
    });
    expect(defaultOriginOf([slackHelper, reviewTeam], 'scratch')).toEqual({ kind: 'scratch' });
    expect(defaultOriginOf([])).toBeNull();
  });
});

describe('the draft', () => {
  it('chooses the team only when the person can choose one', () => {
    expect(newOnboardingDraft([general]).teamId).toBe('t-1');
    expect(newOnboardingDraft([general, platform]).teamId).toBeNull();
    expect(newOnboardingDraft([]).teamId).toBeNull();
  });

  it('names the factory after the template until the person types a name', () => {
    let draft = withOrigin(newOnboardingDraft([general]), review);
    expect(draft.name).toBe('Code review team');
    draft = withOrigin(draft, scratch);
    expect(draft.name).toBe('');
    draft = withOrigin(withName(draft, 'Reviews'), review);
    expect(draft.name).toBe('Reviews');
  });

  it('keeps a name it was opened with', () => {
    const draft = withOrigin(newOnboardingDraft([general], 'Releases'), review);
    expect(draft.name).toBe('Releases');
  });

  it('lets a cleared name follow the next template again', () => {
    const draft = withOrigin(withName(withName(newOnboardingDraft([]), 'Mine'), ''), review);
    expect(draft.name).toBe('Code review team');
  });

  it('keeps each repository once, in picking order', () => {
    const draft = withRepositories(newOnboardingDraft([]), [
      'sprocket/catalog-portal',
      'sprocket/api',
      'Sprocket/Catalog-Portal',
    ]);
    expect(draft.repositories).toEqual(['sprocket/catalog-portal', 'sprocket/api']);
  });

  it('drops a team no longer listed, and chooses the only one left', () => {
    const onPlatform = withTeam(newOnboardingDraft([general, platform]), 't-2');
    expect(withTeams(onPlatform, [general, platform])).toBe(onPlatform);
    expect(withTeams(onPlatform, [general]).teamId).toBe('t-1');
    const ops: Team = { ...platform, id: 't-3', name: 'Ops' };
    expect(withTeams(onPlatform, [general, ops]).teamId).toBeNull();
    expect(withTeams(onPlatform, []).teamId).toBeNull();
  });

  it('takes the team and harness picked', () => {
    const draft = withHarness(withTeam(newOnboardingDraft([general, platform]), 't-2'), 'codex');
    expect(draft.teamId).toBe('t-2');
    expect(draft.harness).toBe('codex');
  });
});

describe('leaving a step', () => {
  const teams = [general, platform];

  it('holds the goal until an origin is picked', () => {
    const draft = newOnboardingDraft(teams);
    const held = canContinue('goal', draft, { teams });
    expect(held).toEqual({ ok: false, reason: { kind: 'origin-missing' } });
    expect(canContinue('goal', withOrigin(draft, scratch), { teams })).toEqual({ ok: true });
  });

  it('holds the details until the API would take the name and team', () => {
    const draft = withOrigin(newOnboardingDraft(teams), scratch);
    expect(canContinue('details', draft, { teams })).toEqual({
      ok: false,
      reason: { kind: 'factory-invalid', problems: ['name_missing', 'team_missing'] },
    });
    const filled = withTeam(withName(draft, 'Releases'), 't-1');
    expect(canContinue('details', filled, { teams })).toEqual({ ok: true });
  });

  it('validates factory name and team on goal when inlineDetails is active', () => {
    const draft = withOrigin(newOnboardingDraft([general]), scratch);
    expect(canContinue('goal', draft, { teams: [general], inlineDetails: true })).toEqual({
      ok: false,
      reason: { kind: 'factory-invalid', problems: ['name_missing'] },
    });
    expect(
      canContinue('goal', withName(draft, 'Releases'), { teams: [general], inlineDetails: true }),
    ).toEqual({ ok: true });
  });

  it('never holds a connection or the model key', () => {
    const draft = newOnboardingDraft(teams);
    for (const step of ['github', 'model', 'slack'] as const) {
      expect(canContinue(step, draft, { teams })).toEqual({ ok: true });
    }
  });

  it('says why in words', () => {
    expect(continueRefusalWords({ kind: 'origin-missing' })).toBe(
      'Pick a template, or start from scratch.',
    );
    expect(continueRefusalWords({ kind: 'factory-invalid', problems: ['team_missing'] })).toBe(
      'Choose the team that owns it.',
    );
  });
});

describe('the files', () => {
  it('keeps every file as written on Claude', () => {
    expect(applyHarness(reviewTeam.files, 'claude')).toEqual(reviewTeam.files);
  });

  it('puts every agent on Codex and drops its Claude model', () => {
    const files = applyHarness(reviewTeam.files, 'codex');
    expect(contentOf(files, 'agents/reviewer/agent.md')).toBe(`---
description: Reviews changes.
agentType: REVIEW
harness: codex
---
Review the change carefully.
`);
    expect(contentOf(files, 'automations/review/automation.md')).toBe(AUTOMATION);
    expect(checkFactory(files)).toEqual([]);
  });

  it('sets Codex once over a harness already named', () => {
    const named = [
      {
        path: 'agents/a/agent.md',
        content: '---\ndescription: A.\nharness: claude\nagentType: ORCHESTRATOR\n---\nBody.\n',
      },
    ];
    expect(contentOf(applyHarness(named, 'codex'), 'agents/a/agent.md')).toBe(
      '---\ndescription: A.\nagentType: ORCHESTRATOR\nharness: codex\n---\nBody.\n',
    );
  });

  it('writes a factory.yml listing the repositories', () => {
    const files = applyRepositories(reviewTeam.files, ['sprocket/catalog-portal', 'sprocket/api']);
    expect(contentOf(files, 'factory.yml')).toBe(
      'version: 1\nrepos:\n  - sprocket/catalog-portal\n  - sprocket/api\n',
    );
    expect(checkFactory(files)).toEqual([]);
  });

  it('leaves the files alone with no repository and no factory.yml', () => {
    expect(applyRepositories(reviewTeam.files, [])).toEqual(reviewTeam.files);
  });

  it('replaces an existing repos: list and keeps the other lines', () => {
    const yml = (content: string) => [{ path: 'factory.yml', content }];
    const block = '# The team.\nversion: 1\nrepos:\n  - sprocket/old\n\n  - sprocket/older\n';
    expect(contentOf(applyRepositories(yml(block), ['sprocket/new']), 'factory.yml')).toBe(
      '# The team.\nversion: 1\nrepos:\n  - sprocket/new\n',
    );
    const flow = 'version: 1\nrepos: [sprocket/old]\n# kept\n';
    expect(contentOf(applyRepositories(yml(flow), ['sprocket/new']), 'factory.yml')).toBe(
      'version: 1\nrepos:\n  - sprocket/new\n# kept\n',
    );
    expect(contentOf(applyRepositories(yml(flow), []), 'factory.yml')).toBe('version: 1\n# kept\n');
    expect(contentOf(applyRepositories(yml('version: 1\n'), ['sprocket/new']), 'factory.yml')).toBe(
      'version: 1\nrepos:\n  - sprocket/new\n',
    );
    const written = applyRepositories(yml(block), ['sprocket/new']);
    expect(checkFactory([...written, ...reviewTeam.files])).toEqual([]);
  });

  it('applies the harness and the repositories together', () => {
    const files = filesFor(review, { harness: 'codex', repositories: ['sprocket/catalog-portal'] });
    expect(files.map((file) => file.path).sort()).toEqual([
      'agents/orchestrator/agent.md',
      'agents/reviewer/agent.md',
      'automations/review/automation.md',
      'factory.yml',
    ]);
    expect(contentOf(files, 'agents/orchestrator/agent.md')).toContain('harness: codex');
    expect(checkFactory(files)).toEqual([]);
  });
});

describe('making the factory', () => {
  const files = filesFor(review, { harness: 'claude', repositories: [] });
  const run = (...events: Array<Parameters<typeof creationAfter>[1]>): Creation =>
    events.reduce(creationAfter, IDLE);
  const unavailable: FactorySave = { kind: 'unavailable' };

  it('creates the factory, then saves its files from the empty version', () => {
    const filling = run(
      { kind: 'create', files },
      { kind: 'create-answered', answer: { kind: 'changed', factory } },
    );
    expect(saveOf(filling)).toEqual({ factoryId: 'f-1', baseVersion: 1, files });
    const done = creationAfter(filling, {
      kind: 'fill-answered',
      answer: { kind: 'saved', version },
    });
    expect(done).toEqual({ kind: 'created', factory: { ...factory, latestVersion: 2 } });
    expect(saveOf(done)).toBeNull();
  });

  it('sends no second create while one is on its way or once one is made', () => {
    const creating = run({ kind: 'create', files });
    expect(creationAfter(creating, { kind: 'create', files: [] })).toBe(creating);
    const filling = creationAfter(creating, {
      kind: 'create-answered',
      answer: { kind: 'changed', factory },
    });
    expect(creationAfter(filling, { kind: 'create', files })).toBe(filling);
  });

  it('lets Create make a factory only before one is asked for, or after a refusal', () => {
    const creating = run({ kind: 'create', files });
    const refused = run(
      { kind: 'create', files },
      { kind: 'create-answered', answer: { kind: 'unavailable' } },
    );
    const filling = creationAfter(creating, {
      kind: 'create-answered',
      answer: { kind: 'changed', factory },
    });
    expect(mayCreate(IDLE)).toBe(true);
    expect(mayCreate(refused)).toBe(true);
    expect(mayCreate(creating)).toBe(false);
    expect(mayCreate(filling)).toBe(false);
    expect(mayRetry(filling)).toBe(false);
  });

  it('starts a session only once the files are saved', () => {
    const filling = run(
      { kind: 'create', files },
      { kind: 'create-answered', answer: { kind: 'changed', factory } },
    );
    const unsaved = creationAfter(filling, {
      kind: 'fill-answered',
      answer: { kind: 'invalid', issues: [{ message: 'x', path: '' }] },
    });
    const saved = creationAfter(filling, {
      kind: 'fill-answered',
      answer: { kind: 'saved', version },
    });
    expect(startsSession(unsaved)).toBe(false);
    expect(startsSession(filling)).toBe(false);
    expect(startsSession(saved)).toBe(true);
  });

  it('retries a failed save with the same files, on the same factory', () => {
    const failed = run(
      { kind: 'create', files },
      { kind: 'create-answered', answer: { kind: 'changed', factory } },
      { kind: 'fill-answered', answer: unavailable },
    );
    expect(failed.kind).toBe('fill-failed');
    expect(mayRetry(failed)).toBe(true);
    expect(factoryOf(failed)).toEqual(factory);
    expect(creationAfter(failed, { kind: 'create', files: [] })).toBe(failed);
    const again = creationAfter(failed, { kind: 'retry' });
    expect(saveOf(again)).toEqual({ factoryId: 'f-1', baseVersion: 1, files });
  });

  it('offers no retry a save would fail again', () => {
    const failed = run(
      { kind: 'create', files },
      { kind: 'create-answered', answer: { kind: 'changed', factory } },
      { kind: 'fill-answered', answer: { kind: 'version-moved', latestVersion: 2 } },
    );
    expect(mayRetry(failed)).toBe(false);
    expect(creationAfter(failed, { kind: 'retry' })).toBe(failed);
  });

  it('lets a refused create be tried again, and sends the person where they can fix it', () => {
    const refused = run(
      { kind: 'create', files },
      { kind: 'create-answered', answer: { kind: 'name-taken' } },
    );
    expect(refused).toEqual({ kind: 'create-failed', reason: { kind: 'name-taken' } });
    expect(factoryOf(refused)).toBeNull();
    expect(CREATE_REFUSAL_STEP['name-taken']).toBe('details');
    expect(CREATE_REFUSAL_STEP.unavailable).toBe('model');
    expect(creationAfter(refused, { kind: 'create', files }).kind).toBe('creating');
  });

  it('ignores an answer that comes when nothing waits for it', () => {
    expect(creationAfter(IDLE, { kind: 'fill-answered', answer: unavailable })).toBe(IDLE);
    expect(
      creationAfter(IDLE, { kind: 'create-answered', answer: { kind: 'changed', factory } }),
    ).toBe(IDLE);
  });

  it('says each failure in words', () => {
    expect(createRefusalWords({ kind: 'name-taken' })).toBe(
      'Another factory already has that name.',
    );
    expect(fillRefusalWords({ kind: 'invalid', issues: [{ message: 'x', path: '' }] })).toBe(
      'The factory is made, but its files have 1 problem, so they weren’t saved. Open its definition to fix them.',
    );
    expect(fillRefusalWords({ kind: 'too-large' })).toBe(
      'The factory is made, but its files weren’t saved. These files are more than a factory can hold, so nothing was saved.',
    );
  });
});

describe('how work reaches it', () => {
  it('says one pull request event as what happens, and names an unknown one as sent', () => {
    expect(startsWords([{ provider: 'github', event: 'pull_request_opened' }])).toEqual([
      { provider: 'github', words: 'A pull request is opened' },
    ]);
    expect(startsWords([{ provider: 'github', event: 'issue_opened' }])).toEqual([
      { provider: 'github', words: 'GitHub sends issue_opened' },
    ]);
  });

  it('says a provider’s pull request events in one sentence, each once', () => {
    expect(
      startsWords([
        { provider: 'github', event: 'pull_request_opened' },
        { provider: 'github', event: 'issue_opened' },
        { provider: 'github', event: 'pull_request_ready' },
        { provider: 'github', event: 'pull_request_opened' },
        { provider: 'github', event: 'pull_request_reopened' },
        { provider: 'github', event: 'issue_opened' },
      ]),
    ).toEqual([
      { provider: 'github', words: 'A pull request is opened, marked ready or reopened' },
      { provider: 'github', words: 'GitHub sends issue_opened' },
    ]);
    expect(
      startsWords([
        { provider: 'github', event: 'pull_request_merged' },
        { provider: 'github', event: 'pull_request_closed' },
      ]),
    ).toEqual([
      { provider: 'github', words: 'A pull request is merged or closed without merging' },
    ]);
  });

  it('lists its starts, a new session, and Slack only where it is on', () => {
    expect(entryPoints(review, true)).toEqual([
      'A pull request is opened or marked ready',
      'A new session in Consola',
    ]);
    expect(entryPoints(scratch, true)).toEqual(['A new session in Consola', 'A mention in Slack']);
    expect(entryPoints(scratch, false)).toEqual(['A new session in Consola']);
  });

  it('says where each way in comes from', () => {
    expect(entryPointsOf(review, true).map((entry) => entry.source)).toEqual(['github', 'consola']);
    expect(entryPointsOf(scratch, true).map((entry) => entry.source)).toEqual(['consola', 'slack']);
  });
});

describe('the Ready screen', () => {
  const draft = withRepositories(withOrigin(newOnboardingDraft([general]), review), [
    'sprocket/catalog-portal',
  ]);

  it('is ready with GitHub connected and the key set', () => {
    const ready = readiness(draft, {
      github: { kind: 'connected', count: 1 },
      slackApp: null,
      modelKey: 'set',
    });
    expect(ready.missingRequired).toBe(false);
    expect(ready.items.map(({ id, state, words }) => ({ id, state, words }))).toEqual([
      { id: 'github', state: 'connected', words: 'Connected, working in sprocket/catalog-portal' },
      { id: 'slack', state: 'not-needed', words: 'Not needed' },
      { id: 'model-key', state: 'set', words: 'Set' },
    ]);
  });

  it('counts a required connection skipped, and a key not set, as missing', () => {
    const ready = readiness(withHarness(draft, 'codex'), {
      github: { kind: 'not-connected' },
      slackApp: null,
      modelKey: 'not_set',
    });
    expect(ready.missingRequired).toBe(true);
    expect(ready.items.filter((item) => item.missing).map((item) => item.id)).toEqual([
      'github',
      'model-key',
    ]);
    expect(ready.items.find((item) => item.id === 'model-key')).toMatchObject({
      label: 'Codex key',
      words: 'Not set: sessions on Codex can’t start',
    });
  });

  it('counts an optional connection skipped as nothing missing', () => {
    const ready = readiness(withOrigin(newOnboardingDraft([general]), scratch), {
      github: { kind: 'not-connected' },
      slackApp: { state: 'awaiting_install' },
      modelKey: 'set',
    });
    expect(ready.missingRequired).toBe(false);
    expect(ready.items.slice(0, 2).map((item) => item.state)).toEqual(['skipped', 'skipped']);
  });

  it('says Slack is connected once its app is in Slack', () => {
    const ready = readiness(
      withOrigin(newOnboardingDraft([]), { kind: 'template', template: slackHelper }),
      {
        github: { kind: 'loading' },
        slackApp: { state: 'installed' },
        modelKey: 'needs_entering',
      },
    );
    expect(ready.items.map((item) => item.state)).toEqual([
      'not-needed',
      'connected',
      'needs_entering',
    ]);
  });

  it('omits Slack from the Ready checklist when Slack is deferred off first-run', () => {
    const ready = readiness(
      withOrigin(newOnboardingDraft([general]), { kind: 'template', template: slackHelper }),
      {
        github: { kind: 'not-connected' },
        slackApp: null,
        modelKey: 'set',
      },
      { deferSlack: true },
    );
    expect(ready.items.map((item) => item.id)).toEqual(['github', 'model-key']);
    expect(ready.missingRequired).toBe(false);
  });
});
