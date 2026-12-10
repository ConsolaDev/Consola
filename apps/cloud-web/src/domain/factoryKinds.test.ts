import { describe, expect, it } from 'vitest';
import { checkFactory } from './factoryCheck';
import { draftOf, withRemoved } from './factoryDraft';
import {
  bodyLine,
  checkNaming,
  fileActionsOf,
  folderFor,
  holdsAgent,
  kindOfPath,
  NAME_RULE,
  NEW_KINDS,
  namingParts,
  namingStart,
  nameFactsOf,
  pathFor,
  skeletonFor,
  skillOf,
} from './factoryKinds';
import type { NameFacts, NewKind } from './factoryKinds';
import { factoryYmlFor } from './factoryYml';

const file = (path: string, content: string) => ({ path, content });

/** A new file of `kind`, as the page makes it in a factory that holds an agent, or none. */
const made = (kind: NewKind, name: string, firstAgent = false) =>
  file(pathFor(kind, name), skeletonFor(kind, name, { firstAgent }));

/** The `factory.yml` every factory holds, naming it, as a new one is made. */
const named = file('factory.yml', factoryYmlFor({ name: 'Catalog reviews', alias: 'catalog' }));

/** What the page's check says of a factory holding `files` beside its `factory.yml`. */
const checked = (...files: Array<{ path: string; content: string }>) =>
  checkFactory([named, ...files]);

describe('the skeletons', () => {
  const lead = made('agent', 'lead', true);
  const each = [lead, made('agent', 'reviewer'), made('skill', 'triage')];

  it('each pass the checker alone, an automation beside the orchestrator it goes to', () => {
    expect(checked()).toEqual([]);
    for (const one of each) expect(checked(one), one.path).toEqual([]);
    expect(checked(lead, made('automation', 'nightly'))).toEqual([]);
  });

  it('pass it all together, with an empty file inside the skill', () => {
    expect(
      checked(...each, made('automation', 'nightly'), file('skills/triage/refs/queries.md', '')),
    ).toEqual([]);
  });

  it('make a factory’s first agent its orchestrator, and the others agents it dispatches', () => {
    expect(skeletonFor('agent', 'lead', { firstAgent: true })).toMatch(
      /^agentType: ORCHESTRATOR$/m,
    );
    expect(skeletonFor('agent', 'reviewer')).toMatch(/^agentType: CUSTOM$/m);
    // Two orchestrators are a problem, so a second agent never is one.
    expect(checked(lead, made('agent', 'reviewer'))).toEqual([]);
  });

  it('say an automation needs an orchestrator, in a factory with none', () => {
    expect(checked(made('automation', 'nightly'))).toEqual([
      expect.objectContaining({
        file: 'automations/nightly/automation.md',
        message: expect.stringContaining('the factory has no orchestrator'),
      }),
    ]);
  });

  it('start an automation that starts nothing until the person turns it on', () => {
    expect(skeletonFor('automation', 'nightly')).toMatch(/^enabled: false$/m);
  });

  it('name a skill by its folder, and leave a file inside a skill empty', () => {
    expect(skeletonFor('skill', 'catalog-portal')).toMatch(/^name: catalog-portal$/m);
    expect(skeletonFor('skill-file', 'refs/queries.md')).toBe('');
  });
});

describe('the name rule', () => {
  const names = ['ok', 'Bad', '-a', 'a b', 'a.b', '9x', 'x-', 'é', '', 'a'.repeat(63)];

  it('is the checker’s, for every kind a name makes', () => {
    for (const name of [...names, 'a'.repeat(64)]) {
      for (const kind of NEW_KINDS) {
        // An automation goes to the orchestrator, so it is checked beside one.
        const lead = kind === 'automation' ? [made('agent', 'lead', true)] : [];
        const accepted = checked(...lead, made(kind, name)).length === 0;
        expect(accepted, `${kind} ${JSON.stringify(name)}`).toBe(NAME_RULE.test(name));
      }
    }
  });

  it('is narrower than an agent’s or automation’s: no `_`, which a skill may not have', () => {
    expect(NAME_RULE.test('a_b')).toBe(false);
    expect(checked(made('agent', 'a_b', true))).toEqual([]);
    expect(checked(made('skill', 'a_b'))).not.toEqual([]);
  });
});

describe('what a file’s menu offers', () => {
  it('never renames or deletes factory.yml, which every factory holds', () => {
    expect(fileActionsOf('factory.yml')).toEqual([]);
  });

  it('acts on a skill through its folder, never its SKILL.md', () => {
    expect(fileActionsOf('skills/triage/SKILL.md')).toEqual([]);
    expect(fileActionsOf('skills/triage/refs/queries.md')).toEqual(['rename', 'delete']);
  });

  it('renames and deletes an agent or an automation, by its folder', () => {
    expect(fileActionsOf('agents/reviewer/agent.md')).toEqual(['rename', 'delete']);
    expect(fileActionsOf('automations/nightly/automation.md')).toEqual(['rename', 'delete']);
  });

  it('only deletes a file the team does not read, a steps file among them', () => {
    expect(fileActionsOf('automations/nightly.yaml')).toEqual(['delete']);
    expect(fileActionsOf('README.md')).toEqual(['delete']);
  });
});

describe('a path’s kind', () => {
  it('is what an agent team reads it as', () => {
    expect(kindOfPath('factory.yml')).toBe('factory');
    expect(kindOfPath('agents/reviewer/agent.md')).toBe('agent');
    expect(kindOfPath('automations/nightly/automation.md')).toBe('automation');
    expect(kindOfPath('skills/triage/SKILL.md')).toBe('skill');
    expect(kindOfPath('skills/triage/refs/queries.md')).toBe('skill-file');
    expect(skillOf('skills/triage/refs/queries.md')).toBe('triage');
    expect(skillOf('agents/reviewer/agent.md')).toBeNull();
  });

  it('is none for a file the team does not read, a steps file among them', () => {
    for (const path of [
      'agents/reviewer.md',
      'automations/nightly.yaml',
      'agents/reviewer/notes.md',
      'environments/ci.yaml',
      'evals/smoke.yaml',
    ]) {
      expect(kindOfPath(path), path).toBeNull();
    }
  });

  it('tells whether a factory holds an agent yet', () => {
    expect(holdsAgent([])).toBe(false);
    expect(holdsAgent(['factory.yml', 'agents/reviewer.md', 'skills/x/SKILL.md'])).toBe(false);
    expect(holdsAgent(['agents/reviewer/agent.md'])).toBe(true);
  });
});

describe('naming a file', () => {
  const facts: NameFacts = nameFactsOf(
    withRemoved(
      draftOf({
        version: 1,
        files: [
          file('factory.yml', 'version: 1\n'),
          file('agents/reviewer/agent.md', 'x'),
          file('agents/old/agent.md', 'x'),
          file('agents/stray/notes.md', 'x'),
          file('automations/nightly/automation.md', 'x'),
          file('skills/triage/SKILL.md', 'x'),
          file('skills/triage/refs/queries.md', 'x'),
        ],
      }),
      'agents/old/agent.md',
    ),
  );

  it('puts the fixed parts of the path around the field', () => {
    expect(namingParts({ type: 'new', kind: 'agent' })).toEqual({
      before: 'agents/',
      after: '/agent.md',
    });
    expect(namingParts({ type: 'new', kind: 'automation' })).toEqual({
      before: 'automations/',
      after: '/automation.md',
    });
    expect(namingParts({ type: 'rename', path: 'agents/reviewer/agent.md' })).toEqual({
      before: 'agents/',
      after: '/agent.md',
    });
    expect(namingParts({ type: 'new', kind: 'skill' })).toEqual({ before: 'skills/', after: '/' });
    expect(namingParts({ type: 'new-in-skill', skill: 'triage' })).toEqual({
      before: 'skills/triage/',
      after: '',
    });
    expect(namingParts({ type: 'rename', path: 'skills/triage/refs/queries.md' })).toEqual({
      before: 'skills/triage/',
      after: '',
    });
    expect(namingParts({ type: 'rename-skill', skill: 'triage' })).toEqual({
      before: 'skills/',
      after: '/',
    });
  });

  it('starts empty for a new file, and with the current name for a rename', () => {
    expect(namingStart({ type: 'new', kind: 'agent' })).toBe('');
    expect(namingStart({ type: 'rename', path: 'agents/reviewer/agent.md' })).toBe('reviewer');
    expect(namingStart({ type: 'rename', path: 'automations/nightly/automation.md' })).toBe(
      'nightly',
    );
    expect(namingStart({ type: 'rename', path: 'skills/triage/refs/queries.md' })).toBe(
      'refs/queries.md',
    );
    expect(namingStart({ type: 'rename-skill', skill: 'triage' })).toBe('triage');
  });

  it('makes the path from a good name', () => {
    expect(checkNaming({ type: 'new', kind: 'agent' }, 'sprocket', facts)).toEqual({
      ok: true,
      path: 'agents/sprocket/agent.md',
    });
    expect(checkNaming({ type: 'new', kind: 'automation' }, 'weekly', facts)).toEqual({
      ok: true,
      path: 'automations/weekly/automation.md',
    });
    expect(checkNaming({ type: 'new', kind: 'skill' }, 'sorting', facts)).toEqual({
      ok: true,
      path: 'skills/sorting/SKILL.md',
    });
    expect(checkNaming({ type: 'new-in-skill', skill: 'triage' }, 'refs/labels.md', facts)).toEqual(
      { ok: true, path: 'skills/triage/refs/labels.md' },
    );
    expect(checkNaming({ type: 'rename-skill', skill: 'triage' }, 'sorting', facts)).toEqual({
      ok: true,
      path: 'skills/sorting/',
    });
    expect(folderFor('agent', 'sprocket')).toBe('agents/sprocket/');
  });

  it('says why a name cannot be made', () => {
    const agent = { type: 'new', kind: 'agent' } as const;
    expect(checkNaming(agent, '', facts)).toEqual({ ok: false, problem: 'empty', path: null });
    expect(checkNaming(agent, 'Reviewer', facts)).toEqual({
      ok: false,
      problem: 'rule',
      path: null,
    });
    expect(checkNaming(agent, 'reviewer', facts)).toEqual({
      ok: false,
      problem: 'taken',
      path: 'agents/reviewer/agent.md',
    });
    expect(checkNaming(agent, 'old', facts)).toEqual({
      ok: false,
      problem: 'removed',
      path: 'agents/old/agent.md',
    });
    // A folder that holds another file is taken too, by the folder.
    expect(checkNaming(agent, 'stray', facts)).toEqual({
      ok: false,
      problem: 'taken',
      path: 'agents/stray/',
    });
    expect(checkNaming({ type: 'new', kind: 'automation' }, 'nightly', facts)).toEqual({
      ok: false,
      problem: 'taken',
      path: 'automations/nightly/automation.md',
    });
    expect(checkNaming({ type: 'new', kind: 'skill' }, 'triage', facts).ok).toBe(false);
  });

  it('accepts a file’s own name on a rename, and its saved one', () => {
    const rename = { type: 'rename', path: 'agents/reviewer/agent.md' } as const;
    expect(checkNaming(rename, 'reviewer', facts)).toEqual({
      ok: true,
      path: 'agents/reviewer/agent.md',
    });
    expect(checkNaming(rename, 'checker', facts)).toEqual({
      ok: true,
      path: 'agents/checker/agent.md',
    });
    expect(checkNaming({ type: 'rename-skill', skill: 'triage' }, 'triage', facts)).toEqual({
      ok: true,
      path: 'skills/triage/',
    });
    expect(
      checkNaming({ type: 'rename', path: 'agents/checker/agent.md' }, 'reviewer', facts).ok,
    ).toBe(false);
  });

  it('checks a path inside a skill as a factory path', () => {
    const inSkill = { type: 'new-in-skill', skill: 'triage' } as const;
    for (const bad of [
      'refs//a.md',
      './a.md',
      'refs/../a.md',
      String.raw`a\b.md`,
      '/a.md',
      'a.md/',
      'a\tb',
    ]) {
      expect(checkNaming(inSkill, bad, facts), bad).toEqual({
        ok: false,
        problem: 'path',
        path: null,
      });
    }
    expect(checkNaming(inSkill, 'a'.repeat(250), facts)).toEqual({
      ok: false,
      problem: 'long',
      path: null,
    });
    expect(checkNaming(inSkill, 'refs/queries.md', facts).ok).toBe(false);
    expect(checkNaming(inSkill, 'SKILL.md', facts).ok).toBe(false);
  });
});

describe('the caret in a new file', () => {
  it('lands on the first line of its body', () => {
    // Past factory.yml's first comment, on its version.
    expect(bodyLine(named.content)).toBe(2);
    expect(bodyLine(skeletonFor('automation', 'nightly'))).toBe(9);
    expect(bodyLine(skeletonFor('agent', 'reviewer'))).toBe(6);
    expect(bodyLine(skeletonFor('agent', 'lead', { firstAgent: true }))).toBe(6);
    expect(bodyLine(skeletonFor('skill', 'triage'))).toBe(6);
    expect(bodyLine('')).toBe(1);
  });
});
