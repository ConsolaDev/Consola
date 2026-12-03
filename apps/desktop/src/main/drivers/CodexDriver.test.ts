import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { getDriver } from './index';
import { getDriverDescriptor } from '../../shared/constants';
import { CodexDriver } from './CodexDriver';
import { createCodexThread } from './codexAppServer';
import { listCodexModels, codexModelConfigArgs } from './codexModels';

vi.mock('../LoginEnvironment', () => ({ getLoginEnv: () => ({ PATH: process.env.PATH }) }));

const binaryPath = path.resolve('tests/fixtures/codex.cjs');
const sessionId = '11111111-1111-4111-8111-111111111111';
let configDir: string;
beforeEach(() => {
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'consola-codex-test-'));
});
afterEach(() => {
  fs.rmSync(configDir, { recursive: true, force: true });
});
const driver = () => getDriver('codex');
const config = () => ({ binaryPath, configDir, extraArgs: [] as string[] });
const launch = (resume = false) => ({ sessionId, resume, cwd: configDir });

describe('Codex harness', () => {
  it('reads the first real prompt from the rollout, skipping AGENTS.md and injected context', async () => {
    const codex = new CodexDriver();
    const [, threadId] = await codex.buildSessionArgs(config(), launch());
    const directory = path.join(configDir, 'sessions', '2026', '09', '10');
    fs.mkdirSync(directory, { recursive: true });
    const rollout = path.join(directory, `rollout-date-${threadId}.jsonl`);
    fs.writeFileSync(
      rollout,
      [
        {
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_text', text: '# AGENTS.md instructions for project' },
              { type: 'input_text', text: '<environment_context>context</environment_context>' },
            ],
          },
        },
        {
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'input_text', text: 'Not the prompt' }],
          },
        },
        {
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [
              { type: 'input_image', image_url: 'unused' },
              { type: 'input_text', text: 'Fix the parser' },
            ],
          },
        },
      ]
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n{"partial":',
    );
    expect(await codex.readFirstPrompt(config(), sessionId)).toBe('Fix the parser');
  });

  it('reads a tab’s conversation from its thread’s rollout, and nothing for a tab with no thread', async () => {
    const codex = new CodexDriver();
    expect(await codex.readConversation(config(), sessionId)).toBeNull();
    const [, threadId] = await codex.buildSessionArgs(config(), launch());
    expect(await codex.readConversation(config(), sessionId)).toBeNull();

    const directory = path.join(configDir, 'sessions', '2026', '11', '12');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
      path.join(directory, `rollout-date-${threadId}.jsonl`),
      [
        {
          timestamp: '2026-11-12T10:00:00Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'Rename the flag' }],
          },
        },
        {
          timestamp: '2026-11-12T10:00:01Z',
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'Renamed.' }],
          },
        },
      ]
        .map((record) => JSON.stringify(record))
        .join('\n') + '\n',
    );

    expect(await codex.readConversation(config(), sessionId)).toEqual({
      truncated: false,
      entries: [
        { kind: 'prompt', text: 'Rename the flag', at: '2026-11-12T10:00:00Z' },
        { kind: 'text', text: 'Renamed.', at: '2026-11-12T10:00:01Z' },
      ],
    });
    expect(await codex.readConversation(config(), '../invalid')).toBeNull();
  });

  it('retries missing transcripts and follows conversation switches into archived rollouts', async () => {
    const codex = new CodexDriver();
    await codex.buildSessionArgs(config(), launch());
    expect(await codex.readFirstPrompt(config(), sessionId)).toBeNull();
    const next = '33333333-3333-4333-8333-333333333333';
    codex.createOutputObserver(config(), sessionId)(`\x1b]0;${next.slice(0, 29)}...\x07`);
    expect(await codex.readFirstPrompt(config(), sessionId)).toBeNull();
    const directory = path.join(configDir, 'archived_sessions');
    fs.mkdirSync(directory);
    fs.writeFileSync(
      path.join(directory, `rollout-date-${next}.jsonl`),
      JSON.stringify({
        type: 'event_msg',
        payload: { type: 'user_message', message: 'Investigate ' + 'a'.repeat(100) },
      }) + '\n',
    );
    expect(await codex.readFirstPrompt(config(), sessionId)).toBe('Investigate ' + 'a'.repeat(100));
    expect(await codex.readFirstPrompt(config(), '../invalid')).toBeNull();
    expect(
      await codex.readFirstPrompt(
        { ...config(), configDir: path.join(configDir, 'other-profile') },
        sessionId,
      ),
    ).toBeNull();
  });

  it('is available in settings and routes to its own driver', () => {
    expect(getDriverDescriptor('codex')).toMatchObject({
      id: 'codex',
      available: true,
      configDirEnvVar: 'CODEX_HOME',
    });
    expect(driver().id).toBe('codex');
  });

  it('preserves the ambient profile unless an explicit one is selected', () => {
    const env = { PATH: '/bin', CODEX_HOME: '/ambient' };
    expect(driver().composeEnv({ extraArgs: [] }, env)).toEqual(env);
    expect(driver().composeEnv(config(), env).CODEX_HOME).toBe(configDir);
    expect(env.CODEX_HOME).toBe('/ambient');
  });

  it('checks the configured binary and login without starting a turn', async () => {
    expect(await driver().probeHealth(config())).toMatchObject({
      available: true,
      version: '0.114.0',
      resolvedBinary: binaryPath,
      account: { displayName: 'ChatGPT' },
    });
  });

  it('reports a missing pinned binary without falling back to another installation', async () => {
    const missing = path.join(configDir, 'missing');
    expect(await driver().probeHealth({ ...config(), binaryPath: missing })).toMatchObject({
      available: false,
      resolvedBinary: missing,
      error: expect.stringContaining('Not executable'),
    });
  });

  it('persists a native conversation ID and resumes exactly that conversation after a driver reload', async () => {
    const first = await driver().buildSessionArgs(config(), launch());
    expect(first[0]).toBe('resume');
    expect(first[1]).not.toBe(sessionId);
    expect(fs.existsSync(path.join(configDir, first[1] + '.json'))).toBe(true);
    expect(await new CodexDriver().buildSessionArgs(config(), launch(true))).toEqual(first);
    // Even a stale hasStarted=false cannot replace an already-created thread.
    expect(await driver().buildSessionArgs(config(), launch())).toEqual(first);
  });

  it('keeps concurrent tabs in the same profile on distinct conversations', async () => {
    const [a, b] = await Promise.all([
      driver().buildSessionArgs(config(), launch()),
      driver().buildSessionArgs(config(), {
        ...launch(),
        sessionId: '22222222-2222-4222-8222-222222222222',
      }),
    ]);
    expect(a[1]).not.toBe(b[1]);
    expect(fs.existsSync(path.join(configDir, a[1] + '.json'))).toBe(true);
    expect(fs.existsSync(path.join(configDir, b[1] + '.json'))).toBe(true);
  });

  it('coalesces simultaneous preparation of the same session', async () => {
    const [a, b] = await Promise.all([
      driver().buildSessionArgs(config(), launch()),
      driver().buildSessionArgs(config(), launch()),
    ]);
    expect(a).toEqual(b);
    expect(fs.readdirSync(configDir).filter((file) => file.endsWith('.json'))).toHaveLength(1);
  });

  it('reports signed-out profiles without inventing an account', async () => {
    fs.writeFileSync(path.join(configDir, 'logged-out'), '');
    expect(await driver().probeHealth(config())).toMatchObject({
      available: true,
      account: undefined,
    });
  });

  it('does not expose API key fragments from login status', async () => {
    fs.writeFileSync(path.join(configDir, 'api-key'), '');
    const result = await driver().probeHealth(config());
    expect(result.account?.displayName).toBe('API key');
    expect(JSON.stringify(result)).not.toContain('fixture-private-key-fragment');
  });

  it('refuses corrupt session mappings instead of silently starting over', async () => {
    await driver().buildSessionArgs(config(), launch());
    const mapping = path.join(configDir, 'consola', 'sessions', sessionId + '.json');
    fs.writeFileSync(mapping, 'broken JSON');
    await expect(driver().buildSessionArgs(config(), launch(true))).rejects.toThrow(
      'Could not read',
    );
  });

  it('passes model, extra arguments and a literal initial prompt to the interactive CLI', async () => {
    const args = await driver().buildSessionArgs(
      { ...config(), extraArgs: ['--sandbox', 'read-only'] },
      {
        ...launch(),
        model: 'chosen-model',
        initialPrompt: '-Explain this\nwith examples',
      },
    );
    expect(args.slice(2)).toEqual([
      '--model',
      'chosen-model',
      '--sandbox',
      'read-only',
      '--no-alt-screen',
      '-c',
      'tui.terminal_title=["thread-id"]',
      '--',
      '-Explain this\nwith examples',
    ]);
  });

  it('preserves scrollback on new and resumed sessions without duplicating an explicit flag', async () => {
    for (const resume of [false, true]) {
      for (const extraArgs of [[], ['--no-alt-screen']]) {
        const args = await driver().buildSessionArgs({ ...config(), extraArgs }, launch(resume));
        expect(args.filter((arg) => arg === '--no-alt-screen')).toHaveLength(1);
      }
    }
  });

  it('resumes the active thread after an in-terminal switch and app restart', async () => {
    const first = await driver().buildSessionArgs(config(), launch());
    const observe = driver().createOutputObserver!(config(), sessionId);
    const next = '33333333-3333-4333-8333-333333333333';
    // Initial title, then a /new title split at arbitrary byte boundaries.
    observe(`\x1b]0;${first[1]}\x07`);
    for (const byte of `\x1b]0;${next}\x07`) observe(byte);
    expect((await new CodexDriver().buildSessionArgs(config(), launch(true)))[1]).toBe(next);
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(configDir, 'consola', 'sessions', sessionId + '.json.bak'),
          'utf8',
        ),
      ).threadId,
    ).toBe(first[1]);
  });

  it('ignores transcript IDs, other OSCs, empty titles and malformed titles', async () => {
    const first = await driver().buildSessionArgs(config(), launch());
    const observe = driver().createOutputObserver!(config(), sessionId);
    const other = '33333333-3333-4333-8333-333333333333';
    observe(
      `To continue, run codex resume ${other}\r\n\x1b]0;\x07\x1b]0;Project ${other}\x07\x1b]7;${other}\x07`,
    );
    observe('\x1b]0;' + 'x'.repeat(2048));
    expect((await new CodexDriver().buildSessionArgs(config(), launch(true)))[1]).toBe(first[1]);
    observe(`\x1b]2;${other}\x1b`);
    observe('\\');
    expect((await new CodexDriver().buildSessionArgs(config(), launch(true)))[1]).toBe(other);
  });

  it('keeps output observers isolated between tabs in the same folder', async () => {
    const secondId = '22222222-2222-4222-8222-222222222222';
    await driver().buildSessionArgs(config(), launch());
    const second = await driver().buildSessionArgs(config(), { ...launch(), sessionId: secondId });
    const observe = driver().createOutputObserver!(config(), sessionId);
    observe('\x1b]0;33333333-3333-4333-8333-333333333333\x07');
    expect(
      (
        await new CodexDriver().buildSessionArgs(config(), { ...launch(true), sessionId: secondId })
      )[1],
    ).toBe(second[1]);
  });

  it('persists shortened titles before the lazy rollout exists and resolves them on restart', async () => {
    await driver().buildSessionArgs(config(), launch());
    const next = '33333333-3333-4333-8333-333333333333';
    driver().createOutputObserver!(config(), sessionId)(`\x1b]0;${next.slice(0, 29)}...\x07`);
    await expect(new CodexDriver().buildSessionArgs(config(), launch(true))).rejects.toThrow(
      'uniquely locate',
    );
    const directory = path.join(configDir, 'sessions', '2026', '09', '10');
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, `rollout-date-${next}.jsonl`), '');
    expect((await new CodexDriver().buildSessionArgs(config(), launch(true)))[1]).toBe(next);
  });

  it('refuses ambiguous shortened IDs instead of choosing another conversation', async () => {
    await driver().buildSessionArgs(config(), launch());
    const directory = path.join(configDir, 'sessions');
    fs.mkdirSync(directory);
    for (const id of [
      '33333333-3333-4333-8333-333333333333',
      '33333333-3333-4333-8333-333334444444',
    ]) {
      fs.writeFileSync(path.join(directory, `rollout-date-${id}.jsonl`), '');
    }
    driver().createOutputObserver!(
      config(),
      sessionId,
    )('\x1b]0;33333333-3333-4333-8333-33333...\x07');
    await expect(new CodexDriver().buildSessionArgs(config(), launch(true))).rejects.toThrow(
      'uniquely locate',
    );
  });

  it('translates conductor stdio MCP configuration into Codex TOML overrides', async () => {
    const mcpConfigPath = path.join(configDir, 'mcp.json');
    fs.writeFileSync(
      mcpConfigPath,
      JSON.stringify({
        mcpServers: {
          consola: {
            type: 'stdio',
            command: '/path with spaces/electron',
            args: ['/shim.cjs'],
            env: { ELECTRON_RUN_AS_NODE: '1', CONSOLA_CONDUCTOR_TOKEN: 'test-token' },
          },
        },
      }),
    );
    const args = await driver().buildSessionArgs(config(), { ...launch(), mcpConfigPath });
    expect(args).toContain('-c');
    expect(args.join(' ')).toContain('mcp_servers.consola=');
    expect(args.join(' ')).toContain('"/path with spaces/electron"');
    expect(args.join(' ')).toContain('"CONSOLA_CONDUCTOR_TOKEN" = "test-token"');
  });
});

describe('which drivers run agent steps', () => {
  it("Codex says why it runs none yet, in the spec's words; Antigravity and Claude have no such sentence", () => {
    expect(new CodexDriver().agentRefusal).toBe(
      'Steps on Codex arrive later; they need a Codex harness with a home of its own.',
    );
    expect(getDriver('antigravity').agentRefusal).toBeUndefined();
    expect(getDriver('claude').agentRefusal).toBeUndefined();
  });
});

describe('Codex preparation failures', () => {
  it.each([
    ['invalid', 'Invalid response'],
    ['reject', 'could not prepare'],
    ['exit', 'exited before'],
    ['hang', 'timeout'],
  ])('rejects %s responses without leaving the caller waiting', async (mode, message) => {
    await expect(
      createCodexThread(
        binaryPath,
        configDir,
        {
          PATH: process.env.PATH,
          CODEX_HOME: configDir,
          CONSOLA_CODEX_FIXTURE_MODE: mode,
        },
        'Test',
        1000,
      ),
    ).rejects.toThrow(message);
  });
});

describe('Codex model discovery', () => {
  it('enables discovery, reads every page, excludes hidden models, and creates no conversation', async () => {
    expect(getDriverDescriptor('codex').supportsCapabilities).toBe(true);
    const capabilities = await driver().probeCapabilities!(config());
    expect(capabilities.models.map((model) => model.value)).toEqual([
      'fixture-model-a',
      'fixture-model-b',
    ]);
    expect(capabilities.models[0]).toMatchObject({
      supportsEffort: true,
      supportedEffortLevels: ['high'],
    });
    expect(fs.readdirSync(configDir)).toEqual([]);
  });

  it('forwards provider config flags without forwarding interactive-only flags', () => {
    expect(
      codexModelConfigArgs([
        '--sandbox',
        'read-only',
        '-c',
        'model_provider="custom"',
        '--config=model="example"',
        '--enable',
        'feature',
        '--model',
        'other',
      ]),
    ).toEqual(['-c', 'model_provider="custom"', '--config=model="example"', '--enable', 'feature']);
  });

  it.each([
    ['invalid', 'Invalid model response'],
    ['reject', 'could not list models'],
    ['exit', 'exited before'],
    ['hang', 'timed out'],
  ])('handles %s discovery failures without exposing raw diagnostics', async (mode, message) => {
    const result = listCodexModels(
      binaryPath,
      configDir,
      {
        PATH: process.env.PATH,
        CODEX_HOME: configDir,
        CONSOLA_CODEX_FIXTURE_MODE: mode,
      },
      [],
      1000,
    );
    await expect(result).rejects.toThrow(message);
    await expect(result).rejects.not.toThrow('fixture-private-key-fragment');
  });

  it.each(['malformed', 'cycle'])(
    'rejects %s model pages instead of showing a misleading list',
    async (mode) => {
      await expect(
        listCodexModels(binaryPath, configDir, {
          PATH: process.env.PATH,
          CODEX_HOME: configDir,
          CONSOLA_CODEX_MODELS_FIXTURE: mode,
        }),
      ).rejects.toThrow('Invalid model response');
    },
  );
});

describe('Codex harness without attention hooks', () => {
  it('offers no hook capability and launches the same with or without a hook URL', async () => {
    const codex = new CodexDriver();
    expect(getDriver('codex').attentionHooks).toBeUndefined();
    const plain = await codex.buildSessionArgs(config(), launch());
    const offered = await codex.buildSessionArgs(config(), {
      ...launch(),
      attentionUrl: 'http://127.0.0.1:1/attention/x',
    });
    expect(offered).toEqual(plain);
    expect(offered.join(' ')).not.toContain('--settings');
  });
});

describe("Codex's profile folder (slice 3-B Task 17, Call 21)", () => {
  it('is what the harness pins, else the login environment’s CODEX_HOME, else ~/.codex', () => {
    const codex = new CodexDriver();
    expect(
      codex.profileDir({ configDir: '/h/.codex-work', extraArgs: [] }, { CODEX_HOME: '/h/x' }),
    ).toBe('/h/.codex-work');
    expect(codex.profileDir({ extraArgs: [] }, { CODEX_HOME: '/h/.codex-ambient' })).toBe(
      '/h/.codex-ambient',
    );
    expect(codex.profileDir({ extraArgs: [] }, {})).toBe(path.join(os.homedir(), '.codex'));
  });
});

describe("Codex's own sign-in", () => {
  it("is `codex login` of the harness's binary", () => {
    expect(
      new CodexDriver().signInCommand({ binaryPath: '/opt/sprocket/bin/codex', extraArgs: ['-c'] }),
    ).toEqual({ binary: '/opt/sprocket/bin/codex', args: ['login'] });
  });
});
