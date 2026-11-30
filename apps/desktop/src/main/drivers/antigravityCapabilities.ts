import { execFile } from 'node:child_process';
import type { HarnessCapabilities, HarnessModel } from '../../shared/types';

/**
 * Asking `agy` what models it offers: `agy models`, from the home directory,
 * with no model turn and no persisted conversation, prints tab-separated
 * `<slug>\t<displayName>` lines. Its slash commands, skills and agents are not
 * asked: no view of Consola's lists them.
 *
 * Parsing is strict: an unrecognised model response throws rather than
 * returning an empty list that would look like "no models available".
 */

const PROBE_TIMEOUT_MS = 15_000;
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code?: string;
}

function runCommand(
  binary: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      binary,
      args,
      { cwd, env, timeout: timeoutMs, maxBuffer: MAX_BUFFER_BYTES },
      (error, stdout, stderr) => {
        resolve({
          ok: !error,
          stdout,
          stderr,
          code: error ? String((error as NodeJS.ErrnoException).code ?? '') : undefined,
        });
      },
    );
  });
}

/**
 * Parse `agy models` output (`<slug>\t<displayName>` or column-aligned spaces).
 * Throws when no recognised models are present, rather than inventing an empty list.
 */
export function parseAntigravityModels(stdout: string): HarnessModel[] {
  const models: HarnessModel[] = [];
  const seen = new Set<string>();

  for (const rawLine of stdout.split('\n')) {
    // Strip any carriage-return spinner prefix left on a line.
    const segment = rawLine.split('\r').pop()?.trim() ?? '';
    if (!segment) continue;

    let value: string;
    let displayName: string;
    const tab = segment.indexOf('\t');
    if (tab !== -1) {
      value = segment.slice(0, tab).trim();
      displayName = segment.slice(tab + 1).trim();
    } else {
      const match = /^(\S+)\s{2,}(.+)$/.exec(segment);
      if (!match) continue;
      value = match[1].trim();
      displayName = match[2].trim();
    }

    if (!value || !displayName || /\s/.test(value) || seen.has(value)) continue;
    seen.add(value);
    models.push({
      value,
      resolvedModel: value,
      displayName,
      description: '',
    });
  }

  if (models.length === 0) {
    throw new Error(
      'Invalid model response from Antigravity. Check the CLI version and try again.',
    );
  }
  return models;
}

export async function probeAntigravityCapabilities(
  binary: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<HarnessCapabilities> {
  const modelsRes = await runCommand(binary, ['models'], cwd, env, timeoutMs);

  if (!modelsRes.ok) {
    if (modelsRes.code === 'ENOENT') {
      throw new Error('Not found — `agy` is not installed or not on PATH.');
    }
    if (/sign in|authentication required/i.test(modelsRes.stderr + modelsRes.stdout)) {
      throw new Error('Not signed in — run `agy` in a terminal to authenticate.');
    }
    throw new Error('Could not load Antigravity models. Check the binary path and sign-in status.');
  }

  return { models: parseAntigravityModels(modelsRes.stdout) };
}
