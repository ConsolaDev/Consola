import { describe, expect, it } from 'vitest';
import { PLUGIN_SKILL_DESCRIPTION_MAX, pluginCarried, pluginSkillFiles } from './delivery';
import { CARRIED_CHARACTERS_MAX, PLUGIN_MANIFEST_PATH, SERVER_FILES_NAMED_MAX } from './limits';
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

describe('pluginCarried', () => {
  const carried = (files: PluginFiles) => pluginCarried(pluginOf(files), files);
  const base = {
    'skills/checklist/SKILL.md': skill(undefined, 'Run ${CLAUDE_SKILL_DIR}/../../scripts/run.sh.'),
    'scripts/run.sh': 'echo one',
  };

  it('is exactly the files a run carries, by path, as they are written', () => {
    const files = reviewKit({
      ...base,
      'hooks/hooks.json': '{}',
      'agents/reviewer.md': skill(),
      '.mcp.json': '{"mcpServers":{}}',
      'skills/mine/SKILL.md': skill('description: Mine.\ndisable-model-invocation: true'),
      'skills/checklist/logo.png': null,
    });
    const read = carried(files);
    expect(read.files.map((file) => file.path)).toEqual([
      'scripts/run.sh',
      'skills/checklist/SKILL.md',
    ]);
    expect(read.files.map((file) => `plugins/review-kit/${file.path}`)).toEqual(pathsOf(files));
    expect(read.characters).toBe(
      base['scripts/run.sh'].length + base['skills/checklist/SKILL.md'].length,
    );
    expect(read.refused).toBeNull();
  });

  // An update that changes only a script must never read as changing nothing.
  it('has another digest once any carried file is added, removed or changed', () => {
    const digest = carried(reviewKit(base)).digest;
    expect(carried(reviewKit(base)).digest).toBe(digest);
    const others = [
      { ...base, 'scripts/run.sh': 'echo two' },
      { ...base, 'scripts/more.sh': '' },
      { 'skills/checklist/SKILL.md': base['skills/checklist/SKILL.md'] },
      { ...base, 'scripts/run.sh': undefined, 'scripts/ran.sh': 'echo one' },
    ];
    for (const contents of others) {
      const kept = Object.fromEntries(
        Object.entries(contents).filter((each): each is [string, string] => each[1] !== undefined),
      );
      expect(carried(reviewKit(kept)).digest).not.toBe(digest);
    }
    // One no run carries is none of it.
    const hook = { ...base, 'hooks/check.sh': 'echo' };
    expect(carried(reviewKit(hook)).digest).toBe(digest);
  });

  it('is none, in words, past what one run carries, whole files or none', () => {
    const half = 'x'.repeat(CARRIED_CHARACTERS_MAX / 2);
    const read = carried(reviewKit({ ...base, 'a.md': half, 'b.md': half }));
    expect(read).toMatchObject({ files: [], characters: 0 });
    expect(read.refused).toContain('hold more than the 1 MB one run carries');
    expect(delivered(reviewKit({ ...base, 'a.md': half, 'b.md': half })).files).toEqual([]);
  });

  it('is none, in words, for a plugin that names too many files of servers, and soon', () => {
    // Just under the longest manifest that is read.
    const lspServers = Array.from({ length: 300_000 }, () => './a');
    const files = reviewKit(base, { lspServers });
    const plugin = pluginOf(files);
    const started = performance.now();
    const read = pluginCarried(plugin, files);
    expect(performance.now() - started).toBeLessThan(1500);
    expect(read.files).toEqual([]);
    expect(read.refused).toContain(`more than ${SERVER_FILES_NAMED_MAX} files of servers or hooks`);
    const some = Array.from({ length: SERVER_FILES_NAMED_MAX }, (_, index) => `./s${index}`);
    expect(pluginCarried(plugin, reviewKit(base, { lspServers: some })).files).toHaveLength(2);
  });

  it('is none, and nothing to say, for a plugin with no skill an agent may use', () => {
    expect(carried(reviewKit({ 'commands/go.md': skill() }))).toMatchObject({
      files: [],
      refused: null,
    });
  });
});
