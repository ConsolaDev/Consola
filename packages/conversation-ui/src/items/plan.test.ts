import { describe, expect, it } from 'vite-plus/test';

import { readPlan } from './plan.ts';

describe("a plan's title", () => {
  it('is its first heading, taken from the top of the plan', () => {
    expect(readPlan('# Use the test clock #\n\n1. One\n')).toEqual({
      title: 'Use the test clock',
      body: '1. One',
    });
  });

  it('stays in the plan when the plan opens with something else', () => {
    const plan = 'First, some words.\n\n## Steps\n\n1. One';
    expect(readPlan(plan)).toEqual({ title: 'Steps', body: plan });
  });

  it('is never a line of code', () => {
    const plan = '```bash\n# not a heading\n````x\n~~~\n```\n\n## Real\n';
    expect(readPlan(plan).title).toBe('Real');
    expect(readPlan('```bash\n# not a heading\n').title).toBeNull();
    expect(readPlan('#tag is no heading').title).toBeNull();
  });
});

describe('a hostile plan', () => {
  it('is read in bounded time', () => {
    for (const unit of [' #', '# ', ' ', '#', '\t#', '```', '~']) {
      const line = `# a${unit.repeat(100_000)}b`;
      const startedAt = performance.now();
      readPlan(`${line}\n${line.slice(2)}\n${line.slice(2, 390)}`);
      expect(performance.now() - startedAt, JSON.stringify(unit)).toBeLessThan(1000);
    }
  });

  it('has no heading of a very long line, and closes one only by marks apart from its words', () => {
    expect(readPlan(`# ${'a'.repeat(500)}`).title).toBeNull();
    expect(readPlan('# Learn C#').title).toBe('Learn C#');
    expect(readPlan('# Title ###   ').title).toBe('Title');
    expect(readPlan('# ###').title).toBeNull();
  });
});
