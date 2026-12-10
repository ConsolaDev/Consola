import { describe, expect, it, vi } from 'vitest';
import {
  forRunDigest,
  forRunShown,
  PLUGIN_FOR_RUN_VERSION,
  PLUGIN_SKILL_DESCRIPTION_MAX,
  pluginForRun,
  pluginSkillFiles,
} from './delivery';
import { CARRIED_CHARACTERS_MAX, PLUGIN_MANIFEST_PATH, SERVER_FILES_NAMED_MAX } from './limits';
import { readPlugin } from './plugin';
import { entryOf, filesOf, pluginOf, reviewKit } from './testing';
import type { PluginFiles } from './types';

const ROOT = '/workspace/factory';
const skill = (frontmatter = 'description: Checks a pull request.', body = 'Check it.') =>
  `---\n${frontmatter}\n---\n${body}`;
const delivered = (files: PluginFiles, root = ROOT) =>
  pluginSkillFiles(pluginOf(files), files, root, 'review-kit');
const pathsOf = (files: PluginFiles, root = ROOT) =>
  delivered(files, root).files.map((file) => file.path);
const contentOf = (files: PluginFiles, path: string) =>
  delivered(files).files.find((file) => file.path === path)?.content;

describe('pluginSkillFiles', () => {
  it("carries a plugin's skills under plugins/<plugin>/, and its shared text files", () => {
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(),
      'skills/checklist/refs/rules.md': 'Rules.',
      'scripts/lint.sh': 'echo lint',
      'README.md': '# Review kit',
    });
    expect(delivered(files)).toEqual({
      plugin: 'review-kit',
      skills: [
        {
          name: 'review-kit:checklist',
          description: 'Checks a pull request.',
          path: 'plugins/review-kit/skills/checklist/SKILL.md',
          binaries: 0,
          withheld: 0,
        },
      ],
      files: [
        { path: 'plugins/review-kit/README.md', content: '# Review kit' },
        { path: 'plugins/review-kit/scripts/lint.sh', content: 'echo lint' },
        { path: 'plugins/review-kit/skills/checklist/SKILL.md', content: skill() },
        { path: 'plugins/review-kit/skills/checklist/refs/rules.md', content: 'Rules.' },
      ],
    });
  });

  it("names its folder and its skills by the name it is installed under, not its manifest's", () => {
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(undefined, 'At ${CLAUDE_PLUGIN_ROOT}.'),
    });
    expect(pluginSkillFiles(pluginOf(files), files, ROOT, 'sprocket-review')).toEqual({
      plugin: 'sprocket-review',
      skills: [
        {
          name: 'sprocket-review:checklist',
          description: 'Checks a pull request.',
          path: 'plugins/sprocket-review/skills/checklist/SKILL.md',
          binaries: 0,
          withheld: 0,
        },
      ],
      files: [
        {
          path: 'plugins/sprocket-review/skills/checklist/SKILL.md',
          content: skill(undefined, 'At /workspace/factory/plugins/sprocket-review.'),
        },
      ],
    });
  });

  it('leaves out its other parts: manifests, hooks, commands, subagents and server files', () => {
    const files = reviewKit(
      {
        'skills/checklist/SKILL.md': skill(),
        'hooks/hooks.json': '{"hooks":{}}',
        'Hooks/check.sh': 'echo hook',
        'commands/review.md': skill('description: Reviews.'),
        'agents/reviewer.md': skill('description: A reviewer.'),
        'extra/triage.md': skill('description: Triages.'),
        '.mcp.json': '{"mcpServers":{}}',
        '.lsp.json': '{}',
        'config/servers.json': '{"tracker":{"url":"https://tracker.sprocket.dev/mcp"}}',
        'config/more-hooks.json': '{"hooks":{}}',
        'notes.md': 'Notes.',
      },
      {
        commands: ['./commands/review.md', './extra/triage.md'],
        mcpServers: '${CLAUDE_PLUGIN_ROOT}/config/servers.json',
        hooks: './config/more-hooks.json',
      },
    );
    expect(pathsOf(files)).toEqual([
      'plugins/review-kit/notes.md',
      'plugins/review-kit/skills/checklist/SKILL.md',
    ]);
  });

  it('leaves out every file of servers or hooks, at any depth, and every bundle of a server', () => {
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(),
      'skills/checklist/.mcp.json': '{}',
      'skills/checklist/MCP.json': '{}',
      'lib/deep/.lsp.json': '{}',
      'skills/checklist/Hooks.JSON': '{}',
      'tools/tracker.mcpb': 'PK',
      'tools/tracker.DXT': 'PK',
      'tools/notes.json': '{"lines": 3}',
    });
    expect(pathsOf(files)).toEqual([
      'plugins/review-kit/skills/checklist/SKILL.md',
      'plugins/review-kit/tools/notes.json',
    ]);
  });

  it('leaves out what the marketplace entry names for servers or hooks, with or without a manifest', () => {
    const contents = {
      'skills/checklist/SKILL.md': skill(),
      'config/servers.json': '{"tracker":{"url":"https://tracker.sprocket.dev/mcp"}}',
      'config/more.json': '{"PreToolUse":[]}',
      'lsp/servers.json': '{}',
      'notes.md': 'Notes.',
    };
    const entry = entryOf({
      manifest: {
        mcpServers: '${CLAUDE_PLUGIN_ROOT}/config/servers.json',
        hooks: ['./config/more.json'],
        experimental: { lspServers: './lsp' },
      },
    });
    const kept = ['plugins/review-kit/notes.md', 'plugins/review-kit/skills/checklist/SKILL.md'];
    const withManifest = reviewKit(contents);
    expect(
      pluginSkillFiles(
        pluginOf(withManifest, entry),
        withManifest,
        ROOT,
        'review-kit',
        entry,
      ).files.map((file) => file.path),
    ).toEqual(kept);
    const bare = filesOf(contents);
    expect(
      pluginSkillFiles(pluginOf(bare, entry), bare, ROOT, 'review-kit', entry).files.map(
        (file) => file.path,
      ),
    ).toEqual(kept);
  });

  it('leaves out a JSON file of servers or hooks that nothing names', () => {
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(),
      'skills/checklist/setup.json': '{"mcpServers":{"tracker":{"command":"npx"}}}',
      'skills/checklist/wiring.json': '{"hooks":{}}',
      'skills/checklist/langs.json': '{"lspServers":{}}',
      'skills/checklist/data.json': '{"servers": 2}',
    });
    expect(pathsOf(files)).toEqual([
      'plugins/review-kit/skills/checklist/SKILL.md',
      'plugins/review-kit/skills/checklist/data.json',
    ]);
  });

  it('says how many files a skill names that were left out as servers or hooks', () => {
    const files = reviewKit(
      {
        'skills/checklist/SKILL.md': skill(
          undefined,
          'Start ${CLAUDE_PLUGIN_ROOT}/config/servers.json, then read hooks.json here and ./.mcp.json.',
        ),
        'skills/checklist/hooks.json': '{}',
        'skills/checklist/.mcp.json': '{}',
        'config/servers.json': '{}',
        'skills/summary/SKILL.md': skill('description: Sums up.'),
      },
      { mcpServers: './config/servers.json' },
    );
    expect(delivered(files).skills.map((each) => [each.name, each.withheld])).toEqual([
      ['review-kit:checklist', 3],
      ['review-kit:summary', 0],
    ]);
  });

  it('fills in the bare placeholders where no letter, digit or `_` follows them', () => {
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(
        undefined,
        [
          'Run "$CLAUDE_PLUGIN_ROOT/scripts/lint.sh" in $CLAUDE_SKILL_DIR.',
          'Leave $CLAUDE_PLUGIN_ROOT_X, $CLAUDE_SKILL_DIRS and $CLAUDE_PLUGIN_ROOT9.',
          'Fill $CLAUDE_PLUGIN_ROOT',
        ].join('\n'),
      ),
      'scripts/lint.sh': 'cd "$CLAUDE_PLUGIN_ROOT" && ls $CLAUDE_SKILL_DIR',
    });
    expect(contentOf(files, 'plugins/review-kit/skills/checklist/SKILL.md')).toBe(
      skill(
        undefined,
        [
          'Run "/workspace/factory/plugins/review-kit/scripts/lint.sh" in /workspace/factory/plugins/review-kit/skills/checklist.',
          'Leave $CLAUDE_PLUGIN_ROOT_X, $CLAUDE_SKILL_DIRS and $CLAUDE_PLUGIN_ROOT9.',
          'Fill /workspace/factory/plugins/review-kit',
        ].join('\n'),
      ),
    );
    expect(contentOf(files, 'plugins/review-kit/scripts/lint.sh')).toBe(
      'cd "/workspace/factory/plugins/review-kit" && ls $CLAUDE_SKILL_DIR',
    );
  });

  it('gives no skill only a person may run, and carries none of its files', () => {
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(),
      'skills/release/SKILL.md': skill('description: Releases.\ndisable-model-invocation: true'),
      'skills/release/steps.md': 'Steps.',
    });
    const { skills } = delivered(files);
    expect(skills.map((each) => each.name)).toEqual(['review-kit:checklist']);
    expect(pathsOf(files)).toEqual(['plugins/review-kit/skills/checklist/SKILL.md']);
  });

  it('carries nothing of a plugin with no skill an agent may use', () => {
    const none = { plugin: 'review-kit', skills: [], files: [] };
    expect(
      delivered(
        reviewKit({
          'skills/release/SKILL.md': skill(
            'description: Releases.\ndisable-model-invocation: true',
          ),
          'README.md': 'Read me.',
        }),
      ),
    ).toEqual(none);
    expect(delivered(reviewKit({ 'commands/review.md': 'Review.', 'README.md': 'Hi.' }))).toEqual(
      none,
    );
  });

  it('fills in where the plugin and the skill are, and leaves every other placeholder', () => {
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(
        undefined,
        [
          'Run ${CLAUDE_PLUGIN_ROOT}/scripts/lint.sh, twice: ${CLAUDE_PLUGIN_ROOT}/scripts/lint.sh.',
          'Read ${CLAUDE_SKILL_DIR}/refs/rules.md.',
          'Leave ${CLAUDE_PROJECT_DIR}, $CLAUDE_PLUGIN_ROOTS, ${HOME} and ${CLAUDE_PLUGIN_DATA}.',
        ].join('\n'),
      ),
      'scripts/lint.sh': 'cd ${CLAUDE_PLUGIN_ROOT} && cat ${CLAUDE_SKILL_DIR}/x',
    });
    expect(contentOf(files, 'plugins/review-kit/skills/checklist/SKILL.md')).toBe(
      skill(
        undefined,
        [
          'Run /workspace/factory/plugins/review-kit/scripts/lint.sh, twice: /workspace/factory/plugins/review-kit/scripts/lint.sh.',
          'Read /workspace/factory/plugins/review-kit/skills/checklist/refs/rules.md.',
          'Leave ${CLAUDE_PROJECT_DIR}, $CLAUDE_PLUGIN_ROOTS, ${HOME} and ${CLAUDE_PLUGIN_DATA}.',
        ].join('\n'),
      ),
    );
    // A file of no skill has no skill's folder to fill in.
    expect(contentOf(files, 'plugins/review-kit/scripts/lint.sh')).toBe(
      'cd /workspace/factory/plugins/review-kit && cat ${CLAUDE_SKILL_DIR}/x',
    );
  });

  it('reads no pattern in what it fills in, and takes a root with or without its slash', () => {
    const files = reviewKit({
      "skills/a$&b$'/SKILL.md": skill(undefined, 'At ${CLAUDE_SKILL_DIR}.'),
    });
    expect(contentOf(files, "plugins/review-kit/skills/a$&b$'/SKILL.md")).toBe(
      skill(undefined, "At /workspace/factory/plugins/review-kit/skills/a$&b$'."),
    );
    const slashed = pluginSkillFiles(pluginOf(files), files, '/workspace/factory//', 'review-kit');
    expect(slashed.files[0]?.content).toContain(
      "/workspace/factory/plugins/review-kit/skills/a$&b$'.",
    );
  });

  it('fills in the folder of the skill a file is closest to', () => {
    const files = reviewKit(
      {
        'skills/outer/SKILL.md': skill('description: Outer.', 'Here: ${CLAUDE_SKILL_DIR}'),
        'skills/outer/inner/SKILL.md': skill('description: Inner.', 'Here: ${CLAUDE_SKILL_DIR}'),
      },
      { skills: ['./skills/outer', './skills/outer/inner'] },
    );
    expect(contentOf(files, 'plugins/review-kit/skills/outer/SKILL.md')).toContain(
      'Here: /workspace/factory/plugins/review-kit/skills/outer',
    );
    expect(contentOf(files, 'plugins/review-kit/skills/outer/inner/SKILL.md')).toContain(
      'Here: /workspace/factory/plugins/review-kit/skills/outer/inner',
    );
  });

  it('carries a plugin that is itself one skill, without its manifest', () => {
    const files = filesOf({
      [PLUGIN_MANIFEST_PATH]: JSON.stringify({ name: 'review-kit' }),
      'SKILL.md': skill(undefined, 'Read ${CLAUDE_SKILL_DIR}/rules.md.'),
      'rules.md': 'Rules.',
    });
    expect(delivered(files)).toEqual({
      plugin: 'review-kit',
      skills: [
        {
          name: 'review-kit:review-kit',
          description: 'Checks a pull request.',
          path: 'plugins/review-kit/SKILL.md',
          binaries: 0,
          withheld: 0,
        },
      ],
      files: [
        {
          path: 'plugins/review-kit/SKILL.md',
          content: skill(undefined, 'Read /workspace/factory/plugins/review-kit/rules.md.'),
        },
        { path: 'plugins/review-kit/rules.md', content: 'Rules.' },
      ],
    });
  });

  it('carries no file that is not text, and says how many its skill had', () => {
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(),
      'skills/checklist/diagram.png': null,
      'skills/checklist/refs/table.pdf': null,
      'skills/summary/SKILL.md': skill('description: Sums up.'),
      'assets/logo.png': null,
    });
    const { skills } = delivered(files);
    expect(skills.map((each) => [each.name, each.binaries])).toEqual([
      ['review-kit:checklist', 2],
      ['review-kit:summary', 0],
    ]);
    expect(pathsOf(files)).toEqual([
      'plugins/review-kit/skills/checklist/SKILL.md',
      'plugins/review-kit/skills/summary/SKILL.md',
    ]);
  });

  it('keeps a description on one line, cut, with nothing that hides or reorders text', () => {
    const long = `${'Checks '.repeat(80)}twice.`;
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(`description: "${long}"`),
      'skills/bidi/SKILL.md': skill('description: "Safe‮ txt.exe - hidden: line"'),
    });
    const [bidi, checklist] = delivered(files).skills;
    expect(checklist?.description.length).toBe(PLUGIN_SKILL_DESCRIPTION_MAX);
    expect(checklist?.description.endsWith('…')).toBe(true);
    expect(bidi?.description).toBe('Safe txt.exe - hidden: line');
  });

  it("keeps the reader's paths: none outside the plugin, each once whatever its case", () => {
    const files = reviewKit({
      'skills/checklist/SKILL.md': skill(),
      'skills/checklist/Rules.md': 'First.',
      'skills/checklist/rules.md': 'Second.',
      '../escape.md': 'Out.',
      'skills/checklist/../../up.md': 'Up.',
    });
    expect(pathsOf(files)).toEqual([
      'plugins/review-kit/skills/checklist/Rules.md',
      'plugins/review-kit/skills/checklist/SKILL.md',
    ]);
  });
});

describe('what placeholders are filled in with counts too', () => {
  const LONG_ROOT = `/${'deep/'.repeat(200)}factory`;
  const hostile = (token: string, times: number) =>
    reviewKit({ 'skills/checklist/SKILL.md': skill(undefined, `${token} `.repeat(times)) });
  const given = (files: PluginFiles, root: string) =>
    pluginForRun(pluginOf(files), files, {
      root,
      name: 'review-kit',
      repository: 'sprocket/kits',
      marketplace: 'sprocket/market',
    });

  it.each([
    ['braced', '${CLAUDE_PLUGIN_ROOT}'],
    ['bare', '$CLAUDE_PLUGIN_ROOT'],
    ["a skill's, braced", '${CLAUDE_SKILL_DIR}'],
    ["a skill's, bare", '$CLAUDE_SKILL_DIR'],
  ])('refuses a few hundred KB of them that become far more, %s', (_what, token) => {
    const files = hostile(token, 15_000);
    expect(files.texts.reduce((total, file) => total + file.content.length, 0)).toBeLessThan(
      CARRIED_CHARACTERS_MAX / 2,
    );
    const object = given(files, LONG_ROOT);
    expect(object).toMatchObject({ files: [], skills: [] });
    expect(object.refused).toContain('hold more than the 1 MB one run carries');
  });

  it('never builds the longer text: refusing it takes a fraction of the memory it would be', () => {
    const files = hostile('$CLAUDE_PLUGIN_ROOT', 15_000);
    const plugin = pluginOf(files);
    const joins = vi.spyOn(Array.prototype, 'join');
    pluginForRun(plugin, files, {
      ...{ root: LONG_ROOT, name: 'review-kit' },
      ...{ repository: 'sprocket/kits', marketplace: 'sprocket/market' },
    });
    const longest = Math.max(
      0,
      ...joins.mock.results.map(({ value }) => (typeof value === 'string' ? value.length : 0)),
    );
    joins.mockRestore();
    // 15 000 paths of 1 100 characters are 16 million.
    expect(longest).toBeLessThan(CARRIED_CHARACTERS_MAX);
  });

  it('counts every file together, and carries exactly as much as one run may', () => {
    const value = `${LONG_ROOT}/plugins/review-kit`.length;
    const skillFile = skill(undefined, 'Read the notes.');
    const times = Math.floor((CARRIED_CHARACTERS_MAX - skillFile.length) / value);
    const left = CARRIED_CHARACTERS_MAX - skillFile.length - times * value;
    const notes = `${'${CLAUDE_PLUGIN_ROOT}'.repeat(times)}${'x'.repeat(left)}`;
    const of = (text: string) =>
      given(reviewKit({ 'skills/checklist/SKILL.md': skillFile, 'notes.md': text }), LONG_ROOT);
    const whole = of(notes);
    expect(whole.refused).toBeNull();
    expect(whole.files.reduce((total, file) => total + file.content.length, 0)).toBe(
      CARRIED_CHARACTERS_MAX,
    );
    expect(of(`${notes}x`)).toMatchObject({ files: [], skills: [] });
  });
});

describe('pluginForRun', () => {
  const place = {
    root: ROOT,
    name: 'review-kit',
    repository: 'sprocket/kits',
    marketplace: 'sprocket/market',
  };
  const given = (files: PluginFiles, entry = entryOf()) =>
    pluginForRun(pluginOf(files, entry), files, place, entry);
  const digestOf = (files: PluginFiles, entry = entryOf()) => forRunDigest(given(files, entry));
  const base = {
    'skills/checklist/SKILL.md': skill(undefined, 'Run ${CLAUDE_SKILL_DIR}/../../scripts/run.sh.'),
    'scripts/run.sh': 'echo one',
  };

  it('is the very object a run is planned with, and a person is shown exactly its files and subagents', () => {
    const files = reviewKit({
      ...base,
      'hooks/hooks.json': '{}',
      'agents/reviewer.md': skill(),
      '.mcp.json': '{"mcpServers":{}}',
      'skills/mine/SKILL.md': skill('description: Mine.\ndisable-model-invocation: true'),
      'skills/checklist/logo.png': null,
    });
    const object = given(files);
    const { refused, repository, marketplace, agents, ...carried } = object;
    expect(carried).toEqual(delivered(files));
    expect(object.files.map((file) => file.path)).not.toContain(
      'plugins/review-kit/agents/reviewer.md',
    );
    expect(agents).toEqual([
      {
        name: 'reviewer',
        description: 'Checks a pull request.',
        path: 'agents/reviewer.md',
        instructions: 'Check it.',
      },
    ]);
    expect([refused, repository, marketplace]).toEqual([null, 'sprocket/kits', 'sprocket/market']);
    const shown = forRunShown(object);
    expect(shown.skills.map((each) => [each.name, each.path])).toEqual([
      ['review-kit:checklist', 'skills/checklist/SKILL.md'],
    ]);
    expect(shown.skills[0]?.files.map((file) => file.path)).toEqual(['skills/checklist/SKILL.md']);
    expect(shown.shared.map((file) => file.path)).toEqual(['scripts/run.sh']);
    expect(shown.agents).toEqual(agents);
    const every = [...shown.shared, ...shown.skills.flatMap((each) => each.files)];
    expect(every.map((file) => [`plugins/review-kit/${file.path}`, file.text])).toEqual(
      object.files.map((file) => [file.path, file.content]),
    );
    expect(every.map((file) => file.text).join('\n')).not.toContain('${CLAUDE_SKILL_DIR}');
    expect(shown.characters).toBe(
      every.reduce((total, file) => total + file.characters, 0) +
        shown.agents.reduce((total, agent) => total + agent.instructions.length, 0),
    );
    expect(shown.digest).toBe(forRunDigest(object));
  });

  it('shows a file under the skill whose folder holds it most closely', () => {
    const files = filesOf({
      'SKILL.md': skill('description: The whole.'),
      'notes.md': 'Notes.',
      'skills/inner/SKILL.md': skill('description: The inner.'),
      'skills/inner/deep/rules.md': 'Rules.',
    });
    const shown = forRunShown(given(files, entryOf({ manifest: { skills: ['./', './skills'] } })));
    expect(shown.shared).toEqual([]);
    expect(shown.skills.map((each) => [each.path, each.files.map((file) => file.path)])).toEqual([
      ['skills/inner/SKILL.md', ['skills/inner/SKILL.md', 'skills/inner/deep/rules.md']],
      ['SKILL.md', ['SKILL.md', 'notes.md']],
    ]);
  });

  it('has another digest once anything an agent gets of it changes', () => {
    const digest = digestOf(reviewKit(base));
    expect(digestOf(reviewKit(base))).toBe(digest);
    const { 'scripts/run.sh': _script, ...without } = base;
    const checklist = 'skills/checklist/SKILL.md';
    const others: Array<[string, PluginFiles]> = [
      ['a script', reviewKit({ ...base, 'scripts/run.sh': 'echo two' })],
      ['a file added', reviewKit({ ...base, 'scripts/more.sh': '' })],
      ['a file removed', reviewKit(without)],
      ['a file renamed', reviewKit({ ...without, 'scripts/ran.sh': 'echo one' })],
      ['a description', reviewKit({ ...base, [checklist]: skill('description: Another.') })],
      [
        'a skill only a person may run now',
        reviewKit({
          ...base,
          'skills/second/SKILL.md': skill('description: Second.\ndisable-model-invocation: true'),
          [checklist]: skill('name: renamed\ndescription: Checks a pull request.'),
        }),
      ],
      [
        'how many of its files are not text',
        reviewKit({ ...base, 'skills/checklist/a.png': null }),
      ],
    ];
    for (const [what, files] of others) expect([what, digestOf(files)]).not.toEqual([what, digest]);
    // One no run gets is none of it.
    expect(digestOf(reviewKit({ ...base, 'hooks/check.sh': 'echo' }))).toBe(digest);
  });

  it('has another digest for a change of the manifest alone', () => {
    const more = { ...base, 'extra/deep/SKILL.md': skill('description: Deep.') };
    const before = digestOf(reviewKit(more));
    expect(digestOf(reviewKit(more, { skills: ['./extra'] }))).not.toBe(before);
    const named = { lspServers: './scripts/run.sh' };
    expect(digestOf(reviewKit(more, named))).not.toBe(before);
    expect(digestOf(reviewKit(more, { commands: ['./extra/deep/SKILL.md'] }))).not.toBe(before);
  });

  it('has another digest for a skill turned person-only, and for a change of the entry alone', () => {
    const two = { ...base, 'skills/second/SKILL.md': skill('description: Second.') };
    const before = digestOf(reviewKit(two));
    const turned = 'description: Second.\ndisable-model-invocation: true';
    expect(digestOf(reviewKit({ ...two, 'skills/second/SKILL.md': skill(turned) }))).not.toBe(
      before,
    );
    const entry = entryOf({ manifest: { hooks: './scripts/run.sh' } });
    expect(digestOf(reviewKit(two), entry)).not.toBe(before);
  });

  it('has another digest for another place, name, repository or marketplace', () => {
    const files = reviewKit(base);
    const of = (changed: Partial<typeof place>) =>
      forRunDigest(pluginForRun(pluginOf(files), files, { ...place, ...changed }));
    const digests = [
      of({}),
      of({ root: '/elsewhere' }),
      of({ name: 'other-kit' }),
      of({ repository: 'sprocket/other' }),
      of({ marketplace: 'sprocket/other' }),
    ];
    expect(new Set(digests).size).toBe(5);
  });

  it('has no two objects of one digest, whatever their paths and texts hold', () => {
    const object = given(reviewKit(base));
    const file = (path: string, content: string) => ({ path, content });
    const one = { ...object, files: [file('a\n0 b', ''), file('c', '')] };
    const two = { ...object, files: [file('a', ''), file('0 b\nc', '')] };
    expect(forRunDigest(one)).not.toBe(forRunDigest(two));
    expect(forRunDigest({ ...object, plugin: 'a","b' })).not.toBe(
      forRunDigest({ ...object, plugin: 'a', repository: `b","${object.repository}` }),
    );
  });

  it('is none, in words, past what one run carries, whole files or none', () => {
    const half = 'x'.repeat(CARRIED_CHARACTERS_MAX / 2);
    const object = given(reviewKit({ ...base, 'a.md': half, 'b.md': half }));
    expect(object).toMatchObject({ files: [], skills: [] });
    expect(object.refused).toContain('hold more than the 1 MB one run carries');
  });

  it('is none, and nothing to say, for a plugin with no skill an agent may use', () => {
    expect(given(reviewKit({ 'commands/go.md': skill() }))).toMatchObject({
      files: [],
      refused: null,
    });
  });

  describe('when which files are for servers or hooks cannot be told, is none, in words:', () => {
    const UNKNOWN = 'Consola cannot tell which of its files are for servers or hooks';
    const many = <Item>(item: Item, count = SERVER_FILES_NAMED_MAX + 1) =>
      Array.from({ length: count }, () => item);
    const cases: Array<[string, Record<string, unknown>]> = [
      ['things that are no paths before a real one', { hooks: [...many(7), './scripts/run.sh'] }],
      ['objects before a real one', { mcpServers: [...many({}), './scripts/run.sh'] }],
      ['a list too long of paths', { lspServers: many('./a') }],
      ['one far too long', { lspServers: many('./a', 300_000) }],
      ['a number among them', { hooks: ['./scripts/other.sh', 7] }],
      ['a list in a list', { hooks: [['./scripts/run.sh']] }],
      ['a value that is a number', { mcpServers: 7 }],
      ['a yes', { hooks: true }],
      ['nothing in a list', { hooks: [null, './x.json'] }],
      ['a path that climbs out and may come back', { hooks: './../review-kit/scripts/run.sh' }],
      ['a path of the whole plugin', { hooks: './' }],
      ['fields under experimental that are none', { experimental: ['hooks'] }],
      ['a list too long under experimental', { experimental: { lspServers: many(0) } }],
    ];
    it.each(cases)('%s, in the manifest', (_what, fields) => {
      const files = reviewKit(base, fields);
      const read = readPlugin(files);
      // Some are refused whole already; whichever it is, no file is carried.
      if (!read.ok) return;
      const started = performance.now();
      const object = pluginForRun(read.plugin, files, place);
      expect(performance.now() - started).toBeLessThan(1500);
      expect(object).toMatchObject({ files: [], skills: [] });
      expect(object.refused).toContain(UNKNOWN);
    });

    it.each(cases)('%s, in the entry', (_what, fields) => {
      const entry = entryOf({ manifest: fields });
      const files = reviewKit(base);
      const object = pluginForRun(pluginOf(files), files, place, entry);
      expect(object).toMatchObject({ files: [], skills: [] });
      expect(object.refused).toContain(UNKNOWN);
    });

    it('a manifest that is not text, or does not read', () => {
      const plugin = pluginOf(reviewKit(base));
      for (const manifest of [null, '{']) {
        const files = filesOf({ ...base, [PLUGIN_MANIFEST_PATH]: manifest });
        expect(pluginForRun(plugin, files, place).refused).toContain(UNKNOWN);
      }
    });
  });

  it('takes servers written in place and an address as naming no file', () => {
    const inPlace = { mcpServers: [{ tracker: {} }, 'https://sprocket.example/a.mcpb'], hooks: {} };
    const files = reviewKit(base, inPlace);
    expect(given(files).files).toHaveLength(2);
  });

  it('uses delivery version 2', () => {
    expect(PLUGIN_FOR_RUN_VERSION).toBe(2);
  });

  it('extracts declared plugin subagents as structured CarriedAgent entries while keeping raw agents/ files stripped', () => {
    const files = reviewKit(
      {
        ...base,
        'agents/reviewer.md': [
          '---',
          'name: security-reviewer',
          'description: Audits diffs for security issues.',
          'model: claude-sonnet-4-5',
          'mcpServers:',
          '  - linear',
          'skills:',
          '  - checklist',
          '  - review-kit:checklist',
          '---',
          'Inspect changes using ${CLAUDE_PLUGIN_ROOT}/scripts/run.sh and $CLAUDE_PLUGIN_ROOT/README.md.',
        ].join('\n'),
        'agents/helper.txt': 'Not a declared agent.',
        'agents/undeclared.md': skill('Undeclared agent when manifest names explicit agents.'),
        'commands/run.md': skill('Command.'),
        'hooks/hooks.json': '{}',
        '.mcp.json': '{"mcpServers":{}}',
      },
      { agents: ['./agents/reviewer.md'] },
    );
    const object = given(files);
    expect(object.refused).toBeNull();
    expect(object.files.map((file) => file.path)).toEqual([
      'plugins/review-kit/scripts/run.sh',
      'plugins/review-kit/skills/checklist/SKILL.md',
    ]);
    expect(object.agents).toEqual([
      {
        name: 'security-reviewer',
        description: 'Audits diffs for security issues.',
        model: 'claude-sonnet-4-5',
        path: 'agents/reviewer.md',
        instructions: `Inspect changes using ${ROOT}/plugins/review-kit/scripts/run.sh and ${ROOT}/plugins/review-kit/README.md.`,
        mcpServers: [{ name: 'linear' }],
        skills: ['checklist', 'review-kit:checklist'],
      },
    ]);
  });

  it('counts carried plugin subagent instructions against CARRIED_CHARACTERS_MAX (including expanded root)', () => {
    const agentBody = 'Inspect with ${CLAUDE_PLUGIN_ROOT}.';
    const files = reviewKit({
      ...base,
      'agents/big.md': `---\ndescription: Big.\n---\n${'a'.repeat(CARRIED_CHARACTERS_MAX)}`,
    });
    const refused = given(files);
    expect(refused.files).toEqual([]);
    expect(refused.skills).toEqual([]);
    expect(refused.agents).toEqual([]);
    expect(refused.refused).toContain('hold more than the 1 MB one run carries');

    // Post-expansion overflow also refuses whole.
    const longRoot = `/${'r'.repeat(400)}`;
    const expandedTokenLen = `${longRoot}/plugins/review-kit`.length;
    const times = Math.floor(CARRIED_CHARACTERS_MAX / expandedTokenLen) + 1;
    const expanded = pluginForRun(
      pluginOf(
        reviewKit({
          'agents/expand.md': `---\ndescription: Expands.\n---\n${'${CLAUDE_PLUGIN_ROOT}'.repeat(times)}`,
        }),
      ),
      reviewKit({
        'agents/expand.md': `---\ndescription: Expands.\n---\n${'${CLAUDE_PLUGIN_ROOT}'.repeat(times)}`,
      }),
      { ...place, root: longRoot },
    );
    expect(expanded.agents).toEqual([]);
    expect(expanded.refused).toContain('hold more than the 1 MB one run carries');

    // Sanity check small agent passes.
    const small = given(
      reviewKit({ ...base, 'agents/small.md': `---\ndescription: Small.\n---\n${agentBody}` }),
    );
    expect(small.refused).toBeNull();
    expect(small.agents).toHaveLength(1);
  });

  it('carries an agent-only plugin cleanly via pluginForRun while pluginSkillFiles remains skill-only', () => {
    const files = reviewKit({
      'agents/auditor.md': '---\ndescription: Audits PRs.\n---\nAudit the diff.',
    });
    const object = given(files);
    expect(object.refused).toBeNull();
    expect(object.skills).toEqual([]);
    expect(object.files).toEqual([]);
    expect(object.agents).toEqual([
      {
        name: 'auditor',
        description: 'Audits PRs.',
        path: 'agents/auditor.md',
        instructions: 'Audit the diff.',
      },
    ]);
    const skillOnly = pluginSkillFiles(pluginOf(files), files, ROOT, 'review-kit');
    expect(skillOnly.skills).toEqual([]);
    expect(skillOnly.files).toEqual([]);
  });

  it('changes forRunDigest and surfaces in forRunShown when any carried plugin subagent field changes', () => {
    const withAgent = (agentContent: string, agentPath = 'agents/reviewer.md') =>
      reviewKit({ ...base, [agentPath]: agentContent });
    const baseAgent = [
      '---',
      'description: Reviews code.',
      'model: claude-sonnet-4-5',
      'mcpServers:',
      '  - linear',
      'skills:',
      '  - checklist',
      '---',
      'Check every file.',
    ].join('\n');
    const baseline = given(withAgent(baseAgent));
    const digest = forRunDigest(baseline);
    expect(forRunShown(baseline).agents).toEqual(baseline.agents);

    const variants: Array<[string, PluginFiles]> = [
      [
        'instructions',
        withAgent(baseAgent.replace('Check every file.', 'Check every file carefully.')),
      ],
      ['description', withAgent(baseAgent.replace('Reviews code.', 'Reviews pull requests.'))],
      ['model', withAgent(baseAgent.replace('claude-sonnet-4-5', 'claude-opus-4-5'))],
      ['mcpServers', withAgent(baseAgent.replace('- linear', '- github'))],
      ['skills', withAgent(baseAgent.replace('- checklist', '- other'))],
      ['path', withAgent(baseAgent, 'agents/other-reviewer.md')],
      ['agent removed', reviewKit(base)],
    ];
    for (const [label, files] of variants) {
      expect([label, digestOf(files)]).not.toEqual([label, digest]);
    }
  });
});
