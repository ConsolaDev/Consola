import { describe, expect, it } from 'vitest';
import { checkFactory } from './factoryCheck';
import {
  factoryYmlFixOf,
  factoryYmlFor,
  identityOf,
  templateFactoryYml,
  withRenameCarried,
} from './factoryYml';

const catalog = { name: 'Catalog reviews', alias: 'catalog-reviews' };

/** A template's `factory.yml`, naming the template, as the API's templates write theirs. */
const TEMPLATE = `version: 2
name: Code review team
alias: code-review-team
repos: []
defaults:
  harness: claude
  model: claude-sonnet-5-5
`;

/** What the page's check says of a factory whose only file is this `factory.yml`. */
const problemsOf = (text: string) => checkFactory([{ path: 'factory.yml', content: text }]);

describe('factoryYmlFor', () => {
  it('names the factory in the current version, with no repositories yet, and passes the check', () => {
    const text = factoryYmlFor(catalog);
    expect(text).toMatch(/^version: 2$/m);
    expect(text).toMatch(/^name: Catalog reviews$/m);
    expect(text).toMatch(/^alias: catalog-reviews$/m);
    expect(text).toMatch(/^repos: \[\]$/m);
    expect(problemsOf(text)).toEqual([]);
  });
});

describe('templateFactoryYml', () => {
  it('keeps the factory’s name, alias, repositories and comments, and takes the template’s defaults', () => {
    const own = [
      '# Ours.',
      'version: 2',
      'name: Catalog reviews',
      'alias: catalog-reviews',
      'repos: [sprocket/catalog-portal] # the one we work in',
      '',
    ].join('\n');
    expect(templateFactoryYml(own, TEMPLATE, catalog)).toBe(
      `${own}defaults:\n  harness: claude\n  model: claude-sonnet-5-5\n`,
    );
  });

  it('keeps the defaults the factory sets', () => {
    const own = `${factoryYmlFor(catalog)}defaults:\n  harness: claude\n  model: claude-opus-5-5\n`;
    expect(templateFactoryYml(own, TEMPLATE, catalog)).toBe(own);
  });

  it('never gives a factory that names its harness the template’s model, which is another harness’s', () => {
    const own = `${factoryYmlFor(catalog)}defaults:\n  harness: codex\n`;
    expect(templateFactoryYml(own, TEMPLATE, catalog)).toBe(own);
    expect(problemsOf(own)).toEqual([]);
  });

  it('changes nothing for a template with no defaults', () => {
    const own = factoryYmlFor(catalog);
    expect(templateFactoryYml(own, factoryYmlFor({ name: 'T', alias: 't' }), catalog)).toBe(own);
  });

  it('writes a factory with none its own, from its name and alias, never the template’s', () => {
    const made = templateFactoryYml(undefined, TEMPLATE, catalog);
    expect(made.startsWith(factoryYmlFor(catalog))).toBe(true);
    expect(made).not.toContain('Code review team');
    expect(made).toMatch(/^defaults:\n {2}harness: claude\n {2}model: claude-sonnet-5-5$/m);
    expect(problemsOf(made)).toEqual([]);
  });

  it('moves a version 1 file to the current version, its repositories kept', () => {
    const old = '# The repositories.\nversion: 1\nrepos: [sprocket/catalog-portal]\n';
    expect(problemsOf(old)).not.toEqual([]);
    const moved = templateFactoryYml(old, TEMPLATE, catalog);
    expect(moved).toContain('# The repositories.');
    expect(moved).toMatch(/^repos: \[sprocket\/catalog-portal\]$/m);
    expect(moved).toMatch(/^name: Catalog reviews$/m);
    expect(problemsOf(moved)).toEqual([]);
  });

  it('leaves a file it cannot read as the person wrote it', () => {
    const broken = 'version: 2\nname: [unclosed\n';
    expect(templateFactoryYml(broken, TEMPLATE, catalog)).toBe(broken);
  });
});

describe('withRenameCarried', () => {
  const base = factoryYmlFor(catalog);
  const renamed = base
    .replace('name: Catalog reviews', 'name: Storefront reviews')
    .replace('alias: catalog-reviews', 'alias: storefront');

  it('carries a rename saved since into the person’s own edits of factory.yml', () => {
    const mine = base.replace('repos: []', 'repos: [sprocket/catalog-portal]');
    expect(withRenameCarried(mine, base, renamed)).toBe(
      renamed.replace('repos: []', 'repos: [sprocket/catalog-portal]'),
    );
  });

  it('carries only what the person left as it was', () => {
    const mine = base.replace('name: Catalog reviews', 'name: Our reviews');
    expect(withRenameCarried(mine, base, renamed)).toBe(
      mine.replace('alias: catalog-reviews', 'alias: storefront'),
    );
  });

  it('changes nothing when their version did not rename it, or a file cannot be read', () => {
    const mine = base.replace('repos: []', 'repos: [sprocket/catalog-portal]');
    const theirs = base.replace('repos: []', 'repos: [sprocket/storefront]');
    expect(withRenameCarried(mine, base, theirs)).toBe(mine);
    const broken = 'name: [unclosed\n';
    expect(withRenameCarried(broken, base, renamed)).toBe(broken);
  });

  it('carries it into a file with other problems, so bringing a rename in never undoes it', () => {
    for (const extra of ['colour: blue\n', 'defaults:\n  model: claude sonnet\n']) {
      const mine = `${base}${extra}`;
      expect(problemsOf(mine), extra).not.toEqual([]);
      expect(withRenameCarried(mine, base, renamed), extra).toBe(`${renamed}${extra}`);
    }
  });
});

describe('identityOf', () => {
  it('is the name and alias the list holds', () => {
    expect(identityOf(catalog)).toEqual(catalog);
  });

  it('suggests an alias from the name where the API gave none yet, never an empty one', () => {
    expect(identityOf({ name: 'Catalog reviews', alias: '' })).toEqual(catalog);
    for (const write of [
      () => factoryYmlFor({ name: 'Catalog reviews', alias: '' }),
      () => templateFactoryYml(undefined, TEMPLATE, { name: 'Catalog reviews', alias: '' }),
      () => templateFactoryYml('version: 1\n', TEMPLATE, { name: 'Catalog reviews', alias: '' }),
    ]) {
      const text = write();
      expect(text).toMatch(/^alias: catalog-reviews$/m);
      expect(problemsOf(text)).toEqual([]);
    }
  });
});

describe('factoryYmlFixOf', () => {
  it('offers a factory with no factory.yml one naming it', () => {
    expect(factoryYmlFixOf(undefined, catalog)).toEqual({
      kind: 'add',
      text: factoryYmlFor(catalog),
    });
  });

  it('offers to move a version 1 file to the current version, its repositories and comments kept', () => {
    const old = '# Where it works.\nversion: 1\nrepos: [sprocket/catalog-portal]\n';
    const fix = factoryYmlFixOf(old, catalog);
    expect(fix).toMatchObject({ kind: 'move', from: 1, to: 2 });
    const text = fix?.text ?? '';
    expect(text).toContain('# Where it works.');
    expect(text).toMatch(/^repos: \[sprocket\/catalog-portal\]$/m);
    expect(text).toMatch(/^name: Catalog reviews$/m);
    expect(text).toMatch(/^alias: catalog-reviews$/m);
    expect(problemsOf(text)).toEqual([]);
  });

  it("keeps a version 1 file's own name and alias, and its other problems for the person", () => {
    const old = 'version: 1\nname: Ours\nrepos: []\nautomations: []\n';
    const text = factoryYmlFixOf(old, catalog)?.text ?? '';
    expect(text).toMatch(/^name: Ours$/m);
    expect(text).toMatch(/^alias: catalog-reviews$/m);
    expect(problemsOf(text).map((problem) => problem.message)).toEqual([
      expect.stringContaining('`automations:` is in the old steps format'),
    ]);
  });

  it('offers nothing for a current file, one it cannot read, or a version it does not know', () => {
    for (const text of [
      factoryYmlFor(catalog),
      `${factoryYmlFor(catalog)}colour: blue\n`,
      'name: [unclosed\n',
      'version: 3\n',
      'version: 0\n',
      'repos: []\n',
    ]) {
      expect(factoryYmlFixOf(text, catalog), text).toBeNull();
    }
  });
});
