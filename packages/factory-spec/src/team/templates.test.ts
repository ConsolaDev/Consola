import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAgentTeam } from './parse';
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
  'code review team': CODE_REVIEW_TEAM_FILES,
  'codebase Q&A': CODEBASE_QA_FILES,
  'bug fixer': BUG_FIXER_FILES,
};

describe.each(Object.entries(TEMPLATES))('the %s template', (_, files) => {
  it('is an agent team with no issue', () => {
    expect(checkAgentTeamFiles(files)).toEqual([]);
  });

  it('runs its orchestrator on Sonnet and every other agent on Opus, on no fixed harness', () => {
    const { team } = parseAgentTeam(files);
    expect(team.orchestrator?.model).toBe('claude-sonnet-5-5');
    for (const agent of team.agents.filter((a) => a !== team.orchestrator)) {
      expect(agent.model, agent.name).toBe('claude-opus-5-5');
    }
    expect(team.agents.filter((agent) => agent.harness || agent.mcpServers)).toEqual([]);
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
