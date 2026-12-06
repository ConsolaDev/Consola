// @effect-diagnostics nodeBuiltinImport:off - It reads what a local sandbox wrote on this machine.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { SESSION_TEMPLATE } from '@consola/runner-protocol';
import { GIT_TOKEN_FILE, RUNNER_SECRET_VARIABLES } from '../core/runnerDecisions.ts';
import { LOCAL_SANDBOX_ENV_FILE, LocalProvider } from './localProvider.ts';

/** The runner's own variables, as its process holds them: none may reach a sandbox. */
const RUNNER_VARIABLES: Record<string, string> = {
  CONSOLA_RUNNER_SECRET: 'runner-secret-sprocket-0123456789abcdef',
  CONSOLA_RUNNER_REPOSITORIES: 'sprocket/catalog-portal',
  GIT_TOKEN: 'ghp_sprocketRunnerToken0123456789',
  ANTHROPIC_API_KEY: 'sk-ant-sprocket-runner-0123456789',
  OPENAI_API_KEY: 'sk-openai-sprocket-runner-0123456789',
};

/** A sandbox's own variables, as `sandboxEnvFor` gives a claude session. */
const SANDBOX_VARIABLES: Record<string, string> = {
  CONSOLA_SESSION_ID: 'session-sprocket-local-1',
  CONSOLA_HARNESS: 'claude',
  GIT_TOKEN: 'ghp_sprocketSandboxToken0123456789',
  ANTHROPIC_API_KEY: 'sk-ant-sprocket-sandbox-0123456789',
};

const parseEnv = (printed: string): Record<string, string> =>
  Object.fromEntries(
    printed
      .split('\n')
      .filter((row) => row.includes('='))
      .map((row) => [row.slice(0, row.indexOf('=')), row.slice(row.indexOf('=') + 1)]),
  );

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('LocalProvider', () => {
  it("runs a sandbox's commands with its own variables over the machine's PATH and home, and none of the runner's", async () => {
    for (const [name, value] of Object.entries(RUNNER_VARIABLES)) vi.stubEnv(name, value);
    const provider = new LocalProvider();
    const sandbox = await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
    let printed = '';
    const command = await sandbox.start({
      argv: ['printenv'],
      onStdout: (chunk) => {
        printed += chunk;
      },
    });
    expect(await command.wait()).toBe(0);
    await sandbox.stop();

    const env = parseEnv(printed);
    expect(env).toMatchObject(SANDBOX_VARIABLES);
    expect(env.PATH).toBe(process.env.PATH);
    expect(env.HOME).toBe(process.env.HOME);
    for (const name of [...RUNNER_SECRET_VARIABLES, 'CONSOLA_RUNNER_REPOSITORIES']) {
      expect(env[name], name).toBe(SANDBOX_VARIABLES[name]);
    }
    for (const value of Object.values(RUNNER_VARIABLES)) expect(printed).not.toContain(value);
  });

  it('moves a file within the sandbox with mv -f, as the shell of a sandbox would, and runs nothing else but the template', async () => {
    const provider = new LocalProvider();
    const sandbox = await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
    const run = async (argv: readonly string[]) => {
      let stderr = '';
      const command = await sandbox.start({
        argv: [...argv],
        onStderr: (chunk) => {
          stderr += chunk;
        },
      });
      return { exitCode: await command.wait(), stderr };
    };
    const next = `${GIT_TOKEN_FILE}.next`;
    await sandbox.writeFile(next, new TextEncoder().encode('ghs_sprocketOld0123\n'));
    expect(await run(['mv', '-f', next, GIT_TOKEN_FILE])).toEqual({ exitCode: 0, stderr: '' });
    // Moved over a file that is there, as a fresh token replaces the last.
    await sandbox.writeFile(next, new TextEncoder().encode('ghs_sprocketFresh0123\n'));
    expect((await run(['mv', '-f', next, GIT_TOKEN_FILE])).exitCode).toBe(0);
    expect(new TextDecoder().decode(await sandbox.readFile(GIT_TOKEN_FILE))).toBe(
      'ghs_sprocketFresh0123\n',
    );
    await expect(sandbox.readFile(next)).rejects.toThrow(/no file/);
    // Nothing to move: mv's own failure.
    expect((await run(['mv', '-f', next, GIT_TOKEN_FILE])).exitCode).toBe(1);
    // Any other command, mv without -f included, is not on the template.
    expect((await run(['mv', next, GIT_TOKEN_FILE])).exitCode).toBe(127);
    expect((await run(['cat', GIT_TOKEN_FILE])).exitCode).toBe(127);
    await sandbox.stop();
  });

  it('writes no variable of a sandbox into its folder unless a test asks', async () => {
    const provider = new LocalProvider();
    await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
    const folder = provider.sandboxes[0]?.folder ?? '';
    expect(existsSync(folder)).toBe(true);
    expect(existsSync(join(folder, LOCAL_SANDBOX_ENV_FILE))).toBe(false);
    await provider.stop('local-1');
  });

  it("writes the variables a sandbox was made with into its folder when a test asks, for this user alone, and none of the runner's", async () => {
    for (const [name, value] of Object.entries(RUNNER_VARIABLES)) vi.stubEnv(name, value);
    const provider = new LocalProvider({ recordEnvForTests: true });
    await provider.create({ template: SESSION_TEMPLATE, env: SANDBOX_VARIABLES });
    const folder = provider.sandboxes[0]?.folder ?? '';
    const file = join(folder, LOCAL_SANDBOX_ENV_FILE);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(SANDBOX_VARIABLES);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await provider.stop('local-1');
    // Gone with the sandbox.
    expect(existsSync(file)).toBe(false);
  });
});
