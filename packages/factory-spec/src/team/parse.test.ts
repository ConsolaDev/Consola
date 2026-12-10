import { describe, expect, it } from 'vitest';
import { CODE_REVIEW_TEAM_FILES } from './codeReviewTeam.generated';
import { parseFactory, storedFactoryFiles } from '../factory';
import { agentFileOf, hasAgentTeam, parseAgentTeam } from './parse';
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
    expect(team.orchestrator?.model).toBe('claude-sonnet-5-5');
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
  });
});

describe("parseAgentTeam's repositories", () => {
  const yml = (text: string) => file('factory.yml', text);
  const REPOS = 'version: 1\nrepos: [sprocket/catalog-portal, sprocket/catalog-api]\n';

  it("reads factory.yml's repos:, in the order written", () => {
    const { team, issues } = parseAgentTeam([ORCHESTRATOR, yml(REPOS)]);
    expect(issues).toEqual([]);
    expect(team.repositories).toEqual(['sprocket/catalog-portal', 'sprocket/catalog-api']);
  });

  it('has none without a factory.yml, or with one that lists none', () => {
    expect(parseAgentTeam(CODE_REVIEW_TEAM_FILES).team.repositories).toEqual([]);
    expect(parseAgentTeam([ORCHESTRATOR, yml('version: 1\n')]).team.repositories).toEqual([]);
    expect(parseAgentTeam([ORCHESTRATOR, yml('')]).team.repositories).toEqual([]);
  });

  it("keeps them when a steps entry of factory.yml has a problem: that is the entry's", () => {
    const text = `${REPOS}automations:\n  - name: broken\n    on: { cron: nonsense }\n`;
    expect(parseAgentTeam([ORCHESTRATOR, yml(text)]).team.repositories).toEqual([
      'sprocket/catalog-portal',
      'sprocket/catalog-api',
    ]);
  });

  it.each([
    ['repos: that is no list', 'version: 1\nrepos: sprocket/catalog-portal\n'],
    [
      'an entry that is not owner/name',
      'version: 1\nrepos: [sprocket/catalog-portal, catalog-api]\n',
    ],
    [
      'an entry listed twice',
      'version: 1\nrepos: [sprocket/catalog-portal, Sprocket/Catalog-Portal]\n',
    ],
    ['a factory.yml that does not parse', 'version: 1\nrepos: [sprocket/catalog-portal\n'],
    ['a factory.yml with a key it does not take', `${REPOS}colour: blue\n`],
  ])('has none for %s, and leaves the issue to the steps parser', (_kind, text) => {
    const files = [ORCHESTRATOR, yml(text)];
    const { team, issues } = parseAgentTeam(files);
    expect(team.repositories).toEqual([]);
    expect(issues).toEqual([]);
    const steps = parseFactory(storedFactoryFiles([yml(text)]));
    expect(steps.issues.length).toBeGreaterThan(0);
    expect(steps.issues.every((issue) => issue.file === 'factory.yml')).toBe(true);
  });

  it('reads them as the steps design does, from the same files', () => {
    for (const text of [
      REPOS,
      'version: 1\n',
      'version: 1\nrepos: [sprocket/.github]\n',
      `${REPOS}automations:\n  - name: broken\n`,
    ]) {
      const files = [ORCHESTRATOR, yml(text)];
      const steps = parseFactory(storedFactoryFiles([yml(text)]));
      expect(parseAgentTeam(files).team.repositories).toEqual(steps.repos);
    }
  });
});

describe('declarative factory and per-agent plugin/skill/agent references', () => {
  const ORCHESTRATOR: TeamFile = {
    path: 'agents/orchestrator/agent.md',
    content: '---\nagentType: ORCHESTRATOR\ndescription: Leads.\n---\nLead.\n',
  };
  const yml = (content: string): TeamFile => ({ path: 'factory.yml', content });

  it('parses factory.yml plugins, skills, and agents references', () => {
    const { team, issues } = parseAgentTeam([
      ORCHESTRATOR,
      yml(
        [
          'version: 1',
          'plugins:',
          '  - review-kit',
          '  - linear-engineering:',
          '      skills: [triage, issue-sync]',
          '      agents: [triager]',
          'skills:',
          '  - local-check',
          '  - docs-kit:style-guide',
          '  - ops-kit:*',
          'agents:',
          '  - security-kit:auditor',
        ].join('\n') + '\n',
      ),
    ]);
    expect(issues).toEqual([]);
    expect(team.pluginReferences).toEqual({
      plugins: [
        { plugin: 'review-kit' },
        {
          plugin: 'linear-engineering',
          skills: ['triage', 'issue-sync'],
          agents: ['triager'],
        },
      ],
      skills: ['local-check', 'docs-kit:style-guide', 'ops-kit:*'],
      agents: ['security-kit:auditor'],
    });
  });

  it('reports clear problems on invalid factory.yml plugin/skill/agent references', () => {
    const { issues } = parseAgentTeam([
      ORCHESTRATOR,
      yml(
        [
          'version: 1',
          'plugins:',
          '  - ../escape',
          '  - review-kit',
          '  - review-kit',
          '  - bad-kit: {}',
          '  - extra-kit:',
          '      hooks: [a]',
          'skills:',
          '  - bad:skill:extra',
          '  - local-skill',
          '  - local-skill',
          'agents:',
          '  - not-namespaced',
          '  - BadPlugin:agent',
        ].join('\n') + '\n',
      ),
    ]);
    expect(issues.every((issue) => issue.file === 'factory.yml')).toBe(true);
    expect(issues.map((issue) => issue.message)).toEqual([
      expect.stringContaining('not a valid plugin name'),
      expect.stringContaining('listed twice in `plugins`'),
      expect.stringContaining('specify `skills` and/or `agents`'),
      expect.stringContaining('Unknown key `hooks`'),
      expect.stringContaining('not a valid skill reference'),
      expect.stringContaining('listed twice in `skills`'),
      expect.stringContaining('must be `<plugin>:<agent>`'),
      expect.stringContaining('must be `<plugin>:<agent>`'),
    ]);
  });

  it('parses optional skills in agent.md frontmatter and validates entries', () => {
    const { team, issues } = parseAgentTeam([
      {
        path: 'agents/orchestrator/agent.md',
        content: [
          '---',
          'agentType: ORCHESTRATOR',
          'description: Leads.',
          'skills:',
          '  - local-check',
          '  - review-kit:checklist',
          '  - ops-kit:*',
          '---',
          'Lead.',
        ].join('\n'),
      },
      {
        path: 'agents/quiet/agent.md',
        content: '---\ndescription: No skills.\nskills: []\n---\nWork.\n',
      },
    ]);
    expect(issues).toEqual([]);
    expect(team.orchestrator?.skills).toEqual(['local-check', 'review-kit:checklist', 'ops-kit:*']);
    expect(team.agents.find((agent) => agent.name === 'quiet')?.skills).toEqual([]);

    const bad = parseAgentTeam([
      {
        path: 'agents/broken/agent.md',
        content: '---\ndescription: Bad.\nskills: [a:b:c]\n---\nWork.\n',
      },
    ]);
    expect(bad.team.agents).toEqual([]);
    expect(bad.issues).toEqual([
      {
        file: 'agents/broken/agent.md',
        message: expect.stringContaining('not a valid skill reference'),
      },
    ]);
  });
});
