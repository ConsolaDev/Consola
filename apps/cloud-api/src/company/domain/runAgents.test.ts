import { CODE_REVIEW_TEAM_FILES } from '@consola/factory-spec';
import { describe, expect, it } from 'vitest';
import { runAgentsOf } from './runAgents.js';

const agent = (name: string, front: string) => ({
  path: `agents/${name}/agent.md`,
  content: `---\ndescription: ${name}.\n${front}---\nDo it.\n`,
});

const factoryYml = (more = '') => ({
  path: 'factory.yml',
  content: `version: 2\nname: Reviews\nalias: reviews\n${more}`,
});

/** Each agent's name, model and where that is set, on a run on `harness`. */
const modelsOf = (files: Parameters<typeof runAgentsOf>[0], harness: 'claude' | 'codex' | null) =>
  runAgentsOf(files, harness).map(({ name, model, modelFrom }) => [name, model, modelFrom]);

describe('runAgentsOf', () => {
  it('reads each agent of the team, with its file and the model it runs on, and where that is set', () => {
    expect(
      runAgentsOf(
        [
          factoryYml(),
          agent('orchestrator', 'agentType: ORCHESTRATOR\n'),
          agent('review', 'model: claude-sonnet-5-5\nharness: claude\n'),
        ],
        'claude',
      ),
    ).toEqual([
      {
        name: 'orchestrator',
        file: 'agents/orchestrator/agent.md',
        model: null,
        modelFrom: null,
      },
      {
        name: 'review',
        file: 'agents/review/agent.md',
        model: 'claude-sonnet-5-5',
        modelFrom: 'agent',
      },
    ]);
    expect(modelsOf(CODE_REVIEW_TEAM_FILES, 'claude')).toEqual([
      ['orchestrator', 'claude-sonnet-5-5', 'defaults'],
      ['review', 'claude-opus-5-5', 'agent'],
    ]);
  });

  it("gives an agent whose file names no model factory.yml's default on its harness, and its own model first", () => {
    expect(
      modelsOf(
        [
          factoryYml('defaults:\n  harness: claude\n  model: claude-haiku-5\n'),
          agent('orchestrator', 'agentType: ORCHESTRATOR\n'),
          agent('review', 'model: claude-opus-5-5\n'),
        ],
        'claude',
      ),
    ).toEqual([
      ['orchestrator', 'claude-haiku-5', 'defaults'],
      ['review', 'claude-opus-5-5', 'agent'],
    ]);
  });

  it("gives no agent the default model on a run on another harness: that harness's default, or its own model", () => {
    expect(modelsOf(CODE_REVIEW_TEAM_FILES, 'codex')).toEqual([
      ['orchestrator', null, null],
      ['review', 'claude-opus-5-5', 'agent'],
    ]);
  });

  it('says only their own models for a run no session holds, whose harness is not known', () => {
    expect(modelsOf(CODE_REVIEW_TEAM_FILES, null)).toEqual([
      ['orchestrator', null, null],
      ['review', 'claude-opus-5-5', 'agent'],
    ]);
  });

  it('reads a version saved before factory.yml named its factory as a run does: no defaults', () => {
    expect(
      runAgentsOf(
        [
          { path: 'factory.yml', content: 'version: 1\nrepos: [sprocket/catalog-portal]\n' },
          agent('orchestrator', 'agentType: ORCHESTRATOR\n'),
        ],
        'claude',
      ),
    ).toEqual([
      {
        name: 'orchestrator',
        file: 'agents/orchestrator/agent.md',
        model: null,
        modelFrom: null,
      },
    ]);
  });

  it('leaves out an agent whose file has a problem, as a run does', () => {
    expect(
      runAgentsOf(
        [agent('orchestrator', 'agentType: ORCHESTRATOR\n'), agent('review', 'harness: abacus\n')],
        'claude',
      ).map(({ name }) => name),
    ).toEqual(['orchestrator']);
  });

  it('is none for a factory with no agent team', () => {
    expect(runAgentsOf([factoryYml()], 'claude')).toEqual([]);
    expect(
      runAgentsOf(
        [{ path: 'agents/review.md', content: '---\nmodel: claude-opus-5-5\n---\n' }],
        'claude',
      ),
    ).toEqual([]);
  });
});
