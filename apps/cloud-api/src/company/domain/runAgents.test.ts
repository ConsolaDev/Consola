import { CODE_REVIEW_TEAM_FILES } from '@consola/factory-spec';
import { describe, expect, it } from 'vitest';
import { runAgentsOf } from './runAgents.js';

const agent = (name: string, front: string) => ({
  path: `agents/${name}/agent.md`,
  content: `---\ndescription: ${name}.\n${front}---\nDo it.\n`,
});

describe('runAgentsOf', () => {
  it('reads each agent of the team, with its file and the model the file asks for', () => {
    expect(
      runAgentsOf([
        { path: 'factory.yml', content: 'version: 1\n' },
        agent('orchestrator', 'agentType: ORCHESTRATOR\n'),
        agent('review', 'model: claude-sonnet-5-5\nharness: claude\n'),
      ]),
    ).toEqual([
      { name: 'orchestrator', file: 'agents/orchestrator/agent.md', model: null },
      { name: 'review', file: 'agents/review/agent.md', model: 'claude-sonnet-5-5' },
    ]);
    expect(runAgentsOf(CODE_REVIEW_TEAM_FILES).map(({ name, model }) => [name, model])).toEqual([
      ['orchestrator', 'claude-sonnet-5-5'],
      ['review', 'claude-opus-5-5'],
    ]);
  });

  it('leaves out an agent whose file has a problem, as a run does', () => {
    expect(
      runAgentsOf([
        agent('orchestrator', 'agentType: ORCHESTRATOR\n'),
        agent('review', 'harness: abacus\n'),
      ]).map(({ name }) => name),
    ).toEqual(['orchestrator']);
  });

  it('is none for a factory with no agent team', () => {
    expect(runAgentsOf([{ path: 'factory.yml', content: 'version: 1\n' }])).toEqual([]);
    expect(
      runAgentsOf([{ path: 'agents/review.md', content: '---\nmodel: claude-opus-5-5\n---\n' }]),
    ).toEqual([]);
  });
});
