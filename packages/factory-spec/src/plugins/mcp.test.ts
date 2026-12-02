import { describe, expect, it } from 'vitest';
import {
  MCP_ARGS_MAX,
  MCP_HEADERS_MAX,
  MCP_SERVERS_MAX,
  PATHS_MAX,
  PLUGIN_MANIFEST_PATH,
} from './limits';
import { pluginOf, reviewKit } from './testing';

const read = (mcp: unknown, manifest: object = {}, more: Record<string, string | null> = {}) =>
  pluginOf(reviewKit({ '.mcp.json': JSON.stringify(mcp), ...more }, manifest));

/** One server, and what is said of it. */
function server(given: unknown) {
  const plugin = read({ mcpServers: { issues: given } });
  return { ...plugin.mcpServers[0], said: plugin.problems.map((problem) => problem.message) };
}

describe('how a server is reached', () => {
  it('reads http, sse and stdio', () => {
    expect(
      read({
        mcpServers: {
          a: { type: 'http', url: 'https://mcp.sprocket.example' },
          b: { type: 'sse', url: 'https://mcp.sprocket.example/sse' },
          c: { type: 'stdio', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.js'] },
          d: { type: 'streamable-http', url: 'https://mcp.sprocket.example' },
        },
      }),
    ).toMatchObject({
      mcpServers: [
        {
          name: 'a',
          transport: 'http',
          url: 'https://mcp.sprocket.example',
          headers: {},
          args: [],
          needs: [],
        },
        { name: 'b', transport: 'sse', url: 'https://mcp.sprocket.example/sse' },
        {
          name: 'c',
          transport: 'stdio',
          command: 'node',
          args: ['${CLAUDE_PLUGIN_ROOT}/server.js'],
          needs: [],
        },
        { name: 'd', transport: 'http' },
      ],
      problems: [],
    });
  });

  it('goes by its url or its command when it names no type', () => {
    expect(server({ url: 'https://mcp.sprocket.example' })).toMatchObject({ transport: 'http' });
    expect(server({ command: 'node' })).toMatchObject({ transport: 'stdio', command: 'node' });
  });

  it('is incomplete when it says nothing, with nothing to correct', () => {
    expect(server({})).toEqual({
      name: 'issues',
      transport: 'incomplete',
      headers: {},
      args: [],
      needs: [],
      said: [],
    });
  });

  it.each([
    [{ type: 'http' }, 'Its MCP server `issues` has no `url` that can be read.'],
    [{ type: 'sse', url: ' ' }, 'Its MCP server `issues` has no `url` that can be read.'],
    [
      { type: 'http', url: `https://x.example/${'a'.repeat(5000)}` },
      'Its MCP server `issues` has no `url` that can be read.',
    ],
    [
      { url: 'ftp://mcp.sprocket.example' },
      'Its MCP server `issues` has a `url` that is not a web address (`https://…`).',
    ],
    [
      { url: 'javascript:alert(1)' },
      'Its MCP server `issues` has a `url` that is not a web address (`https://…`).',
    ],
    [{ type: 'stdio' }, 'Its MCP server `issues` has no `command` that can be read.'],
    [
      { type: 'ws', url: 'wss://mcp.sprocket.example' },
      'Its MCP server `issues` speaks `ws`, which Consola does not: it takes `http`, `sse` and `stdio`.',
    ],
    [
      { type: 'constructor' },
      'Its MCP server `issues` speaks `constructor`, which Consola does not: it takes `http`, `sse` and `stdio`.',
    ],
    [
      { type: 7 },
      'Its MCP server `issues` speaks `number`, which Consola does not: it takes `http`, `sse` and `stdio`.',
    ],
  ])('is incomplete when it cannot be reached: %j', (given, message) => {
    expect(server(given)).toMatchObject({ transport: 'incomplete', said: [message] });
    expect(server(given)).not.toHaveProperty('url');
  });

  it('takes an address whose start is left to fill', () => {
    expect(server({ url: '${SPROCKET_URL}/mcp' })).toMatchObject({
      transport: 'http',
      url: '${SPROCKET_URL}/mcp',
      needs: ['SPROCKET_URL'],
      said: [],
    });
  });

  it('does not run a command for headers', () => {
    expect(server({ url: 'https://x.example', headersHelper: './x.sh' }).said).toEqual([
      'Its MCP server `issues` asks a command for its headers (`headersHelper`), which Consola does not run.',
    ]);
  });
});

describe('what a person has to fill', () => {
  it('looks in the url, the headers, the command, the arguments and the environment', () => {
    expect(
      server({
        url: 'http://127.0.0.1:${PORT:-27182}/mcp',
        headers: { Authorization: 'Bearer ${SPROCKET_TOKEN}' },
      }).needs,
    ).toEqual(['PORT', 'SPROCKET_TOKEN']);
    expect(
      server({
        command: '${BIN}/review',
        args: ['-e', 'A=${ARG}', '${CLAUDE_PLUGIN_ROOT}'],
        env: { KEY: '${user_config.api_key}', DATA: '${CLAUDE_PLUGIN_DATA}' },
      }).needs,
    ).toEqual(['ARG', 'BIN', 'user_config.api_key']);
  });
});

describe('credentials', () => {
  it('leaves out a header that holds one, without repeating it', () => {
    const { headers, said } = server({
      url: 'https://x.example',
      headers: { Authorization: 'Bearer hunter2', 'X-Region': 'eu' },
    });
    expect(headers).toEqual({ 'X-Region': 'eu' });
    expect(said).toEqual([
      'Its MCP server `issues` writes what looks like a credential into its header `Authorization`, so it was left out: a plugin asks for one with `${NAME}`.',
    ]);
  });

  it.each([
    [
      { url: 'https://amy:hunter2@x.example' },
      'writes what looks like a credential into its `url`, so it was left out.',
    ],
    [
      { command: 'x', args: ['--token=hunter2'] },
      'writes what looks like a credential into its arguments, so it was left out.',
    ],
    [
      { command: 'x --token hunter2' },
      'writes what looks like a credential into its `command`, so it was left out.',
    ],
    [
      { command: 'x', env: { SPROCKET_TOKEN: 'hunter2' } },
      'writes what looks like a credential into its variable `SPROCKET_TOKEN`, so it was left out: a plugin asks for one with `${NAME}`.',
    ],
  ])('takes it out of %j', (given, message) => {
    const plugin = read({ issues: given });
    expect(plugin.problems).toEqual([
      { path: '.mcp.json', message: `Its MCP server \`issues\` ${message}` },
    ]);
    expect(JSON.stringify(plugin)).not.toContain('hunter2');
  });

  // Invisible characters split what is written, and are gone from what is kept.
  it.each([
    [{ url: 'https://x.example/?to​ken=hunter2' }],
    [{ url: 'https://amy:hunter2​@x.example' }],
    [{ url: 'https://x.example/gh​p_a1B2c3D4e5F6g7H8i9J0' }],
    [{ url: 'https://x.example', headers: { 'X-A': 'gh​p_a1B2c3D4e5F6g7H8i9J0' } }],
    [{ url: 'https://x.example', headers: { 'X-A': 'Be­arer hunter2' } }],
    [{ command: 'gh​p_a1B2c3D4e5F6g7H8i9J0' }],
    [{ command: 'x', args: ['gh⁠p_a1B2c3D4e5F6g7H8i9J0'] }],
    [{ command: 'x', args: ['--to​ken', 'hunter2'] }],
    [{ command: 'x', args: ['--token﻿=hunter2'] }],
  ])('checks what it keeps, not what was written: %j', (given) => {
    const { said, ...kept } = server(given);
    expect(JSON.stringify(kept)).not.toMatch(/hunter2|a1B2c3/);
    expect(said).toHaveLength(1);
  });

  it('never repeats one that is written as a name', () => {
    const plugin = read({
      ghp_a1B2c3D4e5F6g7H8i9J0: 7,
      issues: { url: 'https://x.example', headers: { ghp_a1B2c3D4e5F6g7H8i9J0: 7 } },
    });
    expect(JSON.stringify(plugin.problems)).not.toContain('a1B2c3');
  });
});

describe('headers and arguments', () => {
  it.each([
    [{ headers: [] }, 'has `headers` that are not a list of names and values.'],
    [{ headers: { 'a b': 'c' } }, 'has a header that is not one: `a b`.'],
    [{ headers: { a: 7 } }, 'has a header that is not one: `a`.'],
    [{ headers: { a: 'x'.repeat(5000) } }, 'has a header that is not one: `a`.'],
    [{ headers: { 'X-A': '1', 'x-a': '2' } }, 'writes the header `x-a` twice; the first is read.'],
  ])('says what is wrong with %j', (given, message) => {
    const { said } = server({ url: 'https://x.example', ...given });
    expect(said).toEqual([`Its MCP server \`issues\` ${message}`]);
  });

  it('keeps a header on one line', () => {
    expect(server({ url: 'https://x.example', headers: { 'X-A': 'a\r\nX-B: b' } }).headers).toEqual(
      {
        'X-A': 'a X-B: b',
      },
    );
  });

  it('leaves `__proto__` out, and reads `constructor` as a name like any other', () => {
    const plugin = pluginOf(
      reviewKit({
        '.mcp.json':
          '{"issues":{"url":"https://x.example","headers":{"__proto__":"a","constructor":"b"}}}',
      }),
    );
    expect(Object.entries(plugin.mcpServers[0].headers)).toEqual([['constructor', 'b']]);
  });

  it('reads no more than its caps', () => {
    const many = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, i) => [`X-${i}`, 'a']));
    const http = server({ url: 'https://x.example', headers: many(MCP_HEADERS_MAX + 1) });
    expect(Object.keys(http.headers)).toHaveLength(MCP_HEADERS_MAX);
    expect(http.said).toEqual([
      `Its MCP server \`issues\` has more than the ${MCP_HEADERS_MAX} headers Consola reads.`,
    ]);
    const stdio = server({
      command: 'x',
      args: Array(MCP_ARGS_MAX + 1).fill('a'),
      env: many(MCP_ARGS_MAX + 1),
    });
    expect(stdio.args).toHaveLength(MCP_ARGS_MAX);
    expect(stdio.said).toEqual([
      `Its MCP server \`issues\` has more than the ${MCP_ARGS_MAX} arguments Consola reads.`,
      `Its MCP server \`issues\` has more than the ${MCP_ARGS_MAX} variables Consola reads.`,
    ]);
  });

  it.each([
    [{ args: 'a' }, 'has `args` that are not a list.'],
    [{ args: ['a', 7] }, 'has arguments that are not text.'],
  ])('says what is wrong with %j', (given, message) => {
    expect(server({ command: 'x', ...given }).said).toEqual([
      `Its MCP server \`issues\` ${message}`,
    ]);
  });

  it('passes over an environment that is not text', () => {
    expect(server({ command: 'x', env: { A: 1 } }).said).toEqual([]);
    expect(server({ command: 'x', env: [] }).said).toEqual([]);
  });
});

describe('where servers are declared', () => {
  const url = (host: string) => ({ url: `https://${host}.example` });

  it('reads a file with or without its wrapper, and passes over its own keys', () => {
    expect(read({ $schema: 'x', issues: url('a') }).mcpServers).toHaveLength(1);
    expect(read({ mcpServers: { issues: url('a') } }).mcpServers).toHaveLength(1);
  });

  it('adds what the manifest declares, a later server taking an earlier name', () => {
    const plugin = read(
      { a: url('one'), b: url('one') },
      { mcpServers: ['./more.json', { mcpServers: { b: url('three') } }, { d: url('three') }] },
      { 'more.json': JSON.stringify({ mcpServers: { a: url('two'), c: url('two') } }) },
    );
    expect(plugin.mcpServers.map(({ name, url: at }) => [name, at])).toEqual([
      ['a', 'https://two.example'],
      ['b', 'https://three.example'],
      ['c', 'https://two.example'],
      ['d', 'https://three.example'],
    ]);
    expect(plugin.problems).toEqual([]);
  });

  it('reads a file once however often it is named', () => {
    const plugin = read(
      { a: 7 },
      { mcpServers: ['./.mcp.json', '.mcp.json', './x.json', 'x.json'] },
      { 'x.json': '{"b":7}' },
    );
    expect(plugin.problems).toEqual([
      { path: '.mcp.json', message: 'Its MCP server `a` is not an object (`{ … }`).' },
      { path: 'x.json', message: 'Its MCP server `b` is not an object (`{ … }`).' },
    ]);
  });

  it.each([
    ['./gone.json', '`mcpServers` names `./gone.json`, which the plugin does not hold.'],
    [
      '../x.json',
      '`mcpServers` names `../x.json`, which is not a path inside this folder: no `..`, no `\\`, and not absolute.',
    ],
    ['./skills', '`mcpServers` names `./skills`, which is a folder, not a file.'],
    [
      './server.mcpb',
      '`mcpServers` names a packaged server (`.mcpb`), which Consola does not open.',
    ],
    [
      'https://x.example/server.dxt',
      '`mcpServers` names a packaged server (`.mcpb`), which Consola does not open.',
    ],
    [7, '`mcpServers` holds something that is not a path.'],
  ])('says why %j is not read', (mcpServers, message) => {
    const plugin = pluginOf(reviewKit({ 'skills/a/SKILL.md': 'Review.' }, { mcpServers }));
    expect(plugin.problems).toEqual([{ path: PLUGIN_MANIFEST_PATH, message }]);
  });

  it.each([
    ['{', 'It is not valid JSON (line 1).'],
    ['[]', 'It holds no JSON object (`{ … }`).'],
    [null, 'It is not text.'],
  ])('says why a file is not read: %s', (content, message) => {
    const plugin = pluginOf(reviewKit({ '.mcp.json': content }));
    expect(plugin.problems).toEqual([{ path: '.mcp.json', message }]);
  });

  it('refuses a name that is none', () => {
    expect(
      read({ constructor: url('a'), ' ': url('a'), ['x'.repeat(200)]: url('a') }).problems.map(
        (p) => p.message,
      ),
    ).toEqual([
      'It names an MCP server `constructor`, which is not a name.',
      'It names an MCP server ``, which is not a name.',
      `It names an MCP server \`${'x'.repeat(79)}…\`, which is not a name.`,
    ]);
  });

  it('reads no more servers and no more files than its caps', () => {
    const many = Object.fromEntries(
      Array.from({ length: MCP_SERVERS_MAX + 5 }, (_, i) => [`s${i}`, url('a')]),
    );
    const plugin = read(many, { mcpServers: Array.from({ length: PATHS_MAX + 1 }, () => ({})) });
    expect(plugin.mcpServers).toHaveLength(MCP_SERVERS_MAX);
    expect(plugin.problems).toEqual([
      {
        path: PLUGIN_MANIFEST_PATH,
        message: `\`mcpServers\` names more than the ${PATHS_MAX} files Consola reads.`,
      },
      { path: '', message: `It names more than the ${MCP_SERVERS_MAX} MCP servers Consola reads.` },
    ]);
  });
});
