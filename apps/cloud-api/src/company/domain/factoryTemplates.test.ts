import { suggestFactoryAlias } from '@consola/factory-spec';
import { describe, expect, it } from 'vitest';
import { checkFactoryFiles } from './factory.js';
import { FACTORY_TEMPLATES, factoryTemplate } from './factoryTemplates.js';

const agent = (name: string, front: string) => ({
  path: `agents/${name}/agent.md`,
  content: `---\n${front}---\nWork.\n`,
});

const automation = (name: string, front: string) => ({
  path: `automations/${name}/automation.md`,
  content: `---\n${front}---\nGo.\n`,
});

describe('FACTORY_TEMPLATES', () => {
  it.each(FACTORY_TEMPLATES.map((t) => [t.id, t] as const))(
    '%s saves as it is: an agent team with no issue, its factory.yml naming the template',
    (_, template) => {
      expect(checkFactoryFiles(template.files)).toEqual({
        ok: true,
        identity: { name: template.name, alias: suggestFactoryAlias(template.name) },
      });
    },
  );

  it('lists the templates in the order the web app shows them, each with a short summary', () => {
    expect(
      FACTORY_TEMPLATES.map(({ id, name, summary, connections }) => ({
        id,
        name,
        summary,
        connections,
      })),
    ).toEqual([
      {
        id: 'code-review-team',
        name: 'Code review team',
        summary: 'Reviews every pull request',
        connections: { github: 'required', slack: 'optional' },
      },
      {
        id: 'codebase-qa',
        name: 'Codebase Q&A',
        summary: 'Answers questions about your code in Slack',
        connections: { github: 'required', slack: 'required' },
      },
      {
        id: 'bug-fixer',
        name: 'Bug fixer',
        summary: 'Fixes reported bugs and opens a pull request',
        connections: { github: 'required', slack: 'optional' },
      },
    ]);
    for (const { summary } of FACTORY_TEMPLATES) expect(summary.length).toBeLessThanOrEqual(48);
  });

  it('reads each template’s agents from its files, the orchestrator first', () => {
    expect(
      FACTORY_TEMPLATES.map((t) => t.agents.map(({ name, agentType }) => `${name}:${agentType}`)),
    ).toEqual([
      ['orchestrator:ORCHESTRATOR', 'review:REVIEW'],
      ['orchestrator:ORCHESTRATOR'],
      ['orchestrator:ORCHESTRATOR', 'implement:IMPLEMENT', 'review:REVIEW'],
    ]);
    for (const { agents } of FACTORY_TEMPLATES) {
      for (const { description } of agents) expect(description).not.toBe('');
    }
  });

  it('reads what starts each template’s runs from its automations', () => {
    expect(FACTORY_TEMPLATES.map((t) => t.starts)).toEqual([
      [
        { provider: 'github', event: 'pull_request_opened' },
        { provider: 'github', event: 'pull_request_ready' },
        { provider: 'github', event: 'pull_request_reopened' },
      ],
      [],
      [],
    ]);
  });
});

describe('factoryTemplate', () => {
  const written = {
    id: 'demo',
    name: 'Demo',
    summary: 'A demo',
    description: 'A demo team.',
    connections: { github: 'required', slack: 'unused' },
  } as const;

  it('lists each enabled trigger once, in file order, and leaves a disabled automation out', () => {
    const template = factoryTemplate({
      ...written,
      files: [
        agent('lead', 'description: Leads.\nagentType: ORCHESTRATOR\n'),
        automation(
          'a-opened',
          'triggers:\n  - provider: github\n    event: pull_request_opened\n  - provider: github\n    event: pull_request_ready\n',
        ),
        automation('b-again', 'triggers:\n  - provider: github\n    event: pull_request_opened\n'),
        automation(
          'c-off',
          'enabled: false\ntriggers:\n  - provider: github\n    event: pull_request_closed\n',
        ),
      ],
    });
    expect(template.starts).toEqual([
      { provider: 'github', event: 'pull_request_opened' },
      { provider: 'github', event: 'pull_request_ready' },
    ]);
  });

  it('puts the orchestrator first whatever its folder is called', () => {
    const template = factoryTemplate({
      ...written,
      files: [
        agent('alpha', 'description: Checks.\nagentType: VERIFY\n'),
        agent('zulu', 'description: Leads.\nagentType: ORCHESTRATOR\n'),
        agent('beta', 'description: Builds.\nagentType: IMPLEMENT\n'),
      ],
    });
    expect(template.agents).toEqual([
      { name: 'zulu', description: 'Leads.', agentType: 'ORCHESTRATOR' },
      { name: 'alpha', description: 'Checks.', agentType: 'VERIFY' },
      { name: 'beta', description: 'Builds.', agentType: 'IMPLEMENT' },
    ]);
  });
});
