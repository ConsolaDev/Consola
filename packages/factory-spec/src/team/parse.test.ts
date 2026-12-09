import { describe, expect, it } from 'vitest';
import { CODE_REVIEW_TEAM_FILES } from './codeReviewTeam.generated';
import { parseFactory, storedFactoryFiles } from '../factory';
import { agentFileOf, agentHarnessOf, agentModelOf, hasAgentTeam, parseAgentTeam } from './parse';
import { checkAgentTeamFiles } from './stored';
import type { TeamFile } from './types';

const file = (path: string, content: string): TeamFile => ({ path, content });
const agent = (name: string, front: string, body = `# ${name}\n\nDo the work.\n`) =>
  file(`agents/${name}/agent.md`, `---\n${front}\n---\n${body}`);
const automation = (name: string, front: string, body = 'Review it.\n') =>
  file(`automations/${name}/automation.md`, `---\n${front}\n---\n${body}`);
const GITHUB_OPENED = 'triggers:\n  - provider: github\n    event: pull_request_opened';
const ORCHESTRATOR = agent('orchestrator', 'agentType: ORCHESTRATOR');

describe('hasAgentTeam', () => {
  it('sees an agent or an automation of the agent team layout', () => {
    expect(hasAgentTeam(CODE_REVIEW_TEAM_FILES)).toBe(true);
    expect(hasAgentTeam([ORCHESTRATOR])).toBe(true);
    expect(hasAgentTeam([automation('x', GITHUB_OPENED)])).toBe(true);
  });

  it("does not take the steps design's files, or a skills folder alone, for a team", () => {
    expect(
      hasAgentTeam([
        file('factory.yml', 'automations: []\n'),
        file('agents/investigator.md', '---\nharness: claude\n---\nLook.\n'),
        file('automations/nightly.yaml', 'name: nightly\n'),
        file('skills/triage/SKILL.md', 'Triage.\n'),
      ]),
    ).toBe(false);
  });
});

describe('parseAgentTeam', () => {
  it('reads the code-review template with no issues', () => {
    const { team, issues } = parseAgentTeam(CODE_REVIEW_TEAM_FILES);
    expect(issues).toEqual([]);
    expect(team.orchestrator?.name).toBe('orchestrator');
    expect(team.orchestrator?.model).toBeUndefined();
    expect(team.defaults).toEqual({ harness: 'claude', model: 'claude-sonnet-5-5' });
    const review = team.agents.find((a) => a.name === 'review');
    expect(review).toMatchObject({ agentType: 'REVIEW', model: 'claude-opus-5-5' });
    expect(team.automations).toHaveLength(1);
    expect(team.automations[0]).toMatchObject({
      name: 'review-pull-requests',
      enabled: true,
      agent: 'orchestrator',
    });
    expect(team.automations[0].triggers.map((t) => t.event)).toEqual([
      'pull_request_opened',
      'pull_request_ready',
      'pull_request_reopened',
    ]);
    expect(team.skills.map((s) => s.name)).toEqual(['code-quality', 'code-review', 'github']);
    expect(team.skills[0].files[0].path).toBe('skills/code-quality/SKILL.md');
    expect(team.skills.every((s) => s.description !== '')).toBe(true);
  });

  it('reads the aliases, the defaults and the filters', () => {
    const { team, issues } = parseAgentTeam([
      agent('lead', 'workerRole: MAIN\nharness: codex'),
      agent('helper', 'description: Helps.\nspawnableBy: [lead]'),
      automation(
        'gated',
        `worker: helper\nenabled: false\n${GITHUB_OPENED}\n    filter:\n      repos: [Acme/App]\n      labels: { not_in: [wip] }\n      authors: []\n      skip_bots: none`,
      ),
    ]);
    expect(issues).toEqual([]);
    expect(team.orchestrator).toMatchObject({
      name: 'lead',
      agentType: 'ORCHESTRATOR',
      harness: 'codex',
    });
    expect(team.agents.find((a) => a.name === 'helper')).toMatchObject({
      agentType: 'CUSTOM',
      description: 'Helps.',
      spawnableBy: ['lead'],
      instructions: '# helper\n\nDo the work.',
    });
    expect(team.automations[0]).toMatchObject({
      agent: 'helper',
      enabled: false,
      prompt: 'Review it.',
    });
    expect(team.automations[0].triggers[0].filter).toEqual({
      repos: { in: ['Acme/App'] },
      labels: { not_in: ['wip'] },
      skip_bots: 'none',
    });
  });

  it('defaults an automation to the orchestrator', () => {
    const { team, issues } = parseAgentTeam([ORCHESTRATOR, automation('a', GITHUB_OPENED)]);
    expect(issues).toEqual([]);
    expect(team.automations[0].agent).toBe('orchestrator');
  });

  const issueCases: Array<[string, TeamFile[], string, RegExp]> = [
    [
      'an unknown agent key',
      [agent('orchestrator', 'agentType: ORCHESTRATOR\ntools: write')],
      'agents/orchestrator/agent.md',
      /Unknown key `tools`/,
    ],
    [
      'an unknown filter key',
      [ORCHESTRATOR, automation('a', `${GITHUB_OPENED}\n    filter:\n      branches: [main]`)],
      'automations/a/automation.md',
      /Unknown key `branches`/,
    ],
    [
      'two orchestrators',
      [ORCHESTRATOR, agent('second', 'agentType: ORCHESTRATOR')],
      'agents/second/agent.md',
      /at most one orchestrator/,
    ],
    [
      'both agentType and workerRole',
      [agent('orchestrator', 'agentType: ORCHESTRATOR\nworkerRole: MAIN')],
      'agents/orchestrator/agent.md',
      /`agentType` and `workerRole` are one setting/,
    ],
    [
      'both agent and worker',
      [
        ORCHESTRATOR,
        automation('a', `agent: orchestrator\nworker: orchestrator\n${GITHUB_OPENED}`),
      ],
      'automations/a/automation.md',
      /`agent` and `worker` are one setting/,
    ],
    [
      'an unknown target agent',
      [ORCHESTRATOR, automation('a', `agent: nobody\n${GITHUB_OPENED}`)],
      'automations/a/automation.md',
      /`nobody`, which is not an agent/,
    ],
    [
      'no orchestrator to default to',
      [agent('helper', 'description: Helps.'), automation('a', GITHUB_OPENED)],
      'automations/a/automation.md',
      /no orchestrator/,
    ],
    [
      'missing triggers',
      [ORCHESTRATOR, automation('a', 'agent: orchestrator')],
      'automations/a/automation.md',
      /needs `triggers:`/,
    ],
    [
      'a bad name',
      [ORCHESTRATOR, agent('Bad_Name', 'description: x')],
      'agents/Bad_Name/agent.md',
      /`Bad_Name` is not a name/,
    ],
    [
      'an unknown agent type',
      [agent('orchestrator', 'agentType: BOSS')],
      'agents/orchestrator/agent.md',
      /Expected `agentType`/,
    ],
    [
      'spawnableBy naming no agent',
      [ORCHESTRATOR, agent('helper', 'spawnableBy: [ghost]')],
      'agents/helper/agent.md',
      /`ghost`, which is not an agent/,
    ],
    [
      'an unclosed frontmatter',
      [file('agents/orchestrator/agent.md', '---\nagentType: ORCHESTRATOR\n# Orchestrator\n')],
      'agents/orchestrator/agent.md',
      /ends with a line of `---`/,
    ],
    [
      'a server list that is not a list',
      [ORCHESTRATOR, agent('triage', 'mcpServers: linear')],
      'agents/triage/agent.md',
      /Expected `mcpServers` to be a list/,
    ],
    [
      'a server name that is no connection name',
      [ORCHESTRATOR, agent('triage', 'mcpServers:\n  - Linear MCP')],
      'agents/triage/agent.md',
      /names a connection: lowercase letters/,
    ],
    [
      'the name consola',
      [ORCHESTRATOR, agent('triage', 'mcpServers:\n  - consola')],
      'agents/triage/agent.md',
      /`consola` is Consola's own tools/,
    ],
    [
      'servers on a Codex agent',
      [ORCHESTRATOR, agent('triage', 'harness: codex\nmcpServers:\n  - linear')],
      'agents/triage/agent.md',
      /Only Claude agents reach MCP servers/,
    ],
    [
      'more servers than an agent may name',
      [
        ORCHESTRATOR,
        agent(
          'triage',
          `mcpServers:\n${Array.from({ length: 21 }, (_, i) => `  - s${i}`).join('\n')}`,
        ),
      ],
      'agents/triage/agent.md',
      /at most 20 servers/,
    ],
    [
      'a skill folder with no SKILL.md',
      [ORCHESTRATOR, file('skills/notes/README.md', 'Notes.\n')],
      'skills/notes/',
      /has none/,
    ],
  ];

  it.each(issueCases)('reports %s', (_kind, files, path, message) => {
    const { issues } = parseAgentTeam(files);
    expect(issues).toContainEqual({ file: path, message: expect.stringMatching(message) });
  });

  it('reads an agent’s servers and their tools', () => {
    const { team, issues } = parseAgentTeam([
      ORCHESTRATOR,
      agent('triage', 'mcpServers:\n  - sentry\n  - linear: [list_issues, save_comment]'),
      automation('a', GITHUB_OPENED),
    ]);
    expect(issues).toEqual([]);
    expect(team.agents.find((a) => a.name === 'triage')?.mcpServers).toEqual([
      { name: 'sentry' },
      { name: 'linear', tools: ['list_issues', 'save_comment'] },
    ]);
  });

  it("refuses servers on an agent that runs on Codex by factory.yml's defaults, and not on a Claude one", () => {
    const yml = (harness: string) =>
      file(
        'factory.yml',
        `version: 2\nname: Sprocket\nalias: sprocket\ndefaults:\n  harness: ${harness}\n`,
      );
    const servers = 'mcpServers:\n  - linear';
    expect(parseAgentTeam([yml('codex'), ORCHESTRATOR, agent('triage', servers)]).issues).toEqual([
      {
        file: 'agents/triage/agent.md',
        message:
          "This agent runs on `codex`, factory.yml's `defaults.harness`, and only Claude agents reach MCP servers in the cloud for now: set `harness: claude`, or remove `mcpServers`.",
      },
    ]);
    for (const files of [
      [yml('codex'), ORCHESTRATOR, agent('triage', `harness: claude\n${servers}`)],
      [yml('claude'), ORCHESTRATOR, agent('triage', servers)],
      [ORCHESTRATOR, agent('triage', servers)],
    ]) {
      const { team, issues } = parseAgentTeam(files);
      expect(issues).toEqual([]);
      expect(team.agents.find((a) => a.name === 'triage')?.mcpServers).toEqual([
        { name: 'linear' },
      ]);
    }
  });

  it('writes an agent’s servers back the way it read them', () => {
    const servers = [
      { name: 'sentry' },
      { name: 'linear', tools: ['list_issues', 'save_comment'] },
    ];
    const built = {
      name: 'triage',
      description: 'Triages.',
      agentType: 'TRIAGE' as const,
      instructions: 'Do it.',
      mcpServers: servers,
    };
    const written = agentFileOf(built);
    expect(written.content).toContain(
      'mcpServers:\n  - sentry\n  - linear: [list_issues, save_comment]\n',
    );
    const { team, issues } = parseAgentTeam([ORCHESTRATOR, written]);
    expect(issues).toEqual([]);
    expect(team.agents.find((a) => a.name === 'triage')?.mcpServers).toEqual(servers);
  });

  it('leaves a file with problems out, and an automation that names it', () => {
    const { team, issues } = parseAgentTeam([
      agent('orchestrator', 'agentType: ORCHESTRATOR\ncolour: blue'),
      automation('a', GITHUB_OPENED),
    ]);
    expect(team.agents).toEqual([]);
    expect(team.orchestrator).toBeUndefined();
    expect(team.automations).toEqual([]);
    expect(issues.map((issue) => issue.file)).toEqual([
      'agents/orchestrator/agent.md',
      'automations/a/automation.md',
    ]);
  });

  it('refuses a model a run cannot carry, as factory.yml’s defaults are refused', () => {
    for (const model of ['claude sonnet', '-claude', '""', `${'a'.repeat(129)}`]) {
      const { team, issues } = parseAgentTeam([
        agent('orchestrator', `agentType: ORCHESTRATOR\nmodel: ${model}`),
      ]);
      expect(team.orchestrator, model).toBeUndefined();
      expect(
        issues.map(({ message }) => message),
        model,
      ).toEqual([
        'Expected `model` to be a model id: a letter or a digit, then letters, digits, `.`, `_`, `:`, `/` or `-`, at most 128 characters, e.g. `claude-sonnet-5-5`.',
      ]);
    }
    const { team } = parseAgentTeam([
      agent('orchestrator', 'agentType: ORCHESTRATOR\nmodel: us.anthropic.claude-opus-5-5:0'),
    ]);
    expect(team.orchestrator?.model).toBe('us.anthropic.claude-opus-5-5:0');
  });

  it("ignores files outside the three trees and the steps design's files", () => {
    const { team, issues } = parseAgentTeam([
      ORCHESTRATOR,
      file('factory.yml', 'nonsense: ['),
      file('agents/investigator.md', 'Not a team agent.'),
      file('README.md', '# Hi'),
      file('skills/x/.DS_Store', ''),
    ]);
    expect(issues).toEqual([]);
    expect(team.agents.map((a) => a.name)).toEqual(['orchestrator']);
    expect(team.skills).toEqual([]);
    expect(team.repositories).toEqual([]);
    expect(team.defaults).toEqual({});
  });
});

describe("parseAgentTeam's repositories", () => {
  const yml = (text: string) => file('factory.yml', text);
  const HEAD = 'version: 2\nname: Sprocket\nalias: sprocket\n';
  const REPOS = `${HEAD}repos: [sprocket/catalog-portal, sprocket/catalog-api]\n`;

  it("reads factory.yml's repos:, in the order written", () => {
    const { team, issues } = parseAgentTeam([ORCHESTRATOR, yml(REPOS)]);
    expect(issues).toEqual([]);
    expect(team.repositories).toEqual(['sprocket/catalog-portal', 'sprocket/catalog-api']);
  });

  it('has none without a factory.yml, or with one that lists none', () => {
    expect(parseAgentTeam(CODE_REVIEW_TEAM_FILES).team.repositories).toEqual([]);
    expect(parseAgentTeam([ORCHESTRATOR]).team.repositories).toEqual([]);
    expect(parseAgentTeam([ORCHESTRATOR, yml(HEAD)]).team.repositories).toEqual([]);
    expect(parseAgentTeam([ORCHESTRATOR, yml('')]).team.repositories).toEqual([]);
  });

  it('reads a version 1 file as it always did, with no issue of the team', () => {
    const files = [ORCHESTRATOR, yml('version: 1\nrepos: [sprocket/catalog-portal]\n')];
    const { team, issues } = parseAgentTeam(files);
    expect(issues).toEqual([]);
    expect(team.repositories).toEqual(['sprocket/catalog-portal']);
    expect(team.defaults).toEqual({});
  });

  it("keeps them when a version 1 file holds the steps design's keys, as it always did", () => {
    const text =
      'version: 1\nrepos: [sprocket/catalog-portal]\nautomations:\n  - name: broken\n    on: { cron: nonsense }\n';
    expect(parseAgentTeam([ORCHESTRATOR, yml(text)]).team.repositories).toEqual([
      'sprocket/catalog-portal',
    ]);
  });

  it.each([
    ['repos: that is no list', `${HEAD}repos: sprocket/catalog-portal\n`],
    ['an entry that is not owner/name', `${HEAD}repos: [sprocket/catalog-portal, catalog-api]\n`],
    ['an entry listed twice', `${HEAD}repos: [sprocket/catalog-portal, Sprocket/Catalog-Portal]\n`],
    ['a factory.yml that does not parse', `${HEAD}repos: [sprocket/catalog-portal\n`],
    ['a factory.yml with a key it does not take', `${REPOS}colour: blue\n`],
    ['a factory.yml of a version this Consola does not read', 'version: 3\nrepos: [a/b]\n'],
  ])('has none for %s, and leaves the issue to the stored check', (_kind, text) => {
    const files = [ORCHESTRATOR, yml(text)];
    const { team, issues } = parseAgentTeam(files);
    expect(team.repositories).toEqual([]);
    expect(team.defaults).toEqual({});
    expect(issues).toEqual([]);
    const stored = checkAgentTeamFiles(files);
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.every((issue) => issue.file === 'factory.yml')).toBe(true);
  });

  it('reads a version 1 file as the steps design does, from the same files', () => {
    for (const text of [
      'version: 1\nrepos: [sprocket/catalog-portal, sprocket/catalog-api]\n',
      'version: 1\n',
      'version: 1\nrepos: [sprocket/.github]\n',
      'version: 1\nrepos: [sprocket/catalog-portal]\nautomations:\n  - name: broken\n',
    ]) {
      const files = [ORCHESTRATOR, yml(text)];
      const steps = parseFactory(storedFactoryFiles([yml(text)]));
      expect(parseAgentTeam(files).team.repositories).toEqual(steps.repos);
    }
  });
});

describe("parseAgentTeam's defaults", () => {
  const yml = (text: string) => file('factory.yml', text);
  const HEAD = 'version: 2\nname: Sprocket\nalias: sprocket\n';

  it("reads factory.yml's defaults: onto the team", () => {
    const { team, issues } = parseAgentTeam([
      ORCHESTRATOR,
      yml(`${HEAD}defaults:\n  harness: codex\n  model: gpt-5.1-codex\n`),
    ]);
    expect(issues).toEqual([]);
    expect(team.defaults).toEqual({ harness: 'codex', model: 'gpt-5.1-codex' });
  });

  it('has none without a factory.yml, with a version 1 file, or with one that cannot be read', () => {
    for (const files of [
      [ORCHESTRATOR],
      [ORCHESTRATOR, yml('version: 1\nrepos: []\n')],
      [ORCHESTRATOR, yml(`${HEAD}defaults:\n  harness: claude\n  colour: blue\n`)],
      [ORCHESTRATOR, yml(`${HEAD}defaults:\n  harness: gemini\n`)],
      [ORCHESTRATOR, yml('version: 1\ndefaults:\n  harness: codex\n')],
    ]) {
      const { team, issues } = parseAgentTeam(files);
      expect(issues).toEqual([]);
      expect(team.defaults).toEqual({});
    }
  });

  it('reads a model with no harness beside it, which no agent is given, and leaves its issue to the stored check', () => {
    const files = [ORCHESTRATOR, yml(`${HEAD}defaults:\n  model: claude-opus-5-5\n`)];
    const { team, issues } = parseAgentTeam(files);
    expect(issues).toEqual([]);
    expect(team.defaults).toEqual({ model: 'claude-opus-5-5' });
    const lead = team.agents[0];
    for (const harness of ['claude', 'codex'] as const) {
      expect(agentModelOf(team, lead, harness)).toBeUndefined();
    }
    expect(checkAgentTeamFiles(files).map(({ file: at }) => at)).toEqual(['factory.yml']);
  });

  it("leaves each agent's own model and harness as its file writes them", () => {
    const { team } = parseAgentTeam([
      agent('lead', 'agentType: ORCHESTRATOR'),
      agent('helper', 'model: claude-haiku-5-5\nharness: claude'),
      yml(`${HEAD}defaults:\n  harness: codex\n  model: gpt-5.1-codex\n`),
    ]);
    expect(team.agents.map((a) => [a.model, a.harness])).toEqual([
      ['claude-haiku-5-5', 'claude'],
      [undefined, undefined],
    ]);
  });
});

describe('agentHarnessOf', () => {
  const lead = parseAgentTeam([agent('lead', 'agentType: ORCHESTRATOR')]).team.agents[0];
  const onCodex = parseAgentTeam([agent('coder', 'harness: codex')]).team.agents[0];

  it("is the agent's own harness, whatever factory.yml's default says", () => {
    expect(agentHarnessOf({ defaults: { harness: 'claude' } }, onCodex)).toBe('codex');
    expect(agentHarnessOf({ defaults: {} }, onCodex)).toBe('codex');
  });

  it("is factory.yml's default for an agent that names none", () => {
    expect(agentHarnessOf({ defaults: { harness: 'codex' } }, lead)).toBe('codex');
    const { team } = parseAgentTeam([
      agent('lead', 'agentType: ORCHESTRATOR'),
      file(
        'factory.yml',
        'version: 2\nname: Sprocket\nalias: sprocket\ndefaults:\n  harness: codex\n',
      ),
    ]);
    expect(agentHarnessOf(team, team.agents[0])).toBe('codex');
  });

  it('is claude with neither', () => {
    expect(agentHarnessOf({ defaults: {} }, lead)).toBe('claude');
    expect(agentHarnessOf({ defaults: { model: 'claude-opus-5-5' } }, lead)).toBe('claude');
  });
});

describe('agentModelOf', () => {
  const lead = parseAgentTeam([agent('lead', 'agentType: ORCHESTRATOR')]).team.agents[0];
  const pinned = parseAgentTeam([agent('pinned', 'model: claude-haiku-5-5')]).team.agents[0];
  const onCodex = { defaults: { harness: 'codex', model: 'gpt-5.1-codex' } } as const;

  it("is the agent's own model, on any harness, wherever factory.yml's default points", () => {
    for (const harness of ['claude', 'codex'] as const) {
      expect(agentModelOf(onCodex, pinned, harness)).toEqual({
        model: 'claude-haiku-5-5',
        from: 'agent',
      });
      expect(agentModelOf({ defaults: {} }, pinned, harness)).toEqual({
        model: 'claude-haiku-5-5',
        from: 'agent',
      });
    }
  });

  it("is factory.yml's default for an agent that names none, on the default's harness", () => {
    expect(agentModelOf(onCodex, lead, 'codex')).toEqual({
      model: 'gpt-5.1-codex',
      from: 'defaults',
    });
  });

  it("is none on another harness, so that harness's default runs", () => {
    expect(agentModelOf(onCodex, lead, 'claude')).toBeUndefined();
    expect(
      agentModelOf({ defaults: { harness: 'claude', model: 'claude-opus-5-5' } }, lead, 'codex'),
    ).toBeUndefined();
  });

  it("is none with no default, or a default model no harness is named for, so the harness's default runs", () => {
    expect(agentModelOf({ defaults: {} }, lead, 'claude')).toBeUndefined();
    expect(agentModelOf({ defaults: { harness: 'claude' } }, lead, 'claude')).toBeUndefined();
    expect(
      agentModelOf({ defaults: { model: 'claude-opus-5-5' } }, lead, 'claude'),
    ).toBeUndefined();
  });
});
