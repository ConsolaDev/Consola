import { describe, expect, expectTypeOf, it } from 'vitest';
import type { components } from './apiContract';
import {
  checkFactoryAlias,
  checkFactoryName,
  checkNewFactory,
  FACTORY_ALIAS_MAX,
  FACTORY_NAME_MAX,
  fileGroups,
  firstFile,
  isFactoryFieldProblem,
  isMove,
  newFactoryDraft,
  owningTeam,
  SOURCE_OPTIONS,
  withFactoryAlias,
  withFactoryName,
} from './factories';
import type { Factory, FactoryFieldProblem, FactorySourceKind } from './factories';
import {
  messageForFactoryProblem,
  messagesForFactoryChange,
  messagesForFactoryProblems,
  moveQuestion,
  sourceName,
  teamLabel,
  versionLine,
  whenSaved,
} from './factoryMessages';
import type { Team } from './teams';

type Schemas = components['schemas'];

const general: Team = {
  id: 't-1',
  name: 'General',
  first: true,
  memberIds: ['p-ada'],
  invitationIds: [],
};
const platform: Team = {
  id: 't-2',
  name: 'Platform',
  first: false,
  memberIds: ['p-ada'],
  invitationIds: [],
};
const releases: Factory = {
  id: 'f-1',
  name: 'Releases',
  alias: 'releases',
  teamId: 't-1',
  source: { kind: 'stored' },
  latestVersion: 1,
  updatedAt: '2026-11-22T10:00:00.000Z',
  starredAt: null,
};

describe("the API's contract", () => {
  it('is what the page names: the problems, the sources and the factory', () => {
    expectTypeOf<FactoryFieldProblem>().toEqualTypeOf<
      Schemas['InvalidFactory']['problems'][number]
    >();
    expectTypeOf<FactorySourceKind>().toEqualTypeOf<Schemas['FactorySource']['kind']>();
    expectTypeOf<Factory>().toEqualTypeOf<Schemas['Factory']>();
  });
});

describe('checkFactoryName', () => {
  it('takes a name, trimmed', () => {
    expect(checkFactoryName('  Releases ')).toEqual({ ok: true, name: 'Releases' });
  });

  it("names every problem the API would, as the API's rule does", () => {
    expect(checkFactoryName(' ')).toEqual({ ok: false, problems: ['name_missing'] });
    expect(checkFactoryName('🚀'.repeat(FACTORY_NAME_MAX)).ok).toBe(true);
    expect(checkFactoryName(`${'a'.repeat(FACTORY_NAME_MAX)}\tb`)).toEqual({
      ok: false,
      problems: ['name_too_long', 'name_invalid'],
    });
  });
});

describe('checkFactoryAlias', () => {
  it('takes an alias, trimmed', () => {
    expect(checkFactoryAlias(' code-review_2 ')).toEqual({ ok: true, alias: 'code-review_2' });
    expect(checkFactoryAlias('a'.repeat(FACTORY_ALIAS_MAX)).ok).toBe(true);
  });

  it("names every problem the API would, as factory.yml's rule does", () => {
    expect(checkFactoryAlias('  ')).toEqual({ ok: false, problems: ['alias_missing'] });
    expect(checkFactoryAlias('a'.repeat(FACTORY_ALIAS_MAX + 1))).toEqual({
      ok: false,
      problems: ['alias_too_long'],
    });
    for (const alias of ['Code', '-a', '_a', 'a b', 'a.b', 'é']) {
      expect(checkFactoryAlias(alias), alias).toEqual({ ok: false, problems: ['alias_invalid'] });
    }
    expect(checkFactoryAlias(`${'a'.repeat(FACTORY_ALIAS_MAX)}!`)).toEqual({
      ok: false,
      problems: ['alias_too_long', 'alias_invalid'],
    });
  });
});

describe('isFactoryFieldProblem', () => {
  it('is true only for the problems the API names', () => {
    expect(isFactoryFieldProblem('name_taken')).toBe(false);
    expect(isFactoryFieldProblem('name_invalid')).toBe(true);
    expect(isFactoryFieldProblem('alias_invalid')).toBe(true);
    expect(isFactoryFieldProblem('toString')).toBe(false);
    expect(isFactoryFieldProblem(3)).toBe(false);
  });
});

describe('a new factory', () => {
  const blank = { name: '', alias: '', aliasEdited: false };

  it('chooses the team for the person only when the API lists one', () => {
    expect(newFactoryDraft([general])).toEqual({ ...blank, teamId: 't-1' });
    expect(newFactoryDraft([general, platform])).toEqual({ ...blank, teamId: null });
    expect(newFactoryDraft([])).toEqual({ ...blank, teamId: null });
  });

  it('starts from the name typed where no factory matched it, its alias suggested', () => {
    expect(newFactoryDraft([general], 'Code review team')).toEqual({
      name: 'Code review team',
      alias: 'code-review-team',
      aliasEdited: false,
      teamId: 't-1',
    });
  });

  it('suggests the alias from the name as it is typed, and none for no name', () => {
    let draft = newFactoryDraft([general]);
    draft = withFactoryName(draft, 'Café');
    expect(draft.alias).toBe('cafe');
    draft = withFactoryName(draft, 'Café reviews');
    expect(draft.alias).toBe('cafe-reviews');
    expect(withFactoryName(draft, '  ').alias).toBe('');
    // A name with nothing an alias can hold still gets one factory.yml takes.
    expect(withFactoryName(draft, '🚀').alias).toBe('factory');
  });

  it('keeps the alias the person typed, lowercased, until they empty it', () => {
    let draft = withFactoryName(newFactoryDraft([general]), 'Releases');
    draft = withFactoryAlias(draft, 'Ship');
    expect(draft).toMatchObject({ alias: 'ship', aliasEdited: true });
    draft = withFactoryName(draft, 'Releases and deploys');
    expect(draft.alias).toBe('ship');
    // Emptying it hands it back to the name.
    draft = withFactoryAlias(draft, '');
    expect(draft).toMatchObject({ alias: '', aliasEdited: false });
    expect(withFactoryName(draft, 'Deploys').alias).toBe('deploys');
  });

  it('is a good name, a good alias and one of the teams the API lists for the person', () => {
    expect(
      checkNewFactory(
        { name: ' Releases ', alias: ' releases ', aliasEdited: true, teamId: 't-2' },
        [general, platform],
      ),
    ).toEqual({
      ok: true,
      factory: { name: 'Releases', alias: 'releases', teamId: 't-2' },
    });
  });

  it('names every problem at once', () => {
    expect(checkNewFactory({ ...blank, teamId: null }, [general])).toEqual({
      ok: false,
      problems: ['name_missing', 'alias_missing', 'team_missing'],
    });
    expect(
      checkNewFactory({ name: 'Releases', alias: 'Re leases', aliasEdited: true, teamId: 't-1' }, [
        general,
      ]),
    ).toEqual({ ok: false, problems: ['alias_invalid'] });
  });

  it('never offers a team the API does not list for the person', () => {
    const named = { name: 'Releases', alias: 'releases', aliasEdited: false };
    // A team the person is not in, or one gone since the list was read.
    expect(checkNewFactory({ ...named, teamId: 't-9' }, [general, platform])).toEqual({
      ok: false,
      problems: ['team_missing'],
    });
    expect(checkNewFactory({ ...named, teamId: 't-1' }, [])).toEqual({
      ok: false,
      problems: ['team_missing'],
    });
  });
});

describe("a factory's team", () => {
  it('is named from the teams the API lists', () => {
    expect(owningTeam(releases, [platform, general])).toBe(general);
    expect(teamLabel(owningTeam(releases, [platform]))).toBe('Another team');
  });

  it('moves only to another of the teams the API lists for the person', () => {
    expect(isMove(releases, 't-2', [general, platform])).toBe(true);
    expect(isMove(releases, 't-1', [general, platform])).toBe(false);
    expect(isMove(releases, 't-9', [general, platform])).toBe(false);
  });

  it('says what a move changes before it is made', () => {
    expect(moveQuestion('Releases', 'General', 'Platform')).toBe(
      'Give Releases to Platform? People in General who aren’t in Platform won’t see it any more, unless they’re owners or admins.',
    );
  });
});

describe('where the files come from', () => {
  it('offers the stored source, and shows a GitHub repository as coming later', () => {
    expect(SOURCE_OPTIONS).toEqual([
      { kind: 'stored', available: true },
      { kind: 'github', available: false },
    ]);
    expect(sourceName('stored')).toBe('Stored by Consola');
    expect(sourceName('github')).toBe('GitHub repository');
  });
});

describe("a factory's files", () => {
  const paths = (list: string[]) => list.map((path) => ({ path }));

  it('are grouped as the folder holds them: its top, then agents, automations and skills', () => {
    const groups = fileGroups(
      paths([
        'skills/release/SKILL.md',
        'agents/reviewer/agent.md',
        'environments/ci.yaml',
        'automations/nightly/automation.md',
        'factory.yml',
        'automations/deploy/automation.md',
        'agents/orchestrator/agent.md',
        'skills/release/notes/template.md',
      ]),
    );
    expect(groups).toEqual([
      { folder: null, files: [{ path: 'factory.yml', name: 'factory.yml' }], skills: [] },
      {
        folder: 'agents',
        files: [
          { path: 'agents/orchestrator/agent.md', name: 'orchestrator/agent.md' },
          { path: 'agents/reviewer/agent.md', name: 'reviewer/agent.md' },
        ],
        skills: [],
      },
      {
        folder: 'automations',
        files: [
          { path: 'automations/deploy/automation.md', name: 'deploy/automation.md' },
          { path: 'automations/nightly/automation.md', name: 'nightly/automation.md' },
        ],
        skills: [],
      },
      {
        folder: 'skills',
        files: [],
        skills: [
          {
            skill: 'release',
            files: [
              { path: 'skills/release/SKILL.md', name: 'SKILL.md' },
              { path: 'skills/release/notes/template.md', name: 'notes/template.md' },
            ],
          },
        ],
      },
      {
        folder: 'environments',
        files: [{ path: 'environments/ci.yaml', name: 'ci.yaml' }],
        skills: [],
      },
    ]);
  });

  it('group each skill’s files under it, its SKILL.md first, the skills by name', () => {
    const [skills] = fileGroups(
      paths([
        'skills/triage/refs/queries.md',
        'skills/catalog/SKILL.md',
        'skills/triage/SKILL.md',
        'skills/triage/notes.md',
      ]),
    );
    expect(skills?.skills).toEqual([
      { skill: 'catalog', files: [{ path: 'skills/catalog/SKILL.md', name: 'SKILL.md' }] },
      {
        skill: 'triage',
        files: [
          { path: 'skills/triage/SKILL.md', name: 'SKILL.md' },
          { path: 'skills/triage/notes.md', name: 'notes.md' },
          { path: 'skills/triage/refs/queries.md', name: 'refs/queries.md' },
        ],
      },
    ]);
  });

  it('list the format’s folders when asked, empty or not', () => {
    expect(fileGroups([], { formatFolders: true })).toEqual([
      { folder: 'agents', files: [], skills: [] },
      { folder: 'automations', files: [], skills: [] },
      { folder: 'skills', files: [], skills: [] },
    ]);
    expect(fileGroups(paths(['agents/a.md']))).toEqual([
      { folder: 'agents', files: [{ path: 'agents/a.md', name: 'a.md' }], skills: [] },
    ]);
  });

  it('open on factory.yml, else the first listed, else none', () => {
    expect(firstFile(fileGroups(paths(['agents/a.md', 'factory.yml'])))).toBe('factory.yml');
    expect(firstFile(fileGroups(paths(['skills/x/SKILL.md', 'agents/a.md'])))).toBe('agents/a.md');
    expect(firstFile(fileGroups(paths(['skills/x/refs/a.md', 'skills/x/SKILL.md'])))).toBe(
      'skills/x/SKILL.md',
    );
    expect(firstFile(fileGroups([], { formatFolders: true }))).toBeNull();
  });
});

describe('when a version was saved', () => {
  const now = new Date('2026-11-23T12:00:00');
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

  it('is said in words for the last week, then as a date', () => {
    expect(whenSaved(ago(20_000), now)).toBe('just now');
    expect(whenSaved(ago(5 * 60_000), now)).toBe('5 minutes ago');
    expect(whenSaved(ago(3 * 3_600_000), now)).toBe('3 hours ago');
    expect(whenSaved(new Date('2026-11-22T08:00:00').toISOString(), now)).toBe('yesterday');
    expect(whenSaved(new Date('2026-11-19T08:00:00').toISOString(), now)).toBe('4 days ago');
    expect(whenSaved(new Date('2026-10-02T08:00:00').toISOString(), now)).toBe('Oct 2, 2026');
  });

  it('heads the definition, without a time it cannot read', () => {
    expect(versionLine({ version: 3, savedAt: ago(2 * 3_600_000) }, now)).toBe(
      'Version 3, saved 2 hours ago',
    );
    expect(versionLine({ version: 1, savedAt: 'never' }, now)).toBe('Version 1');
  });
});

describe('the sentences', () => {
  it('put each problem under the field it is about', () => {
    expect(messagesForFactoryProblems(['name_too_long', 'name_invalid', 'team_missing'])).toEqual({
      name: `${messageForFactoryProblem('name_too_long')} ${messageForFactoryProblem('name_invalid')}`,
      team: 'Choose the team that owns it.',
    });
    expect(messagesForFactoryProblems([])).toEqual({});
    expect(messagesForFactoryProblems(['name_missing', 'alias_invalid'])).toEqual({
      name: 'Give the factory a name.',
      alias:
        'Use lowercase letters, digits, dashes and underscores, starting with a letter or a digit.',
    });
    expect(messagesForFactoryProblems(['alias_missing', 'alias_too_long'])).toEqual({
      alias: `Give the factory an alias. Keep the alias to ${FACTORY_ALIAS_MAX} characters.`,
    });
  });

  it("say each of the API's answers where it belongs", () => {
    expect(messagesForFactoryChange({ kind: 'changed', factory: releases })).toEqual({});
    expect(messagesForFactoryChange({ kind: 'invalid', problems: ['name_missing'] })).toEqual({
      name: 'Give the factory a name.',
    });
    expect(messagesForFactoryChange({ kind: 'name-taken' })).toEqual({
      name: 'Another factory already has that name.',
    });
    expect(messagesForFactoryChange({ kind: 'team-not-found' }).team).toMatch(
      /That team was deleted/,
    );
    expect(messagesForFactoryChange({ kind: 'factory-not-found' })).toEqual({
      form: 'This factory was deleted, or moved to a team you’re not in.',
    });
    expect(messagesForFactoryChange({ kind: 'unavailable' }).form).toMatch(
      /Consola Cloud isn’t answering/,
    );
    expect(messagesForFactoryChange({ kind: 'signed-out' }).form).toMatch(/signed out/);
    expect(messagesForFactoryChange({ kind: 'switched' }).form).toMatch(/another workspace/);
  });

  it('say a refused alias under the alias', () => {
    expect(messagesForFactoryChange({ kind: 'invalid', problems: ['alias_missing'] })).toEqual({
      alias: 'Give the factory an alias.',
    });
    expect(messagesForFactoryChange({ kind: 'alias-taken' })).toEqual({
      alias: 'Another factory already has that alias.',
    });
  });

  it('say what stands in the way of a rename', () => {
    const issue = { message: 'This factory.yml is version 1.', file: 'factory.yml', path: '' };
    expect(messagesForFactoryChange({ kind: 'invalid-files', issues: [issue] })).toEqual({
      form: 'This factory’s definition has a problem to fix before it can be renamed.',
    });
    expect(
      messagesForFactoryChange({
        kind: 'invalid-files',
        issues: [issue, { ...issue, file: 'agents/lead/agent.md' }],
      }).form,
    ).toBe('This factory’s definition has 2 problems to fix before it can be renamed.');
    expect(messagesForFactoryChange({ kind: 'version-moved', latestVersion: 4 })).toEqual({
      form: 'Someone saved this factory as it was being renamed, so nothing changed. Try again.',
    });
  });

  it('never leave an invalid name or alias unexplained', () => {
    expect(messagesForFactoryChange({ kind: 'invalid', problems: [] }).name).toBe(
      'That name can’t be used.',
    );
    expect(messagesForFactoryChange({ kind: 'invalid', problems: [] }, 'alias').alias).toBe(
      'That alias can’t be used.',
    );
  });
});
