import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAntigravityModels, probeAntigravityCapabilities } from './antigravityCapabilities';

const binaryPath = path.resolve('tests/fixtures/antigravity.cjs');

describe('parseAntigravityModels', () => {
  it('parses tab-separated and column-aligned models, stripping CR spinners and duplicates', () => {
    const stdout = [
      '\rLoading models...\rgemini-4-neon-high\tGemini 4 Neon (High)',
      'gemini-4-neon-xhigh   Gemini 4 Neon (XHigh)',
      'gemini-4-neon-high\tDuplicate Ignored',
      '',
      'single-token-noise',
    ].join('\n');

    expect(parseAntigravityModels(stdout)).toEqual([
      {
        value: 'gemini-4-neon-high',
        resolvedModel: 'gemini-4-neon-high',
        displayName: 'Gemini 4 Neon (High)',
        description: '',
      },
      {
        value: 'gemini-4-neon-xhigh',
        resolvedModel: 'gemini-4-neon-xhigh',
        displayName: 'Gemini 4 Neon (XHigh)',
        description: '',
      },
    ]);
  });

  it('throws on empty or unrecognised output instead of inventing an empty list', () => {
    expect(() => parseAntigravityModels('')).toThrow(/Invalid model response/);
    expect(() => parseAntigravityModels('not-a-model-line\n')).toThrow(/Invalid model response/);
  });
});

describe('probeAntigravityCapabilities', () => {
  it('collects the models from the CLI, and nothing else', async () => {
    const capabilities = await probeAntigravityCapabilities(binaryPath, os.tmpdir(), {
      PATH: process.env.PATH,
    });

    expect(capabilities.models.map((model) => model.value)).toEqual([
      'gemini-4-neon-high',
      'gemini-4-neon-xhigh',
      'gemini-3.8-flash-high',
      'gemini-pro-orchestrator-neon',
    ]);
    // No slash commands, skills or agents: no view of Consola's lists them.
    expect(Object.keys(capabilities)).toEqual(['models']);
  });

  it.each([
    ['logged-out', /Not signed in/],
    ['malformed', /Invalid model response/],
    ['exit', /Could not load Antigravity models/],
    ['hang', /Could not load Antigravity models/],
  ])('handles %s probe failures cleanly', async (mode, pattern) => {
    await expect(
      probeAntigravityCapabilities(
        binaryPath,
        os.tmpdir(),
        { PATH: process.env.PATH, CONSOLA_AGY_FIXTURE_MODE: mode },
        300,
      ),
    ).rejects.toThrow(pattern);
  });

  it('reports when the binary does not exist', async () => {
    await expect(
      probeAntigravityCapabilities(
        path.join(os.tmpdir(), 'definitely-missing-agy-binary'),
        os.tmpdir(),
        { PATH: process.env.PATH },
      ),
    ).rejects.toThrow(/Not found/);
  });
});
