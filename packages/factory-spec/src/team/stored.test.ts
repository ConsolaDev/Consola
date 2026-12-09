import { describe, expect, it } from 'vitest';
import { CODE_REVIEW_TEAM_FILES } from './codeReviewTeam.generated';
import { parseAgentTeam } from './parse';
import { checkAgentTeamFiles } from './stored';
import type { TeamFile } from './types';

const file = (path: string, content: string): TeamFile => ({ path, content });
const ORCHESTRATOR = file(
  'agents/orchestrator/agent.md',
  '---\ndescription: Leads the factory.\nagentType: ORCHESTRATOR\n---\nYou lead.\n',
);
const REVIEW = file(
  'automations/review/automation.md',
  '---\ntriggers:\n  - provider: github\n    event: pull_request_opened\n---\nReview it.\n',
);
const SKILL = file(
  'skills/triage/SKILL.md',
  '---\nname: triage\ndescription: How to triage.\n---\nCheck the alert first.\n',
);
const FACTORY = file('factory.yml', 'version: 2\nname: Triage\nalias: triage\n');
const TEAM = [FACTORY, ORCHESTRATOR, REVIEW, SKILL];

/** The issues, each as its file and message. */
const said = (files: readonly TeamFile[]) =>
  checkAgentTeamFiles(files).map(({ file: at, message }) => ({ file: at, message }));

describe('checkAgentTeamFiles', () => {
  it('takes the code review team, a small team, and a factory with no team yet', () => {
    expect(checkAgentTeamFiles(CODE_REVIEW_TEAM_FILES)).toEqual([]);
    expect(checkAgentTeamFiles(TEAM)).toEqual([]);
    expect(checkAgentTeamFiles([FACTORY])).toEqual([]);
    expect(
      checkAgentTeamFiles([
        file(
          'factory.yml',
          'version: 2\nname: Triage\nalias: triage\nrepos: [sprocket/catalog-portal]\ndefaults:\n  harness: claude\n  model: claude-opus-5-5\n',
        ),
        file('skills/triage/refs/queries.md', 'Use rate().\n'),
        ORCHESTRATOR,
        REVIEW,
        SKILL,
      ]),
    ).toEqual([]);
  });

  it('needs a factory.yml in every set, a set with no files included', () => {
    const missing = {
      file: 'factory.yml',
      path: '',
      message:
        "Every factory needs a factory.yml, with `version: 2`, the factory's `name` and its `alias`.",
    };
    expect(checkAgentTeamFiles([])).toEqual([missing]);
    expect(checkAgentTeamFiles([ORCHESTRATOR, REVIEW, SKILL])).toEqual([missing]);
    expect(checkAgentTeamFiles([file('factory.yml', '')])).toEqual([
      expect.objectContaining({
        file: 'factory.yml',
        line: 1,
        message:
          "factory.yml is empty. It needs `version: 2`, the factory's `name` and its `alias`.",
      }),
    ]);
  });

  it('refuses a factory.yml of any version but the current one, saying how to move it', () => {
    expect(
      checkAgentTeamFiles([
        file('factory.yml', 'version: 1\nrepos: [sprocket/catalog-portal]\n'),
        ORCHESTRATOR,
      ]),
    ).toEqual([
      {
        file: 'factory.yml',
        path: 'version',
        line: 1,
        message: 'This factory.yml is version 1. Set `version: 2` and add `name` and `alias`.',
      },
    ]);
    expect(said([file('factory.yml', 'version: 3\nname: Triage\nalias: triage\n')])).toEqual([
      {
        file: 'factory.yml',
        message: 'This factory.yml is version 3, and this Consola reads only versions 1 and 2.',
      },
    ]);
  });

  it('says where a steps file goes in the team', () => {
    expect(
      said([
        FACTORY,
        file('agents/reviewer.md', '---\ndescription: Reviews.\n---\nReview.\n'),
        file('automations/nightly.yaml', 'on: manual\nsteps:\n  - run: echo hi\n'),
        file('environments/sandboxed.yaml', 'isolation: sandbox\n'),
      ]),
    ).toEqual([
      {
        file: 'agents/reviewer.md',
        message:
          '`agents/reviewer.md` is in the old steps format, which factories no longer run. An agent is a folder now: `agents/reviewer/agent.md`.',
      },
      {
        file: 'automations/nightly.yaml',
        message:
          '`automations/nightly.yaml` is in the old steps format, which factories no longer run. An automation is a folder now: `automations/nightly/automation.md`.',
      },
      {
        file: 'environments/sandboxed.yaml',
        message:
          '`environments/sandboxed.yaml` is in the old steps format, which factories no longer run, and an agent team has no environments: remove it.',
      },
    ]);
  });

  it('refuses a file in no place of the team, saying what a factory holds', () => {
    expect(
      said([
        ...TEAM,
        file('README.md', 'Hello'),
        file('evals/smoke.yaml', 'cases: []\n'),
        file('agents/orchestrator/notes.md', 'Notes'),
        file('automations/review/extra.yaml', 'x: 1\n'),
        file('agents/notes.txt', 'Notes'),
        file('skills/loose.md', 'Loose'),
      ]),
    ).toEqual([
      {
        file: 'README.md',
        message:
          '`README.md` is not a file a factory reads. A factory holds `factory.yml`, `agents/<name>/agent.md`, `automations/<name>/automation.md` and `skills/<name>/…`.',
      },
      {
        file: 'agents/notes.txt',
        message:
          '`agents/notes.txt` is not an agent: an agent is a folder, `agents/<name>/agent.md`.',
      },
      {
        file: 'agents/orchestrator/notes.md',
        message:
          "`agents/orchestrator/notes.md` is not read: an agent's folder holds its `agent.md` alone.",
      },
      {
        file: 'automations/review/extra.yaml',
        message:
          "`automations/review/extra.yaml` is not read: an automation's folder holds its `automation.md` alone.",
      },
      {
        file: 'evals/smoke.yaml',
        message:
          '`evals/smoke.yaml` is not a file a factory reads. A factory holds `factory.yml`, `agents/<name>/agent.md`, `automations/<name>/automation.md` and `skills/<name>/…`.',
      },
      {
        file: 'skills/loose.md',
        message: '`skills/loose.md` is not a skill: a skill is a folder, `skills/<name>/SKILL.md`.',
      },
    ]);
  });

  it("reads factory.yml for what it is and its settings, and names the steps keys' lines", () => {
    const issues = checkAgentTeamFiles([
      file(
        'factory.yml',
        'version: 2\nname: Triage\nalias: triage\nrepos:\n  - sprocket/catalog-portal\nautomations:\n  - name: nightly\n    on: manual\nmcpServers:\n  tracker: { url: https://example.com/mcp }\npolicy: {}\n',
      ),
    ]);
    expect(issues).toEqual([
      expect.objectContaining({
        file: 'factory.yml',
        line: 6,
        message:
          '`automations:` is in the old steps format, which factories no longer run. An automation is a file of its own now: `automations/<name>/automation.md`.',
      }),
      expect.objectContaining({
        file: 'factory.yml',
        line: 9,
        message:
          '`mcpServers:` is in the old steps format, which factories no longer run. An agent names the MCP servers it uses in its own `agent.md`.',
      }),
      expect.objectContaining({
        file: 'factory.yml',
        line: 11,
        message:
          'Unknown key `policy` in factory.yml: it takes `version`, `name`, `alias`, `repos` and `defaults`.',
      }),
    ]);
  });

  it("pins factory.yml's own problems to their lines", () => {
    const at = (text: string) =>
      checkAgentTeamFiles([file('factory.yml', text)]).map(({ line, message }) => ({
        line,
        message,
      }));
    const head = 'version: 2\nname: Triage\nalias: triage\n';
    expect(at('name: Triage\nalias: triage\nrepos: []\n')).toEqual([
      { line: 1, message: 'Expected `version: 2` at the top of the file.' },
    ]);
    expect(at(`${head}repos:\n  - sprocket/catalog-portal\n  - not a repo\n`)).toEqual([
      { line: 6, message: expect.stringContaining('Each entry of `repos:`') },
    ]);
    expect(at(`${head}repos: [a/b, A/B]\n`)).toEqual([
      { line: 4, message: '`A/B` is listed twice in `repos:`.' },
    ]);
    expect(at(`${head}defaults:\n  harness: claude\n  model: claude sonnet\n`)).toEqual([
      {
        line: 6,
        message:
          'Expected `defaults.model` to be a model id: a letter or a digit, then letters, digits, `.`, `_`, `:`, `/` or `-`, at most 128 characters, e.g. `claude-sonnet-5-5`.',
      },
    ]);
    expect(at(`${head}defaults:\n  harness: gemini\n`)).toEqual([
      { line: 5, message: 'Expected `defaults.harness` to be `claude` or `codex`.' },
    ]);
    expect(at(`${head}defaults:\n  model: claude-sonnet-5-5\n`)).toEqual([
      {
        line: 5,
        message:
          '`defaults.model` is a model of `defaults.harness`: add the harness it is for, `claude` or `codex`, e.g. `harness: claude`.',
      },
    ]);
    expect(at('version: 2\nrepos: [\n')[0]?.line).toBeGreaterThan(0);
    expect(at('- version\n')).toEqual([
      { line: 1, message: 'factory.yml is a mapping of keys, such as `version: 2`.' },
    ]);
  });

  it("says the team's own problems, each on its file", () => {
    expect(
      said([
        FACTORY,
        file('agents/orchestrator/agent.md', '---\nagentType: JUDGE\n---\nYou lead.\n'),
        REVIEW,
      ]),
    ).toEqual([
      {
        file: 'agents/orchestrator/agent.md',
        message: expect.stringContaining('Expected `agentType` to be one of'),
      },
      {
        file: 'automations/review/automation.md',
        message: expect.stringContaining('the factory has no orchestrator'),
      },
    ]);
  });

  it("keeps a skill's own rules, once each", () => {
    // No SKILL.md: both readers see it, and the skill's own words are said once.
    expect(said([FACTORY, file('skills/triage/refs/queries.md', 'x')])).toEqual([
      { file: 'skills/triage', message: 'skills/triage has no SKILL.md.' },
    ]);
    // A hook runs whatever the agent may do: refused, as it always was.
    expect(
      said([
        FACTORY,
        file(
          'skills/triage/SKILL.md',
          '---\nname: triage\ndescription: How to triage.\nhooks: {}\n---\nCheck.\n',
        ),
      ]),
    ).toEqual([{ file: 'skills/triage/SKILL.md', message: expect.stringContaining('hooks') }]);
    // A name the skill rules take but the team does not (64 characters): the team's words.
    const long = 'a'.repeat(64);
    expect(
      said([
        FACTORY,
        file(`skills/${long}/SKILL.md`, `---\nname: ${long}\ndescription: Long.\n---\nBody.\n`),
      ]),
    ).toEqual([
      { file: `skills/${long}/SKILL.md`, message: expect.stringContaining('is not a name') },
    ]);
  });

  it('passes only what an agent run reads with no issue', () => {
    const sets: Array<readonly TeamFile[]> = [
      CODE_REVIEW_TEAM_FILES,
      TEAM,
      [FACTORY, ORCHESTRATOR, file('agents/orchestrator/agent.md', 'twice')],
      [FACTORY, file('agents/a_b/agent.md', '---\nagentType: ORCHESTRATOR\n---\nLead.\n')],
      [FACTORY, file(`skills/${'a'.repeat(64)}/SKILL.md`, '---\nname: x\n---\n')],
      [FACTORY, REVIEW],
      [file('factory.yml', 'version: 1\n'), ORCHESTRATOR],
    ];
    let passed = 0;
    for (const files of sets) {
      if (checkAgentTeamFiles(files).length === 0) {
        passed += 1;
        expect(parseAgentTeam(files).issues, files.map((f) => f.path).join()).toEqual([]);
      }
    }
    expect(passed).toBeGreaterThan(1);
  });
});
