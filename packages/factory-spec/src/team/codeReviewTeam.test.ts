import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CODE_REVIEW_TEAM_FILES } from './codeReviewTeam.generated';
import { factoryYmlOf } from './factoryYml';
import { agentHarnessOf, agentModelOf, parseAgentTeam } from './parse';
import { checkAgentTeamFiles } from './stored';

const templateDir = join(__dirname, '..', '..', 'templates', 'code-review-team');

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path);
    return entry.name.startsWith('.') ? [] : [relative(templateDir, path).split(sep).join('/')];
  });
}

describe('CODE_REVIEW_TEAM_FILES', () => {
  it('holds templates/code-review-team/ as it is on disk (run `templates:embed` after a change)', () => {
    const onDisk = filesUnder(templateDir)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((path) => ({ path, content: readFileSync(join(templateDir, path), 'utf8') }));
    expect(CODE_REVIEW_TEAM_FILES).toEqual(onDisk);
  });

  it('is a whole factory: its factory.yml says what it is, and the check finds nothing', () => {
    expect(factoryYmlOf(CODE_REVIEW_TEAM_FILES)).toEqual({
      version: 2,
      name: 'Code review team',
      alias: 'code-review-team',
      repos: [],
      defaults: { harness: 'claude', model: 'claude-sonnet-5-5' },
    });
    expect(checkAgentTeamFiles(CODE_REVIEW_TEAM_FILES)).toEqual([]);
  });

  it("runs the orchestrator on factory.yml's harness and model, and review on its own model", () => {
    const { team, issues } = parseAgentTeam(CODE_REVIEW_TEAM_FILES);
    expect(issues).toEqual([]);
    if (!team.orchestrator) throw new Error('the template has no orchestrator');
    // Its runs start on the orchestrator, so every agent runs on the orchestrator's harness.
    const harness = agentHarnessOf(team, team.orchestrator);
    expect(harness).toBe('claude');
    const modelOf = (name: string) => {
      const agent = team.agents.find((each) => each.name === name);
      return agent && agentModelOf(team, agent, harness);
    };
    expect(modelOf('orchestrator')).toEqual({ model: 'claude-sonnet-5-5', from: 'defaults' });
    expect(modelOf('review')).toEqual({ model: 'claude-opus-5-5', from: 'agent' });
    const contentOf = (path: string) =>
      CODE_REVIEW_TEAM_FILES.find((f) => f.path === path)?.content;
    expect(contentOf('agents/orchestrator/agent.md')).not.toMatch(/^(model|harness):/m);
  });
});

describe('the team module outside Node', () => {
  // As sha256.test.ts checks for src/: the web app reads factories in the browser.
  const BUILTIN = /from ['"](?:node:|(?:crypto|fs|path|os|child_process|util|stream|buffer)['"])/;

  it('imports no Node builtin outside its tests', () => {
    const shipped = readdirSync(__dirname).filter(
      (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
    );
    expect(shipped.length).toBeGreaterThan(0);
    expect(
      shipped.filter((file) => BUILTIN.test(readFileSync(join(__dirname, file), 'utf8'))),
    ).toEqual([]);
  });
});
