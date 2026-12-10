import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { factoryYmlOf, suggestFactoryAlias } from './factoryYml';
import { agentHarnessOf, agentModelOf, parseAgentTeam } from './parse';
import { checkAgentTeamFiles } from './stored';
import { TEMPLATE_FOLDERS } from './templates.generated';
import { BUG_FIXER_FILES, CODE_REVIEW_TEAM_FILES, CODEBASE_QA_FILES } from './templates';

const templatesDir = join(__dirname, '..', '..', 'templates');
const byteOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function filesUnder(dir: string, root = dir): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return filesUnder(path, root);
    return entry.name.startsWith('.') ? [] : [relative(root, path).split(sep).join('/')];
  });
}

describe('TEMPLATE_FOLDERS', () => {
  it('holds every folder under templates/ as it is on disk (run `templates:embed` after a change)', () => {
    const onDisk = Object.fromEntries(
      readdirSync(templatesDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .map((entry) => {
          const dir = join(templatesDir, entry.name);
          const files = filesUnder(dir)
            .sort(byteOrder)
            .map((path) => ({ path, content: readFileSync(join(dir, path), 'utf8') }));
          return [entry.name, files];
        }),
    );
    expect(TEMPLATE_FOLDERS).toEqual(onDisk);
  });
});

const TEMPLATES = {
  'code review team': {
    files: CODE_REVIEW_TEAM_FILES,
    name: 'Code review team',
    alias: 'code-review-team',
  },
  'codebase Q&A': { files: CODEBASE_QA_FILES, name: 'Codebase Q&A', alias: 'codebase-q-a' },
  'bug fixer': { files: BUG_FIXER_FILES, name: 'Bug fixer', alias: 'bug-fixer' },
};

describe.each(Object.entries(TEMPLATES))('the %s template', (_, { files, name, alias }) => {
  it('is a whole factory: its factory.yml says what it is, and the check finds nothing', () => {
    expect(factoryYmlOf(files)).toEqual({
      version: 2,
      name,
      alias,
      repos: [],
      defaults: { harness: 'claude', model: 'claude-sonnet-5-5' },
    });
    expect(alias).toBe(suggestFactoryAlias(name));
    expect(checkAgentTeamFiles(files)).toEqual([]);
  });

  it("runs its orchestrator on factory.yml's Sonnet and every other agent on its own Opus", () => {
    const { team, issues } = parseAgentTeam(files);
    expect(issues).toEqual([]);
    if (!team.orchestrator) throw new Error('the template has no orchestrator');
    // Its runs start on the orchestrator, so every agent runs on the orchestrator's harness.
    const harness = agentHarnessOf(team, team.orchestrator);
    expect(harness).toBe('claude');
    expect(agentModelOf(team, team.orchestrator, harness)).toEqual({
      model: 'claude-sonnet-5-5',
      from: 'defaults',
    });
    for (const agent of team.agents.filter((a) => a !== team.orchestrator)) {
      expect(agentModelOf(team, agent, harness), agent.name).toEqual({
        model: 'claude-opus-5-5',
        from: 'agent',
      });
    }
    expect(team.agents.filter((agent) => agent.harness || agent.mcpServers)).toEqual([]);
    const orchestrator = files.find(
      (file) => file.path === `agents/${team.orchestrator?.name}/agent.md`,
    );
    expect(orchestrator?.content).not.toMatch(/^(model|harness):/m);
  });
});

describe('the bug fixer template', () => {
  it('takes the code review team’s skills as they are', () => {
    const skills = (files: ReadonlyArray<{ path: string }>) =>
      files.filter((file) => file.path.startsWith('skills/'));
    expect(skills(BUG_FIXER_FILES)).toEqual(skills(CODE_REVIEW_TEAM_FILES));
  });

  it('has an orchestrator, an implement agent and a review agent', () => {
    const { team } = parseAgentTeam(BUG_FIXER_FILES);
    expect(team.agents.map((agent) => [agent.name, agent.agentType])).toEqual([
      ['implement', 'IMPLEMENT'],
      ['orchestrator', 'ORCHESTRATOR'],
      ['review', 'REVIEW'],
    ]);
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
