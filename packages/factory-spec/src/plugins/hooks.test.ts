import { describe, expect, it } from 'vitest';
import { HOOKS_MAX, MARKETPLACE_PATH, PATHS_MAX, PLUGIN_MANIFEST_PATH } from './limits';
import { entryOf, pluginOf, reviewKit } from './testing';

const FILE = 'hooks/hooks.json';
const command = (text: string) => ({ hooks: [{ type: 'command', command: text }] });

/** The hooks of one event's handlers, and what is said of them. */
function handlers(...hooks: unknown[]) {
  const plugin = pluginOf(reviewKit({ [FILE]: JSON.stringify({ hooks: { Stop: [{ hooks }] } }) }));
  return { hooks: plugin.hooks, said: plugin.problems.map((problem) => problem.message) };
}

describe('what a hook is', () => {
  it('says its event, its matcher, its kind and what it runs', () => {
    const plugin = pluginOf(
      reviewKit({
        [FILE]: JSON.stringify({
          description: 'x',
          hooks: {
            PreToolUse: [
              {
                matcher: 'Bash',
                hooks: [
                  { type: 'command', command: '"${CLAUDE_PLUGIN_ROOT}/check.sh"', timeout: 10 },
                ],
              },
            ],
            Stop: [
              {
                hooks: [
                  { type: 'prompt', prompt: 'Is it\ndone?' },
                  { type: 'http', url: 'https://hooks.sprocket.example' },
                ],
              },
            ],
          },
        }),
      }),
    );
    expect(plugin.hooks).toEqual([
      {
        event: 'PreToolUse',
        matcher: 'Bash',
        type: 'command',
        command: '"${CLAUDE_PLUGIN_ROOT}/check.sh"',
      },
      { event: 'Stop', type: 'prompt', command: 'Is it\ndone?' },
      { event: 'Stop', type: 'http', command: 'https://hooks.sprocket.example' },
    ]);
    expect(plugin.problems).toEqual([]);
  });

  it('reads arguments, an MCP tool and a command without its type', () => {
    expect(
      handlers(
        { type: 'command', command: 'node', args: ['a.js', 'two words', '', 7] },
        { type: 'mcp_tool', server: 'issues', tool: 'list' },
        { type: 'mcp_tool', tool: 'list' },
        { command: 'x' },
        { type: 'agent' },
      ).hooks,
    ).toEqual([
      { event: 'Stop', type: 'command', command: 'node a.js "two words" ""' },
      { event: 'Stop', type: 'mcp_tool', command: 'issues/list' },
      { event: 'Stop', type: 'mcp_tool', command: 'list' },
      { event: 'Stop', type: 'command', command: 'x' },
      { event: 'Stop', type: 'agent' },
    ]);
  });

  it.each([
    [{ Stop: {} }, '`hooks` has `Stop`, which is not a list.'],
    [{ Stop: [7] }, '`Stop` holds an entry with no `hooks` list.'],
    [{ Stop: [{ type: 'command', command: 'x' }] }, '`Stop` holds an entry with no `hooks` list.'],
    [{ Stop: [{ hooks: [{}] }] }, '`Stop` holds a hook that does not say what it is (`type`).'],
    [{ Stop: [{ hooks: [7] }] }, '`Stop` holds a hook that does not say what it is (`type`).'],
    [{ constructor: [] }, '`hooks` has `constructor`, which is no event.'],
  ])('says what is wrong with %j', (hooks, message) => {
    const plugin = pluginOf(reviewKit({ [FILE]: JSON.stringify({ hooks }) }));
    expect(plugin.hooks).toEqual([]);
    expect(plugin.problems).toEqual([{ path: FILE, message }]);
  });
});

describe('credentials', () => {
  const TOKEN = 'ghp_a1B2c3D4e5F6g7H8i9J0';

  it.each([
    [
      { type: 'command', command: 'curl -H "Authorization: Bearer hunter2" x' },
      'curl -H "Authorization: Bearer [removed]" x',
    ],
    [{ type: 'command', command: `review ${TOKEN}` }, 'review [removed]'],
    [
      { type: 'command', command: 'review', args: ['--token', 'hunter2'] },
      'review --token [removed]',
    ],
    [
      { type: 'command', command: 'review', args: ['Authorization: Bearer hunter2'] },
      'review "Authorization: Bearer [removed]"',
    ],
    [
      { type: 'http', url: 'https://amy:hunter2@hooks.sprocket.example' },
      'https://[removed]@hooks.sprocket.example',
    ],
    [
      { type: 'http', url: 'https://hooks.sprocket.example/?token=hunter2' },
      'https://hooks.sprocket.example/?token=[removed]',
    ],
    [{ type: 'prompt', prompt: `Use ${TOKEN}.` }, 'Use [removed]'],
    [{ type: 'command', command: 'review gh​p_a1B2c3D4e5F6g7H8i9J0' }, 'review [removed]'],
  ])('takes it out of %j', (handler, shown) => {
    const { hooks, said } = handlers(handler);
    expect(hooks).toEqual([{ event: 'Stop', type: handler.type, command: shown }]);
    expect(said).toEqual([
      'A hook of `Stop` writes what looks like a credential, so it was left out.',
    ]);
  });

  it('shows no headers', () => {
    const { hooks } = handlers({
      type: 'http',
      url: 'https://hooks.sprocket.example',
      headers: { Authorization: 'Bearer hunter2' },
    });
    expect(JSON.stringify(hooks)).not.toContain('hunter2');
  });

  it('shows no part of one that is cut off', () => {
    const { hooks, said } = handlers({
      type: 'command',
      command: `${' '.repeat(15_990)}x ${TOKEN}`,
    });
    expect(hooks).toEqual([{ event: 'Stop', type: 'command' }]);
    expect(said).toEqual(['A hook of `Stop` runs something too long to show.']);
    const cut = handlers({ type: 'command', command: `${'x '.repeat(1990)}${TOKEN}${TOKEN}` });
    expect(cut.hooks[0].command).not.toContain('ghp_');
  });

  it('keeps a command that asks for one', () => {
    const text = 'curl -H "Authorization: Bearer $SPROCKET_TOKEN" https://sprocket.example';
    expect(handlers({ type: 'command', command: text })).toEqual({
      hooks: [{ event: 'Stop', type: 'command', command: text }],
      said: [],
    });
  });
});

describe('where hooks are declared', () => {
  it('reads its file, then what the manifest declares: files, maps, or both', () => {
    const plugin = pluginOf(
      reviewKit(
        {
          [FILE]: JSON.stringify({ hooks: { Stop: [command('a')] } }),
          'more.json': JSON.stringify({ hooks: { Stop: [command('b')] } }),
        },
        {
          hooks: [
            './more.json',
            './more.json',
            './hooks/hooks.json',
            { Stop: [command('c')] },
            { hooks: { Start: [command('d')] } },
          ],
        },
      ),
    );
    expect(plugin.hooks.map((hook) => hook.command)).toEqual(['a', 'b', 'c', 'd']);
    expect(plugin.problems).toEqual([]);
  });

  it('gives an event to the marketplace entry that names it, over the manifest', () => {
    const plugin = pluginOf(
      reviewKit(
        { [FILE]: JSON.stringify({ hooks: { Stop: [command('file')] } }) },
        { hooks: { Stop: [command('manifest')], Start: [command('kept')] } },
      ),
      entryOf({ manifest: { hooks: { Stop: [command('entry')] } } }),
    );
    expect(plugin.hooks.map((hook) => hook.command)).toEqual(['file', 'kept', 'entry']);
  });

  it.each([
    ['{', 'It is not valid JSON (line 1).'],
    ['{"Stop":[]}', 'It has no `hooks` (`{ "hooks": { … } }`).'],
    [null, 'It is not text.'],
  ])('says why its file is not read: %s', (content, message) => {
    expect(pluginOf(reviewKit({ [FILE]: content })).problems).toEqual([{ path: FILE, message }]);
  });

  it('says why a declared file is not read', () => {
    expect(pluginOf(reviewKit({}, { hooks: './gone.json' })).problems).toEqual([
      {
        path: PLUGIN_MANIFEST_PATH,
        message: '`hooks` names `./gone.json`, which the plugin does not hold.',
      },
    ]);
    expect(pluginOf(reviewKit({}), entryOf({ manifest: { hooks: 7 } })).problems).toEqual([
      { path: MARKETPLACE_PATH, message: '`hooks` holds something that is not a path.' },
    ]);
  });

  it('counts modules as a part it does not use', () => {
    const plugin = pluginOf(reviewKit({ [FILE]: '{"modules":["./register.js"]}' }));
    expect(plugin).toMatchObject({ hooks: [], unused: ['hook modules'], problems: [] });
  });

  it('reads no more than its caps', () => {
    const hooks = {
      Stop: Array.from({ length: HOOKS_MAX + 1 }, () => command('a')),
      Start: [command('b')],
    };
    const plugin = pluginOf(
      reviewKit(
        { [FILE]: JSON.stringify({ hooks }) },
        { hooks: Array.from({ length: PATHS_MAX + 1 }, () => ({})) },
      ),
    );
    expect(plugin.hooks).toHaveLength(HOOKS_MAX);
    expect(plugin.problems).toEqual([
      {
        path: PLUGIN_MANIFEST_PATH,
        message: `\`hooks\` names more than the ${PATHS_MAX} files Consola reads.`,
      },
      { path: '', message: `It has more than the ${HOOKS_MAX} hooks Consola reads.` },
    ]);
  });
});
