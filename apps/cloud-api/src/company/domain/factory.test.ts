import {
  CODE_REVIEW_TEAM_FILES,
  MAX_FACTORY_TEXT_BYTES,
  newFactoryYmlText,
  readFactoryYml,
} from '@consola/factory-spec';
import { describe, expect, it } from 'vitest';
import {
  checkFactoryAlias,
  checkFactoryFiles,
  checkFactoryName,
  FACTORY_ALIAS_MAX,
  FACTORY_BYTES_MAX,
  FACTORY_FILES_MAX,
  FACTORY_NAME_MAX,
  factoriesSeenBy,
  judgeFactoryChange,
  newFactoryFiles,
  renamedFactoryFiles,
} from './factory.js';
import type { Factory, FactoryFile } from './factory.js';
import type { Team } from './team.js';

// A small agent team, in the layout `packages/factory-spec` reads: its name and the repository it
// works in, an orchestrator and an agent it dispatches, an automation that hands it pull requests,
// and a skill.
const FACTORY_YML =
  'version: 2\nname: Ops alerts\nalias: ops-alerts\nrepos: [sprocket/catalog-portal]\n';
const OPS_ALERTS = { name: 'Ops alerts', alias: 'ops-alerts' };
const ORCHESTRATOR = `---
description: Leads the factory and dispatches the investigator.
agentType: ORCHESTRATOR
---
You lead this factory. Dispatch the investigator for each alert, and post what it found.
`;
const INVESTIGATOR = `---
description: Investigates production alerts.
---
You investigate production alerts and end with cause, impact and the next action.
`;
const TRIAGE = `---
agent: orchestrator
triggers:
  - provider: github
    event: pull_request_opened
---
A pull request was opened: check it against the alerts of the last day.
`;
const SKILL = `---
name: incident-triage
description: The team's triage checklist.
---
Check the alert first.
`;

const file = (path: string, content: string): FactoryFile => ({ path, content });

const VALID: FactoryFile[] = [
  file('factory.yml', FACTORY_YML),
  file('agents/orchestrator/agent.md', ORCHESTRATOR),
  file('agents/investigator/agent.md', INVESTIGATOR),
  file('automations/triage/automation.md', TRIAGE),
  file('skills/incident-triage/SKILL.md', SKILL),
  file('skills/incident-triage/refs/queries.md', 'Use rate() over five minutes.\n'),
];

// The same factory in the steps design's files, which a factory no longer holds.
const STEPS_YML = `version: 1
automations:
  - name: morning-summary
    on: { cron: "0 9 * * 1-5" }
    scope: ops-notes
    mode: notify
    run: { prompt: "Summarise yesterday's alerts in five lines." }
`;
const STEPS: FactoryFile[] = [
  file('factory.yml', STEPS_YML),
  file(
    'automations/triage.yaml',
    'on: manual\nscope: ops-notes\nmode: confirm\nsteps:\n  - id: investigate\n    agent: investigator\n',
  ),
  file(
    'agents/investigator.md',
    '---\ndescription: Investigates production alerts.\n---\nYou investigate.\n',
  ),
];

describe('checkFactoryName', () => {
  it('takes a name, trimmed', () => {
    expect(checkFactoryName('  Ops alerts ')).toEqual({ ok: true, name: 'Ops alerts' });
    expect(checkFactoryName('a'.repeat(FACTORY_NAME_MAX))).toMatchObject({ ok: true });
  });

  it('names every problem with one at once', () => {
    expect(checkFactoryName('   ')).toEqual({ ok: false, problems: ['name_missing'] });
    expect(checkFactoryName(`${'a'.repeat(FACTORY_NAME_MAX + 1)}\u0007`)).toEqual({
      ok: false,
      problems: ['name_too_long', 'name_invalid'],
    });
  });
});

describe('checkFactoryAlias', () => {
  it('takes an alias, trimmed', () => {
    expect(checkFactoryAlias(' ops-alerts ')).toEqual({ ok: true, alias: 'ops-alerts' });
    for (const alias of ['a', '9', 'release_bot', 'a'.repeat(FACTORY_ALIAS_MAX)]) {
      expect(checkFactoryAlias(alias), alias).toEqual({ ok: true, alias });
    }
  });

  it('names every problem with one at once', () => {
    expect(checkFactoryAlias('  ')).toEqual({ ok: false, problems: ['alias_missing'] });
    expect(checkFactoryAlias('a'.repeat(FACTORY_ALIAS_MAX + 1))).toEqual({
      ok: false,
      problems: ['alias_too_long'],
    });
    for (const alias of ['Ops', 'ops alerts', '-ops', '_ops', 'ops.alerts', 'opé']) {
      expect(checkFactoryAlias(alias), alias).toEqual({ ok: false, problems: ['alias_invalid'] });
    }
    expect(checkFactoryAlias(`${'A'.repeat(FACTORY_ALIAS_MAX + 1)}`)).toEqual({
      ok: false,
      problems: ['alias_too_long', 'alias_invalid'],
    });
  });
});

describe('newFactoryFiles', () => {
  it('is factory.yml alone, naming the factory, which a save takes as it is', () => {
    const files = newFactoryFiles(OPS_ALERTS);
    expect(files).toEqual([{ path: 'factory.yml', content: newFactoryYmlText(OPS_ALERTS) }]);
    expect(checkFactoryFiles(files)).toEqual({ ok: true, identity: OPS_ALERTS });
  });
});

describe('renamedFactoryFiles', () => {
  it('renames factory.yml alone, keeping its comments and every other file', () => {
    const files = [
      ...VALID.filter((f) => f.path !== 'factory.yml'),
      ...newFactoryFiles(OPS_ALERTS),
    ];
    const renamed = renamedFactoryFiles(files, { name: 'Pager', alias: 'pager' });
    const yml = renamed.find((f) => f.path === 'factory.yml')?.content ?? '';
    expect(yml).toBe(
      newFactoryYmlText(OPS_ALERTS)
        .replace('name: Ops alerts', 'name: Pager')
        .replace('alias: ops-alerts', 'alias: pager'),
    );
    expect(renamed.filter((f) => f.path !== 'factory.yml')).toEqual(
      files.filter((f) => f.path !== 'factory.yml'),
    );
    expect(checkFactoryFiles(renamed)).toEqual({
      ok: true,
      identity: { name: 'Pager', alias: 'pager' },
    });
    expect(readFactoryYml(yml).factory?.name).toBe('Pager');
  });

  it('answers a set with no factory.yml as it is, which the check refuses', () => {
    const files = VALID.filter((f) => f.path !== 'factory.yml');
    expect(renamedFactoryFiles(files, { name: 'Pager' })).toEqual(files);
    expect(checkFactoryFiles(files).ok).toBe(false);
  });
});

describe('checkFactoryFiles', () => {
  it('takes an agent team, with the name and alias its factory.yml gives', () => {
    expect(checkFactoryFiles(VALID)).toEqual({ ok: true, identity: OPS_ALERTS });
    expect(checkFactoryFiles(CODE_REVIEW_TEAM_FILES)).toEqual({
      ok: true,
      identity: { name: 'Code review team', alias: 'code-review-team' },
    });
  });

  it('takes a factory with no team yet: factory.yml alone', () => {
    expect(checkFactoryFiles([file('factory.yml', FACTORY_YML)])).toEqual({
      ok: true,
      identity: OPS_ALERTS,
    });
  });

  it('refuses a set with no factory.yml, or one that does not name the factory', () => {
    expect(checkFactoryFiles([])).toEqual({
      ok: false,
      issues: [
        expect.objectContaining({ message: expect.stringContaining('needs a factory.yml') }),
      ],
    });
    const old = checkFactoryFiles([
      ...VALID.filter((f) => f.path !== 'factory.yml'),
      file('factory.yml', 'version: 1\nrepos: [sprocket/catalog-portal]\n'),
    ]);
    expect(old).toEqual({
      ok: false,
      issues: [
        expect.objectContaining({
          file: 'factory.yml',
          message: 'This factory.yml is version 1. Set `version: 2` and add `name` and `alias`.',
        }),
      ],
    });
  });

  it("refuses the steps design's files, each saying where the team keeps the same, in path order", () => {
    const check = checkFactoryFiles(STEPS);
    expect(check).toEqual({
      ok: false,
      issues: [
        expect.objectContaining({
          file: 'agents/investigator.md',
          message:
            '`agents/investigator.md` is in the old steps format, which factories no longer run. An agent is a folder now: `agents/investigator/agent.md`.',
        }),
        expect.objectContaining({
          file: 'automations/triage.yaml',
          message:
            '`automations/triage.yaml` is in the old steps format, which factories no longer run. An automation is a folder now: `automations/triage/automation.md`.',
        }),
        expect.objectContaining({
          file: 'factory.yml',
          line: 1,
          message: 'This factory.yml is version 1. Set `version: 2` and add `name` and `alias`.',
        }),
        expect.objectContaining({
          file: 'factory.yml',
          line: 2,
          message:
            '`automations:` is in the old steps format, which factories no longer run. An automation is a file of its own now: `automations/<name>/automation.md`.',
        }),
      ],
    });
  });

  it("refuses a team's problems, each naming its file", () => {
    const check = checkFactoryFiles([
      ...CODE_REVIEW_TEAM_FILES,
      file('automations/nightly/automation.md', '---\nagent: nobody\n---\nRun.\n'),
    ]);
    expect(check.ok).toBe(false);
    expect(check.ok ? [] : check.issues).toContainEqual(
      expect.objectContaining({ file: 'automations/nightly/automation.md', path: '' }),
    );
  });

  it("refuses factory.yml's problems on their lines", () => {
    const check = checkFactoryFiles([
      ...VALID.filter((f) => f.path !== 'factory.yml'),
      file('factory.yml', `${FACTORY_YML}bogus: 1\n`),
    ]);
    expect(check).toEqual({
      ok: false,
      issues: [
        expect.objectContaining({
          file: 'factory.yml',
          line: 5,
          message:
            'Unknown key `bogus` in factory.yml: it takes `version`, `name`, `alias`, `repos` and `defaults`.',
        }),
      ],
    });
  });

  it('refuses a file a factory does not read, a later folder and one beside an agent.md included', () => {
    const check = checkFactoryFiles([
      ...VALID,
      file('agents/investigator/notes.md', 'Notes.\n'),
      file('evals/accuracy.yaml', 'cases: []\n'),
      file('automations/triage.yml', 'x: 1\n'),
    ]);
    expect(check.ok ? [] : check.issues.map((issue) => issue.file)).toEqual([
      'agents/investigator/notes.md',
      'automations/triage.yml',
      'evals/accuracy.yaml',
    ]);
  });

  it("refuses a file whose name is an object's own key, rather than losing it", () => {
    const check = checkFactoryFiles([
      file('factory.yml', FACTORY_YML),
      file('agents/__proto__/agent.md', INVESTIGATOR),
    ]);
    expect(check.ok).toBe(false);
    expect(check.ok ? [] : check.issues.map((issue) => issue.file)).toEqual([
      'agents/__proto__/agent.md',
    ]);
  });

  it.each([
    ['/factory.yml'],
    ['agents//investigator.md'],
    ['agents/./investigator.md'],
    ['skills/incident-triage/../../factory.yml'],
    [String.raw`agents\investigator.md`],
    ['agents/investigator.md\n'],
    [''],
    [`agents/${'a'.repeat(300)}.md`],
  ])('refuses %j, which is no path inside a factory', (path) => {
    expect(checkFactoryFiles([file(path, INVESTIGATOR)])).toEqual({
      ok: false,
      issues: [
        expect.objectContaining({
          file: path,
          message: expect.stringContaining('is not a path inside a factory'),
        }),
      ],
    });
  });

  it('refuses a path given twice', () => {
    expect(checkFactoryFiles([...VALID, file('factory.yml', FACTORY_YML)])).toEqual({
      ok: false,
      issues: [{ file: 'factory.yml', path: '', message: '`factory.yml` is given twice.' }],
    });
  });

  it('refuses text the app cannot store as it was sent', () => {
    const check = checkFactoryFiles([
      file('agents/a/agent.md', 'a\u0000b'),
      file('agents/b/agent.md', 'a\ud800b'),
    ]);
    expect(check.ok ? [] : check.issues.map((issue) => issue.file)).toEqual([
      'agents/a/agent.md',
      'agents/b/agent.md',
    ]);
  });

  it('refuses a file over the size a factory file may be', () => {
    const big = 'a'.repeat(MAX_FACTORY_TEXT_BYTES + 1);
    expect(checkFactoryFiles([file('agents/big/agent.md', big)])).toEqual({
      ok: false,
      issues: [expect.objectContaining({ file: 'agents/big/agent.md' })],
    });
  });

  it('refuses more files, or more bytes, than a factory holds', () => {
    const many = Array.from({ length: FACTORY_FILES_MAX + 1 }, (_, n) =>
      file(`evals/${n}.yaml`, ''),
    );
    expect(checkFactoryFiles(many)).toEqual({
      ok: false,
      issues: [{ path: '', message: `A factory holds at most ${FACTORY_FILES_MAX} files.` }],
    });

    const chunk = 'a'.repeat(MAX_FACTORY_TEXT_BYTES);
    const heavy = Array.from({ length: FACTORY_BYTES_MAX / MAX_FACTORY_TEXT_BYTES + 1 }, (_, n) =>
      file(`evals/${n}.yaml`, chunk),
    );
    expect(checkFactoryFiles(heavy)).toEqual({
      ok: false,
      issues: [{ path: '', message: 'A factory holds at most 8 MB of files.' }],
    });
  });

  it('names the problems with the set first, and checks the schema once they are fixed', () => {
    const check = checkFactoryFiles([
      file('agents/investigator/agent.md', 'not an agent'),
      file('/factory.yml', FACTORY_YML),
    ]);
    expect(check.ok ? [] : check.issues.map((issue) => issue.file)).toEqual(['/factory.yml']);
  });
});

const team = (id: string, memberIds: string[]): Team => ({
  id,
  name: id,
  first: false,
  memberIds,
  invitationIds: [],
});

const factory = (id: string, teamId: string): Factory => ({
  id,
  name: id,
  alias: id,
  teamId,
  source: { kind: 'stored' },
  latestVersion: 1,
  updatedAt: '2026-11-22T10:00:00.000Z',
});

describe('factoriesSeenBy', () => {
  const teams = [team('platform', ['person-fay']), team('apps', ['person-gus'])];
  const factories = [factory('deploys', 'platform'), factory('reviews', 'apps')];

  it('shows owners and admins every factory', () => {
    for (const role of ['owner', 'admin'] as const) {
      expect(factoriesSeenBy({ personId: 'person-dana', role }, teams, factories)).toEqual(
        factories,
      );
    }
  });

  it("shows a member the factories of the teams they are in, and no other team's", () => {
    const fay = { personId: 'person-fay', role: 'member' } as const;
    expect(factoriesSeenBy(fay, teams, factories)).toEqual([factories[0]]);
    const nobody = { personId: 'person-hal', role: 'member' } as const;
    expect(factoriesSeenBy(nobody, teams, factories)).toEqual([]);
  });
});

describe('judgeFactoryChange', () => {
  const deploys = factory('deploys', 'platform');
  // Fay is in Platform and General; Gus in Apps and General.
  const withGeneral = [
    team('general', ['person-fay', 'person-gus']),
    team('platform', ['person-fay']),
    team('apps', ['person-gus']),
  ];
  const fay = { personId: 'person-fay', role: 'member' } as const;
  const gus = { personId: 'person-gus', role: 'member' } as const;

  it('lets whoever sees a factory rename it or give it another alias, and no one else', () => {
    for (const change of [{ name: 'Ship' }, { alias: 'ship' }]) {
      expect(judgeFactoryChange(fay, withGeneral, deploys, change)).toBe('allowed');
      expect(judgeFactoryChange(gus, withGeneral, deploys, change)).toBe('not-found');
    }
  });

  it('lets a member move a factory they see only to a team they are in', () => {
    expect(judgeFactoryChange(fay, withGeneral, deploys, { teamId: 'general' })).toBe('allowed');
    expect(judgeFactoryChange(fay, withGeneral, deploys, { teamId: 'apps' })).toBe(
      'team-not-found',
    );
    expect(judgeFactoryChange(fay, withGeneral, deploys, { teamId: 'no-such-team' })).toBe(
      'team-not-found',
    );
    // Not their factory: not found, whatever team it would go to.
    expect(judgeFactoryChange(gus, withGeneral, deploys, { teamId: 'apps' })).toBe('not-found');
  });

  it('lets owners and admins move any factory to any team of the workspace', () => {
    for (const role of ['owner', 'admin'] as const) {
      const person = { personId: 'person-dana', role };
      expect(judgeFactoryChange(person, withGeneral, deploys, { teamId: 'apps' })).toBe('allowed');
      expect(
        judgeFactoryChange(person, withGeneral, deploys, { name: 'Ship', teamId: 'nope' }),
      ).toBe('team-not-found');
    }
  });
});
