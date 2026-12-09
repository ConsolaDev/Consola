/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkFactory } from './factoryCheck';
import { problemCounts, sortedProblems } from './factoryProblems';

const ORCHESTRATOR = `---
description: Leads the factory and dispatches the reviewer.
agentType: ORCHESTRATOR
---
You lead this factory. Dispatch the reviewer for each pull request.
`;

const REVIEWER =
  '---\ndescription: Reviews changes.\nagentType: REVIEW\n---\nYou review changes carefully.\n';

const NIGHTLY = `---
agent: orchestrator
triggers:
  - provider: github
    event: pull_request_opened
---
A pull request was opened: review it.
`;

/** The `factory.yml` that names the factory, as every factory holds one. */
const FACTORY_YML =
  'version: 2\nname: Catalog reviews\nalias: catalog-reviews\nrepos: [sprocket/catalog-portal]\n';

/** A small agent team that keeps the rules, as a person would make one on the page. */
const FACTORY = [
  { path: 'factory.yml', content: FACTORY_YML },
  { path: 'agents/orchestrator/agent.md', content: ORCHESTRATOR },
  { path: 'agents/reviewer/agent.md', content: REVIEWER },
  { path: 'automations/nightly/automation.md', content: NIGHTLY },
];

const paths = FACTORY.map((file) => file.path);

const editing = (path: string, content: string) =>
  FACTORY.map((file) => (file.path === path ? { path, content } : file));

describe('checkFactory', () => {
  it('finds nothing wrong with an agent team that keeps the rules', () => {
    expect(checkFactory(FACTORY)).toEqual([]);
  });

  it('finds nothing wrong with a factory that has its factory.yml alone', () => {
    expect(checkFactory(FACTORY.slice(0, 1))).toEqual([]);
  });

  it('says a factory with no factory.yml needs one, as a problem of the whole set', () => {
    for (const files of [[], FACTORY.slice(1)]) {
      const problems = checkFactory(files);
      expect(problems).toEqual([
        expect.objectContaining({
          file: 'factory.yml',
          cause: null,
          message: expect.stringContaining('Every factory needs a factory.yml'),
        }),
      ]);
      // The set holds no factory.yml, so the panel lists it first, on no file.
      expect(
        problemCounts(
          problems,
          files.map((file) => file.path),
        ).size,
      ).toBe(0);
    }
  });

  it('says a version 1 factory.yml must move to the current version, naming the factory', () => {
    expect(checkFactory(editing('factory.yml', 'version: 1\nrepos: []\n'))).toEqual([
      expect.objectContaining({
        file: 'factory.yml',
        line: 1,
        message: 'This factory.yml is version 1. Set `version: 2` and add `name` and `alias`.',
      }),
    ]);
  });

  it('says a YAML mistake in factory.yml on its file and line', () => {
    const problems = checkFactory(
      editing('factory.yml', FACTORY_YML.replace('catalog-portal]', 'catalog-portal')),
    );
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((problem) => problem.file === 'factory.yml')).toBe(true);
    expect(problems[0]?.line).toBeGreaterThan(0);
  });

  it("pins factory.yml's problems to the line of their key", () => {
    expect(checkFactory(editing('factory.yml', `${FACTORY_YML}mcpServers: {}\n`))).toEqual([
      expect.objectContaining({
        file: 'factory.yml',
        line: 5,
        cause: null,
        message: expect.stringContaining('`mcpServers:` is in the old steps format'),
      }),
    ]);
  });

  it('says an agent’s problem on its own file', () => {
    const problems = checkFactory(
      editing(
        'agents/reviewer/agent.md',
        REVIEWER.replace('agentType: REVIEW', 'agentType: JUDGE'),
      ),
    );
    expect(problems).toEqual([
      expect.objectContaining({ file: 'agents/reviewer/agent.md', cause: null }),
    ]);
    expect([...problemCounts(problems, paths)]).toEqual([['agents/reviewer/agent.md', 1]]);
  });

  it('says a reference to an agent the factory lacks on the file that makes it', () => {
    const problems = checkFactory(
      editing('automations/nightly/automation.md', NIGHTLY.replace('orchestrator', 'nobody')),
    );
    expect(problems).toEqual([
      expect.objectContaining({
        file: 'automations/nightly/automation.md',
        message: expect.stringContaining('`agent` names `nobody`'),
      }),
    ]);
    // The panel lists the files' problems in the tree's order.
    const sorted = sortedProblems(problems, paths).map((problem) => problem.file);
    expect(sorted).toEqual(['automations/nightly/automation.md']);
  });

  it('says where a file in the old steps format goes now', () => {
    const problems = checkFactory([
      ...FACTORY,
      { path: 'automations/weekly.yaml', content: 'on: manual\nsteps:\n  - run: echo hi\n' },
      { path: 'agents/helper.md', content: '---\ndescription: Helps.\n---\nHelp.\n' },
    ]);
    expect(problems).toEqual([
      expect.objectContaining({
        file: 'agents/helper.md',
        message: expect.stringContaining('`agents/helper/agent.md`'),
      }),
      expect.objectContaining({
        file: 'automations/weekly.yaml',
        message: expect.stringContaining('`automations/weekly/automation.md`'),
      }),
    ]);
  });

  it('refuses a stray file as the API does', () => {
    const problems = checkFactory([...FACTORY, { path: 'README.md', content: 'Hello' }]);
    expect(problems).toEqual([expect.objectContaining({ file: 'README.md' })]);
  });
});

/**
 * The code review team, as the API offers it (`GET /api/factory-templates`): factory-spec embeds
 * these very files. Read from disk, since no test imports a workspace package.
 */
const TEMPLATE_ROOT = fileURLToPath(
  new URL('../../../../packages/factory-spec/templates/code-review-team/', import.meta.url),
);
const TEAM = readdirSync(TEMPLATE_ROOT, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => {
    const absolute = join(entry.parentPath, entry.name);
    return {
      path: relative(TEMPLATE_ROOT, absolute).split(sep).join('/'),
      content: readFileSync(absolute, 'utf8'),
    };
  })
  .sort((a, b) => a.path.localeCompare(b.path));

describe('checkFactory on the code review team', () => {
  it('reads the template’s files', () => {
    expect(TEAM.map((file) => file.path)).toEqual([
      'agents/orchestrator/agent.md',
      'agents/review/agent.md',
      'automations/review-pull-requests/automation.md',
      'factory.yml',
      'skills/code-quality/SKILL.md',
      'skills/code-review/SKILL.md',
      'skills/github/SKILL.md',
    ]);
  });

  it('finds nothing wrong with the template', () => {
    expect(checkFactory(TEAM)).toEqual([]);
  });

  it('says a broken agent.md on its own file', () => {
    const broken = TEAM.map((file) =>
      file.path === 'agents/review/agent.md'
        ? { ...file, content: '---\ndescription: [unclosed\n---\nBody\n' }
        : file,
    );
    const problems = checkFactory(broken);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems).toContainEqual(expect.objectContaining({ file: 'agents/review/agent.md' }));
    const counts = problemCounts(
      problems,
      broken.map((file) => file.path),
    );
    expect(counts.get('agents/review/agent.md')).toBeGreaterThan(0);
  });

  it('says a second orchestrator on its file', () => {
    const problems = checkFactory([
      ...TEAM,
      { path: 'agents/lead/agent.md', content: ORCHESTRATOR },
    ]);
    expect(problems).toContainEqual(
      expect.objectContaining({
        file: expect.stringMatching(/^agents\/(lead|orchestrator)\/agent\.md$/),
        message: expect.stringContaining('at most one orchestrator'),
      }),
    );
  });
});
